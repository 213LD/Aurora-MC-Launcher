'use strict';
/**
 * 服务端的 Mod：从对应的客户端配置挑出该放进服务端的（只装在客户端的不放），以及「客户端更新了 Mod」时的同步。
 * 判断只装在客户端：Mod 自己写的 environment = client（Fabric / Quilt）、Forge 的 clientSideOnly / displayTest 写法由 mods.readModMeta 归到 env。
 * 判断不了的（没写）当成两边都要（大多数 Mod 都是这样）。
 * 同步只在服务端停着时做；先把世界备份成 zip，换下来的 Mod 挪进备份文件夹，不直接删。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const { copyDir } = require('../../engine/fileops');
const { exists, renameRetry } = require('../../engine/util');
const servers = require('./servers');

/**
 * 客户端配置里该放进服务端的 Mod：[{ file, path, sha1, name, env }]；不放的（clientOnly）单独列出来给界面看。
 * choices：玩家在「检查 Mod」里的选择 { Mod ID（或文件名）: true / false }；没选过的按本地线索判断（不联网）
 */
async function eligible(profileId, choices = {}) {
  const modcheck = require('./modcheck');
  const r = await require('../mods').listMods(profileId, { withHash: true });
  const on = (r.mods || []).filter((m) => m.enabled && /\.jar$/i.test(m.file));
  const entries = on.map((m) => {
    const key = modcheck.keyOf(m);
    const c = choices[key];
    const chosen = typeof c === 'boolean';
    const j = modcheck.judge(m, null);
    const auto = j.verdict === 'client' ? false : j.verdict === 'server' ? true : j.hint !== 'client';
    return { m, key, verdict: j.verdict, hint: j.hint || '', reasons: [...j.reasons], auto, chosen, include: chosen ? c : auto };
  });
  modcheck.expandRequiredDeps(entries);
  return {
    keep: entries.filter((e) => e.include).map(({ m }) => ({ file: m.file, path: m.path, sha1: m.sha1, name: m.name, env: m.env || '' })),
    clientOnly: entries.filter((e) => !e.include).map(({ m }) => ({ file: m.file, name: m.name })),
  };
}

const modsDir = (id) => path.join(servers.dirOf(id), 'mods');

async function serverMods(id) {
  let names = [];
  try { names = (await fsp.readdir(modsDir(id))).filter((f) => /\.jar$/i.test(f)); } catch { return []; }
  const { hashFile } = require('../../engine/util');
  const out = [];
  for (const f of names) out.push({ file: f, sha1: await hashFile(path.join(modsDir(id), f), 'sha1').catch(() => '') }); // pitfall-ok：读不了的当成不一样，同步时会换掉
  return out;
}

/** 建服务端时：把能放的 Mod 和 config 文件夹复制过去 */
async function copyFromProfile(id, profileId, task) {
  const { keep, clientOnly } = await eligible(profileId, (await servers.get(id)).modChoices || {});
  await fsp.mkdir(modsDir(id), { recursive: true });
  for (const m of keep) {
    if (task) task.update({ detail: `复制 Mod：${m.file}`, progress: -1 });
    await fsp.copyFile(m.path, path.join(modsDir(id), m.file));
  }
  // Mod 的设置（config 文件夹）也带上：两边设置不一样有的 Mod 会进不去
  const versions = require('../versions');
  const info = await versions.versionInfo(profileId);
  const cfg = info ? path.join(versions.gameDirFor(profileId, info), 'config') : '';
  if (cfg && (await exists(cfg))) await copyDir(cfg, path.join(servers.dirOf(id), 'config'));
  await servers.update(id, (m) => ({ ...m, syncedMods: keep.map((x) => x.file), syncedAt: Date.now() }));
  return { copied: keep.length, clientOnly };
}

/** 对应的客户端配置和服务端的 Mod 比一比：{ add[], update[], remove[], clientOnly[] } */
async function syncStatus(id) {
  const meta = await servers.get(id);
  if (!meta.fromProfile || !servers.TYPES[meta.type].mods) return null;
  const versions = require('../versions');
  if (!(await versions.versionInfo(meta.fromProfile))) return { missingProfile: true, add: [], update: [], remove: [], clientOnly: [] };
  const { keep, clientOnly } = await eligible(meta.fromProfile, meta.modChoices || {});
  const have = await serverMods(id);
  const haveSha = new Set(have.map((m) => m.sha1));
  const haveFile = new Map(have.map((m) => [m.file.toLowerCase(), m]));
  const synced = new Set((meta.syncedMods || []).map((f) => f.toLowerCase()));
  const add = [];
  const update = [];
  for (const m of keep) {
    if (m.sha1 && haveSha.has(m.sha1)) continue;
    if (haveFile.has(m.file.toLowerCase())) update.push(m); else add.push(m);
  }
  const keepSha = new Set(keep.map((m) => m.sha1));
  const keepFile = new Set(keep.map((m) => m.file.toLowerCase()));
  // 只拿掉以前从客户端同步过来、现在客户端不用了的；腐竹自己放进去的（比如只装在服务端的 Mod）不动
  const remove = have.filter((m) => synced.has(m.file.toLowerCase()) && !keepSha.has(m.sha1) && !keepFile.has(m.file.toLowerCase()));
  return { add, update, remove, clientOnly, changed: add.length + update.length + remove.length };
}

/** 把世界打包备份到 aurora-backups/（同步 Mod、换版本之前，委托完整的 serverbackup） */
async function backupWorld(id, why, task) {
  const sb = require('./serverbackup');
  const wd = await sb.discoverWorlds(id);
  if (!wd.worlds.length) return null;
  const r = await sb.create(id, {
    parts: ['worlds'],
    worlds: wd.worlds.map((w) => w.rel),
    auto: why === 'manual' ? '' : (why || 'sync'),
  }, task);
  return r && r.file ? r.file : null;
}

/** 同步：服务端要停着；先备份世界；换下来的 Mod 挪进 aurora-backups/mods-时间/ */
async function applySync(id, task) {
  if (require('./run').isRunning(id)) throw new Error('服务端还开着：先停服再同步 Mod');
  const st = await syncStatus(id);
  if (!st) throw new Error('这个服务端没有对应的客户端配置');
  if (st.missingProfile) throw new Error('对应的客户端配置已经不在了');
  const backup = await backupWorld(id, 'sync', task);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const parking = path.join(servers.dirOf(id), 'aurora-backups', `mods-${stamp}`);
  const moved = [];
  for (const m of [...st.update.map((x) => ({ file: x.file })), ...st.remove]) {
    const f = path.join(modsDir(id), m.file);
    if (!(await exists(f))) continue;
    await fsp.mkdir(parking, { recursive: true });
    await renameRetry(f, path.join(parking, m.file));
    moved.push(m.file);
  }
  await fsp.mkdir(modsDir(id), { recursive: true });
  for (const m of [...st.add, ...st.update]) {
    if (task) task.update({ detail: `复制 Mod：${m.file}`, progress: -1 });
    await fsp.copyFile(m.path, path.join(modsDir(id), m.file));
  }
  const meta = await servers.get(id);
  const { keep } = await eligible(meta.fromProfile, meta.modChoices || {});
  await servers.update(id, (x) => ({ ...x, syncedMods: keep.map((k) => k.file), syncedAt: Date.now() }));
  return { added: st.add.length, updated: st.update.length, removed: st.remove.length, backup, parked: moved.length ? parking : null };
}

module.exports = { eligible, serverMods, copyFromProfile, syncStatus, applySync, backupWorld };
