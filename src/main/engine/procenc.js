'use strict';
/**
 * 子进程输出的编码（2.0.0-pre2）。在中文 Windows 上实测：
 * - PowerShell 写管道默认用系统编码（GBK），按 UTF-8 读就是乱码。命令前面加 PS_UTF8
 * - 游戏的 Java 加了 -Dfile.encoding=UTF-8，日志是 UTF-8；但 JVM 启动前自己的报错（找不到 jar、-Xlog 路径）还是系统编码
 * 所以 Java 的输出按行解码：是合法的 UTF-8 就按 UTF-8，不是就按系统编码。
 */
const PS_UTF8 = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ';

// 系统的「非 Unicode 程序语言」决定 JVM 报错用什么编码。不能看显示语言：英文界面的系统也可能是 936（这台测试机就是）
const BY_ACP = { 874: 'windows-874', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 1250: 'windows-1250', 1251: 'windows-1251', 1252: 'windows-1252', 1253: 'windows-1253', 1254: 'windows-1254', 1255: 'windows-1255', 1256: 'windows-1256', 1257: 'windows-1257', 1258: 'windows-1258' };
/** 注册表里的系统代码页，查不到是 0。改系统区域要重启才生效，所以一次运行里只查一次 */
let acp = null;
function systemAcp() {
  if (acp !== null) return acp;
  acp = 0;
  try {
    const out = require('child_process').execFileSync('reg.exe', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'ACP'], { encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = out.match(/ACP\s+REG_SZ\s+(\d+)/);
    if (m) acp = Number(m[1]);
  } catch { /* 查不到 */ }
  return acp;
}
function legacyName() {
  if (BY_ACP[systemAcp()]) return BY_ACP[systemAcp()];
  // 查不到就用系统区域猜
  let loc = '';
  try { loc = require('electron').app.getSystemLocale(); } catch { /* 不在 Electron 里 */ }
  return /^zh-(tw|hk|mo|hant)/i.test(loc) ? 'big5' : /^zh/i.test(loc) ? 'gbk' : /^ja/i.test(loc) ? 'shift_jis' : /^ko/i.test(loc) ? 'euc-kr' : 'windows-1252';
}

// ── 传给 Java 的命令行 ──
// Java 的启动程序在 Windows 上按系统代码页读命令行（在 GitHub 的 Windows 机器上实测：Java 8、11、17、21、25，java.exe 和 javaw.exe 都是）。
// 代码页里没有的字符，到 Java 手里已经是 ?，或者是长得像的另一个字（Java 8、代码页 1252：ā 变成 a），路径就不是原来那个了。
// Node 只有这些编码的解码器，没有编码器，所以反过来查：把一个代码页所有的 1、2 字节序列都解一遍，解得出来的就是它能表示的字符。
const encodable = new Map();
function charsOf(label) {
  let set = encodable.get(label);
  if (set) return set;
  set = new Set();
  const dec = new TextDecoder(label);
  const keep = (s) => { const ok = s.length === 1 && s !== '\ufffd'; if (ok) set.add(s); return ok; };
  const one = new Uint8Array(1);
  const two = new Uint8Array(2);
  // big5 解码器里 0xA1 之前的首字节是香港增补字符集，Windows 的 950 没有
  for (let a = label === 'big5' ? 0xa1 : 0x80; a < 0x100; a++) {
    one[0] = a;
    if (keep(dec.decode(one))) continue;
    two[0] = a;
    for (let b = 0x40; b < 0x100; b++) { two[1] = b; keep(dec.decode(two)); }
  }
  encodable.set(label, set);
  return set;
}

/**
 * text 里系统代码页表示不了的字符（去重）。拿不准的不算：代码页是 UTF-8（65001）或者认不出来时返回空；
 * 私用区（U+E000-U+F8FF）和 ▓（U+2593）也不算，这些是解码器的表和 Windows 对不上的地方，Windows 自己能表示其中一部分。
 */
function unencodable(text, cp = systemAcp()) {
  const high = [...new Set(String(text).match(/[^\x00-\x7f\ue000-\uf8ff\u2593]/gu) || [])];
  if (!high.length || !BY_ACP[cp]) return [];
  const set = charsOf(BY_ACP[cp]);
  return high.filter((ch) => !set.has(ch));
}

const strict = new TextDecoder('utf-8', { fatal: true });
let legacy = null;

/** 一段完整的字节：能按 UTF-8 读就按 UTF-8，不能就按系统编码 */
function decodeBytes(buf) {
  try { return strict.decode(buf); } catch { /* 不是 UTF-8 */ }
  if (!legacy) legacy = new TextDecoder(legacyName());
  return legacy.decode(buf);
}

const MAX_PARTIAL = 1 << 20;

/**
 * 按行解码一个输出流：onText 收到的总是完整的行（带换行符），多字节字符不会被切开。
 * 流结束时调 end()，取走最后没换行的部分。
 */
function lineDecoder(onText) {
  let rest = null;
  const emit = (b) => {
    // 大多数时候整块都是 UTF-8，不用逐行
    try { onText(strict.decode(b)); return; } catch { /* 有系统编码的行 */ }
    let from = 0;
    for (let i = b.indexOf(0x0a); i >= 0; i = b.indexOf(0x0a, from)) {
      onText(decodeBytes(b.subarray(from, i + 1)));
      from = i + 1;
    }
    if (from < b.length) onText(decodeBytes(b.subarray(from)));
  };
  return {
    write(chunk) {
      const b = rest ? Buffer.concat([rest, chunk]) : chunk;
      const i = b.lastIndexOf(0x0a);
      if (i < 0) {
        if (b.length > MAX_PARTIAL) { rest = null; emit(b); } else rest = b;
        return;
      }
      rest = i + 1 < b.length ? b.subarray(i + 1) : null;
      emit(b.subarray(0, i + 1));
    },
    end() {
      if (rest) { const b = rest; rest = null; emit(b); }
    },
  };
}

module.exports = { PS_UTF8, decodeBytes, lineDecoder, systemAcp, unencodable };
