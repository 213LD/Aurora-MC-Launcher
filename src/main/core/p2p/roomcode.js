'use strict';
/**
 * Scaffolding 房间码：U/NNNN-NNNN-SSSS-SSSS（和 HMCL 的陶瓦联机通用；PCL 社区版的联机大厅用的是它自己的格式，不通）。
 * 字符是数字和去掉 I、O 的大写字母，按 0-9、A-H、J-N、P-Z 映射成 0 ~ 33；
 * 16 个字符按小端读成的整数要能被 7 整除（打错一个字能认出来）。
 * EasyTier 的网络名是 scaffolding-mc-NNNN-NNNN，密钥是 SSSS-SSSS。
 */
const crypto = require('crypto');

const ALPHABET = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const BASE = BigInt(ALPHABET.length);

/** 16 个字符按小端读成整数，看能不能被 7 整除 */
function checksumOk(chars) {
  let v = 0n;
  for (let i = chars.length - 1; i >= 0; i--) v = v * BASE + BigInt(ALPHABET.indexOf(chars[i]));
  return v % 7n === 0n;
}

/** 安全随机数生成一个合法的房间码 */
function generate() {
  for (;;) {
    const bytes = crypto.randomBytes(32);
    const chars = [];
    for (const b of bytes) {
      if (b >= 238) continue; // 238 = 34 * 7，丢掉多出来的，免得分布不均
      chars.push(ALPHABET[b % 34]);
      if (chars.length === 16) break;
    }
    if (chars.length === 16 && checksumOk(chars)) return format(chars.join(''));
  }
}

const format = (s) => `U/${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}`;

/**
 * 读玩家输入的房间码：不分大小写、去掉空白，「U/」可以不写，横线可以不写。
 * 合法返回 { code, networkName, secret }，不合法返回 null
 */
function parse(input) {
  let s = String(input || '').trim().toUpperCase().replace(/\s+/g, '');
  if (s.startsWith('U/')) s = s.slice(2);
  s = s.replace(/-/g, '');
  if (s.length !== 16 || [...s].some((c) => !ALPHABET.includes(c))) return null;
  if (!checksumOk([...s])) return null;
  const code = format(s);
  return { code, networkName: `scaffolding-mc-${code.slice(2, 11)}`, secret: code.slice(12) };
}

/** 说清楚哪里不对（界面提示用） */
function problem(input) {
  let s = String(input || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!s) return 'empty';
  if (s.startsWith('U/')) s = s.slice(2);
  s = s.replace(/-/g, '');
  if ([...s].some((c) => c === 'I' || c === 'O')) return 'io'; // 房间码里没有 I 和 O，多半是 1 和 0
  if ([...s].some((c) => !ALPHABET.includes(c))) return 'chars';
  if (s.length !== 16) return 'length';
  if (!checksumOk([...s])) return 'checksum';
  return '';
}

/** 联机中心的主机名：scaffolding-mc-server-<端口>，端口 1025 ~ 65535 */
const centerName = (port) => `scaffolding-mc-server-${port}`;
function centerPort(hostname) {
  const m = /^scaffolding-mc-server-(\d{1,5})$/.exec(String(hostname || ''));
  if (!m) return 0;
  const p = Number(m[1]);
  return p > 1024 && p <= 65535 ? p : 0;
}

module.exports = { generate, parse, problem, centerName, centerPort, checksumOk, ALPHABET };
