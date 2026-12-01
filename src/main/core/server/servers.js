'use strict';
/**
 * 服务端（腐竹版）：每个服务端一个文件夹 <数据目录>/servers/<名字>/，里面就是普通的服务端文件
 * （server.jar、mods、world、server.properties、eula.txt……），拷走就能在别的电脑上开。
 * 启动器自己的信息记在 aurora-server.json（类型、游戏版本、加载器、怎么启动、从哪个游戏配置来的、内存）。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const net = require('net');

const paths = require('../../engine/paths');
const store = require('../../engine/jsonstore');
const { writeFileSafe, safeJoin } = require('../../engine/fileops');
const { exists, safeTrash } = require('../../engine/util');
const { problemText, safeName } = require('../../../shared/pathrules');
const { nm } = require('../../../shared/i18n');

const META = 'aurora-server.json';
const META_OPTS = { label: '服务端信息', fallback: null };

const TYPES = {
  vanilla: { name: '原版', plugins: false, mods: false },
  fabric: { name: 'Fabric', plugins: false, mods: true },
  quilt: { name: 'Quilt', plugins: false, mods: true },
  forge: { name: 'Forge', plugins: false, mods: true },
  neoforge: { name: 'NeoForge', plugins: false, mods: true },
  paper: { name: 'Paper', plugins: true, mods: false },
  purpur: { name: 'Purpur', plugins: true, mods: false },
  arclight: { name: 'Arclight', plugins: true, mods: true, hybrid: true },
  mohist: { name: 'Mohist', plugins: true, mods: true, hybrid: true },
  spongevanilla: { name: 'SpongeVanilla', plugins: true, mods: false, sponge: true, extended: true },
  spongeforge: { name: 'SpongeForge', plugins: true, mods: true, hybrid: true, sponge: true, extended: true },
  spongeneo: { name: 'SpongeNeo', plugins: true, mods: true, hybrid: true, sponge: true, extended: true },
  // 怀旧和更多的（core/server/legacy.js）：水桶服要在本机编译（build）；custom 是玩家自己给的 jar
  spigot: { name: 'Spigot', plugins: true, mods: false, build: true },
  craftbukkit: { name: 'CraftBukkit', plugins: true, mods: false, build: true },
  poseidon: { name: 'Poseidon', plugins: true, mods: false },
  crucible: { name: 'Crucible', plugins: true, mods: true, hybrid: true },
  thermos: { name: 'Thermos', plugins: true, mods: true, hybrid: true },
  catserver: { name: 'CatServer', plugins: true, mods: true, hybrid: true },
  custom: { name: '自己的 jar', plugins: false, mods: false, custom: true },
};

const root = () => path.join(paths.dataDir(), 'servers');
const dirOf = (id) => safeJoin(root(), id, '服务端');
const metaFile = (id) => path.join(dirOf(id), META);

/** SpongeForge / SpongeNeo 与老版 SpongeVanilla（<1.16）插件放 mods/，1.16+ SpongeVanilla 与其余插件服放 plugins/ */
function pluginDirRel(mc, type) {
  if (type === 'spongeforge' || type === 'spongeneo') return 'mods';
  if (type === 'spongevanilla') {
    const m = /^(b)?(\d+)\.(\d+)/i.exec(String(mc || '').trim());
    if (m && !m[1] && (Number(m[2]) > 1 || (Number(m[2]) === 1 && Number(m[3]) >= 16))) return 'plugins';
    return m ? 'mods' : 'plugins';
  }
  return 'plugins';
}

/** 把配置名等默认名清理成可用于服务端文件夹的名字（避开 Paper/Spigot 等禁用的 ! 和 +） */
function sanitizeName(name, max = 50) {
  const s = String(name || '').replace(/\+/g, 'Plus').replace(/!/g, '').replace(/\s+/g, ' ').trim();
  return safeName(s, { max, fallback: '服务端' });
}

function validateName(name) {
  const n = String(name || '').trim();
  const p = problemText(n, { max: 60 });
  if (p) throw new Error(`服务端的名字不能用：${p}`);
  if (/[!+]/.test(n)) throw new Error('服务端的名字不能包含 ! 或 +（Paper、Spigot 等服务端不支持路径里带这两个符号）');
  return n;
}

/** 服务端目录路径是否包含服务端核心禁用的符号（! 或 +） */
function pathCharProblem(meta, dir) {
  const full = String(dir || '');
  const t = TYPES[meta && meta.type] || {};
  const checkPlus = !!(t.plugins || t.hybrid || (meta && meta.type === 'custom'));
  const bad = [];
  if (full.includes('!')) bad.push('!');
  if (checkPlus && full.includes('+')) bad.push('+');
  return bad.join('、');
}

