'use strict';
/**
 * 服务端的最大内存：玩家拉滑动条（最多电脑总内存的 90%），或者「自动」——按服务端类型和 Mod 数量定，
 * 每次开服时再算一次（Mod 多了自动跟着加）。电脑总内存不到 8 GB 时界面上提醒。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const totalMB = () => Math.floor(os.totalmem() / 1048576);
const capMB = () => Math.max(1024, Math.floor((totalMB() * 0.9) / 256) * 256);
const LOW_TOTAL = 8192;

const PLUGIN = ['paper', 'purpur', 'spongevanilla'];
const HYBRID = ['mohist', 'arclight', 'spongeforge', 'spongeneo'];
const MODDED = ['fabric', 'quilt', 'forge', 'neoforge', ...HYBRID];

/** 自动：原版 2 GB、插件服 3 GB、Mod 服按 Mod 数 4 / 6 / 8 GB，混合端再多 2 GB；不超过上限 */
function autoMB(type, mods = 0) {
  let mb = 2048;
  if (PLUGIN.includes(type)) mb = 3072;
  if (MODDED.includes(type)) mb = mods > 100 ? 8192 : mods > 30 ? 6144 : 4096;
  if (HYBRID.includes(type)) mb += 2048;
  return Math.max(1024, Math.min(mb, capMB()));
}

function modCount(dir) {
  try { return fs.readdirSync(path.join(dir, 'mods')).filter((f) => /\.jar$/i.test(f)).length; } catch { return 0; } // pitfall-ok：没有 mods 文件夹就是 0 个
}

/** 这个服务端这次开服用多少 MB */
function effective(meta) {
  const m = meta.memory || {};
  if (m.auto) return autoMB(meta.type, meta.dir ? modCount(meta.dir) : 0);
  return Math.max(512, Math.min(Math.round(Number(m.max) || 2048), capMB()));
}

/** 给界面：自动会用多少、滑动条上限、总内存、要不要提醒内存偏小 */
function plan(type, mods = 0) {
  const total = totalMB();
  return { auto: autoMB(type, mods), cap: capMB(), total, low: total < LOW_TOTAL };
}

module.exports = { autoMB, effective, plan, capMB, totalMB, modCount };
