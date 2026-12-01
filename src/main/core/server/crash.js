'use strict';
/**
 * 服务端崩溃排查：从控制台日志和 crash-reports 里认出常见原因，给出能看懂的说明和办法。
 * 客户端那套（core/launcher.js 的 CRASH_RULES、core/troubleshoot）也跑一遍，补上 Mod 相关的通用原因。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

// [正则, 原因, 办法, 编号]
const RULES = [
  [/FAILED TO BIND TO PORT|Address already in use|BindException/i, '端口被占用了：这台电脑上已经有程序（可能是另一个服务端）在用这个端口', '在服务端设置里换一个端口，或者先关掉占用端口的那个服务端', 'port'],
  [/You need to agree to the EULA|Failed to load eula\.txt/i, '还没有同意 Minecraft 最终用户许可协议（EULA）', '在服务端页面勾选同意 EULA 后再启动', 'eula'],
  [/UnsupportedClassVersionError|has been compiled by a more recent version of the Java Runtime|requires Java \d+|Java \d+ or (?:newer|above) is required/i, 'Java 版本不对：这个服务端需要更新的 Java', '在服务端设置里把 Java 改成「自动」，启动器会按游戏版本挑合适的', 'java'],
  [/Unsupported class file major version (6[4-9]|[7-9]\d)/i, 'Java 版本太新：这个加载器或者 Mod 还认不了这么新的 Java（常见的是开服时选了 Java 25）', '在服务端设置里把 Java 改成「自动」，启动器会按游戏版本挑（1.21 用 Java 21）', 'java-new'],
  // 服务端程序自己带的库对不上（比如 Mohist 1.16.5 现在的构建开服就报 Guava 的 NoSuchMethodError，换哪个 Java 都一样）
  [/java\.lang\.NoSuchMethodError|java\.lang\.NoSuchFieldError|java\.lang\.AbstractMethodError/, '服务端程序（或某个 Mod / 插件）和它用的库版本对不上：多半是这个构建本身的问题，或者 Mod / 插件不是给这个版本的', '先把 mods、plugins 里最近加的拿出来再开；什么都没加还这样，就是服务端程序这个构建的问题：在「更多操作」里重新安装服务端程序，或者换一个游戏版本 / 服务端类型（混合端尤其常见）', 'mismatch'],
  [/java\.lang\.OutOfMemoryError|Could not reserve enough space|Invalid maximum heap size/i, '内存不够：给服务端的内存太少，或者电脑剩余的内存不够', '在服务端设置里调一下最大内存；同时开着的服务端多的话先关掉几个', 'memory'],
  [/Attempted to load class net\/minecraft\/client|Environment type CLIENT|invalid dist DEDICATED_SERVER|for invalid dist|Cannot load class net\.minecraft\.client|NoClassDefFoundError: net\/minecraft\/client/i, '装了只能在客户端用的 Mod（比如小地图、光影、界面类的 Mod）', '在服务端的 Mod 列表里把它删掉；日志里提到的那个 Mod 多半就是', 'client-mod'],
  [/Mod ID:\s*'(?:forge|neoforge|fabricloader|quilt_loader)',\s*Requested by:.*Expected range:.*Actual version:(?!\s*'\[MISSING\]')/i, '服务端自带的 Mod 加载器版本太旧，部分 Mod 要求更新的 Forge / NeoForge / Fabric 版本（混合端 Arclight / Mohist 内置加载器往往落后于最新 Mod）', '如果用了混合端，建议新建一个纯 Mod 服务端（Forge / NeoForge / Fabric），或者把日志里报错的 Mod 换成更旧的版本', 'loader-ver'],
  [/Missing or unsupported mandatory dependencies|requires (?:any version of |version )?\S+ .*which is missing|Mod \S+ requires|Unmet dependency/i, '有 Mod 缺少前置（依赖的 Mod 没装，或者版本不对）', '照着日志里写的把缺的 Mod 装上；也可以从对应的游戏配置重新同步 Mod', 'deps'],
  [/Duplicate mods? found|DuplicateModsFoundException|is duplicated/i, '有重复的 Mod', '把 mods 文件夹里重复的那个删掉', 'dup'],
  [/Failed to load level|Exception reading .*level\.dat|Corrupt(?:ed)? chunk|RegionFileStorage/i, '世界文件可能坏了', '用备份恢复世界，或者换一个世界再开', 'world'],
  [/Unable to access jarfile|Error: Could not find or load main class|Invalid or corrupt jarfile/i, '服务端程序的文件不完整或者被删了', '在服务端页面点「重新安装服务端程序」', 'jar'],
  [/Cannot run server in a directory with ! or \+ in the pathname/i, '服务端文件夹路径里带有 ! 或 +（Paper / Spigot / CraftBukkit 等服务端不支持路径含这两个符号）', '点「打开文件夹」把服务端（或上级）文件夹改名去掉 ! 和 +，或在启动器里用不含 ! / + 的名字重新建一个', 'path-char'],
  [/Crucible installed! A restart is required|only need re-run the server/i, '首次开服刚下载完服务端运行库，需要再启动一次', '再点一次「开服」就行', 'first-setup'],
  [/Incompatible mod set|Mixin apply failed|MixinApplyError|InvalidInjectionException/i, '有 Mod 之间不兼容（Mixin 出错）', '看日志里提到的 Mod，先移走最近加的那几个再试', 'mixin'],
  [/There is not enough space on the disk|No space left on device|磁盘空间不足/i, '磁盘空间不足，服务端写不进世界或日志', '清理所在磁盘的可用空间，或把服务端移到空间更大的磁盘', 'disk-full'],
  [/Minecraft Crash Report ----(?:(?!A detailed walkthrough of the error)[\s\S]){0,60000}?(?:being used by another process|另一个程序正在使用此文件)/, '服务端要用的文件被别的程序占着', '关闭占用配置或世界文件的编辑器、杀毒软件或重复开着的服务端后再试', 'file-locked'],
  [/# Problematic frame:\r?\n# /, 'Java 虚拟机在本机代码里崩溃了', '在「一键修复」检查 Java 是否损坏，或在服务端设置里换一个 Java 版本再开', 'jvm-crash'],
];

/** 从服务端控制台 / 崩溃报告里提取「加载器版本过旧」明细 */
function parseLoaderMismatches(text) {
  const s = String(text || '');
  const out = [];
  const seen = new Set();
  const re = /Mod ID:\s*'(forge|neoforge|fabricloader|quilt_loader)',\s*Requested by:\s*'([^']+)',\s*Expected range:\s*'([^']+)',\s*Actual version:\s*'([^']+)'/gi;
  let m;
  while ((m = re.exec(s))) {
    const loader = m[1].toLowerCase();
    const modId = m[2];
    const expected = m[3];
    const actual = m[4];
    if (/^\[?missing\]?$/i.test(actual)) continue;
    const k = `${loader}:${modId.toLowerCase()}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ loader, modId, expected, actual });
  }
  return out;
}

/** 认出的原因：[{ code, reason, fix }]（同一个原因只列一次） */
function analyze(text) {
  const out = [];
  const s = String(text || '');
  const loaderRule = RULES.find((r) => r[3] === 'loader-ver');
  const hasLoaderVer = !!(loaderRule && loaderRule[0].test(s)); // loader-ver：先看是否仅加载器版本过旧，避免叠加泛化的 deps 误导
  const depIds = [...s.matchAll(/Mod ID:\s*'([^']+)',\s*Requested by:/gi)].map((m) => m[1].toLowerCase());
  const onlyLoaderDeps = hasLoaderVer
    && !depIds.some((id) => !['forge', 'neoforge', 'fabricloader', 'quilt_loader', 'minecraft', 'java'].includes(id))
    && !/requires (?:any version of |version )?\S+ .*which is missing|Mod \S+ requires|Unmet dependency/i.test(s);
  const mismatches = hasLoaderVer ? parseLoaderMismatches(s) : [];
  for (const [re, reason, fix, code] of RULES) {
    if (code === 'deps' && onlyLoaderDeps) continue;
    if (re.test(s) && !out.some((x) => x.code === code)) {
      const item = { code, reason, fix };
      if (code === 'loader-ver' && mismatches.length) item.mismatches = mismatches;
      out.push(item);
    }
  }
  // 日志里点名的 Mod（客户端专用 Mod 时最有用）
  const named = /(?:mod|Mod) ['"]?([\w.-]{2,64})['"]? (?:has|is|requires|failed)/.exec(s);
  if (named && out.length) out[0].mod = named[1];
  return out;
}

/** 服务端文件夹里最新的崩溃报告（这次启动以后写的） */
async function latestReport(dir, since) {
  const d = path.join(dir, 'crash-reports');
  let names = [];
  try { names = await fsp.readdir(d); } catch { return null; }
  let best = null;
  for (const n of names.filter((x) => x.endsWith('.txt'))) {
    try {
      const st = await fsp.stat(path.join(d, n));
      if (st.mtimeMs >= (since || 0) && (!best || st.mtimeMs > best.t)) best = { file: path.join(d, n), t: st.mtimeMs };
    } catch { /* 读不了就跳过 */ }
  }
  if (!best) return null;
  const text = (await fsp.readFile(best.file, 'utf8').catch(() => '')).slice(0, 200000); // pitfall-ok：读不了报告就只按日志分析
  return { path: best.file, text };
}

module.exports = { analyze, latestReport, parseLoaderMismatches, RULES };