async function list() {
  let names = [];
  try { names = (await fsp.readdir(root(), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; }
  const out = [];
  for (const id of names) {
    // 信息文件读坏了也列出来（标 broken），玩家才知道有这么个文件夹、可以去看看
    const m = await store.read(metaFile(id), null, META_OPTS).catch((e) => ({ broken: e.message }));
    if (m && (m.type || m.broken)) out.push({ ...m, id, dir: dirOf(id) });
  }
  return out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

async function get(id) {
  let m = null;
  try { m = await store.read(metaFile(id), null, META_OPTS); } catch (e) { throw new Error(`服务端「${nm(id)}」的信息文件读不了：${e.message}`); }
  if (!m || !m.type) throw new Error(`服务端「${nm(id)}」不存在`);
  return { ...m, id, dir: dirOf(id) };
}

async function folderOf(id) {
  if (id == null || id === '') {
    const dir = root();
    await fsp.mkdir(dir, { recursive: true });
    return dir;
  }
  const name = String(id);
  if (/[\\/]/.test(name)) throw new Error('服务端的名字不对');
  const dir = dirOf(name);
  if (await exists(dir)) return dir;
  return (await get(name)).dir;
}

const update = (id, fn) => store.update(metaFile(id), (m) => fn(m || {}), META_OPTS);

// ───────────────────────── server.properties ─────────────────────────

/** 读 server.properties：{ map, lines }（保留注释和顺序，写回时只改动过的键） */
async function readProps(id) {
  let text = '';
  try { text = await fsp.readFile(path.join(dirOf(id), 'server.properties'), 'utf8'); } catch { /* 还没生成 */ }
  const map = {};
  for (const l of text.split(/\r?\n/)) {
    if (!l || /^\s*[#!]/.test(l)) continue;
    const i = l.search(/[=:]/);
    if (i < 0) continue;
    map[l.slice(0, i).trim()] = unescapeProp(l.slice(i + 1).trim());
  }
  return { map, text };
}

const unescapeProp = (v) => v.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, '$1');
// 非 ASCII 写成 \uXXXX：老版本服务端按 ISO-8859-1 读，直接写中文的 MOTD 会乱码
const escapeProp = (v) => String(v).replace(/\\/g, '\\\\').replace(/[\r\n]/g, ' ').replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** 改几个键：已有的原地改，没有的加在末尾 */
async function writeProps(id, patch) {
  const { text } = await readProps(id);
  const lines = text ? text.split(/\r?\n/) : ['#Minecraft server properties'];
  const left = new Map(Object.entries(patch).filter(([k]) => /^[a-z0-9.-]+$/i.test(k)));
  const out = lines.map((l) => {
    if (!l || /^\s*[#!]/.test(l)) return l;
    const i = l.search(/[=:]/);
    if (i < 0) return l;
    const k = l.slice(0, i).trim();
    if (!left.has(k)) return l;
    const v = left.get(k);
    left.delete(k);
    return `${k}=${escapeProp(v)}`;
  });
  while (out.length && out[out.length - 1] === '') out.pop();
  for (const [k, v] of left) out.push(`${k}=${escapeProp(v)}`);
  await writeFileSafe(path.join(dirOf(id), 'server.properties'), `${out.join('\n')}\n`);
}

// ───────────────────────── 端口 ─────────────────────────

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '0.0.0.0', () => s.close(() => resolve(true)));
  });
}

/** 从 25565 往上找一个别的服务端没用、这台电脑上也没被占的端口 */
async function pickPort(exceptId) {
  const used = new Set();
  for (const s of await list()) {
    if (s.id === exceptId) continue;
    const { map } = await readProps(s.id);
    used.add(Number(map['server-port']) || 25565);
  }
  for (let p = 25565; p < 25665; p++) if (!used.has(p) && (await portFree(p))) return p;
  for (let p = 30000; p < 30100; p++) if (!used.has(p) && (await portFree(p))) return p;
  throw new Error('找不到空闲的端口');
}

// ───────────────────────── 建、删、EULA ─────────────────────────

async function createDir(name) {
  const id = validateName(name);
  const dir = dirOf(id);
  if (await exists(dir)) throw new Error(`已经有一个叫「${nm(id)}」的服务端了，换个名字`);
  await fsp.mkdir(dir, { recursive: true });
  return { id, dir };
}

async function writeMeta(id, meta) { // pitfall-ok：新建服务端时整份写（不是从旧值算的）；改动走 update()
  await store.write(metaFile(id), meta, META_OPTS);
}

/** EULA 只能由玩家在界面上自己勾选后写（代码不替玩家同意） */
async function acceptEula(id) {
  await get(id);
  const f = path.join(dirOf(id), 'eula.txt');
  await writeFileSafe(f, `#By changing the setting below to TRUE you are indicating your agreement to the EULA (https://aka.ms/MinecraftEULA).\n#${new Date().toString()}\neula=true\n`);
  await update(id, (m) => ({ ...m, eulaAt: Date.now() }));
}

async function eulaAccepted(id) {
  try { return /^\s*eula\s*=\s*true\s*$/im.test(await fsp.readFile(path.join(dirOf(id), 'eula.txt'), 'utf8')); } catch { return false; }
}

/** 删服务端：整个文件夹进回收站（世界也在里面，界面上要二次确认） */
async function remove(id) {
  await get(id);
  await safeTrash(dirOf(id));
}

module.exports = { TYPES, pluginDirRel, root, dirOf, list, get, folderOf, update, readProps, writeProps, pickPort, portFree, createDir, writeMeta, acceptEula, eulaAccepted, remove, sanitizeName, validateName, pathCharProblem, META };
