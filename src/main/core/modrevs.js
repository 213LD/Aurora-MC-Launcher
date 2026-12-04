'use strict';
/**
 * 单 Mod 历史版本回滚槽（两层备份的第一层）：
 * 切换单个 Mod 版本时把被替换的旧 jar 存进 <数据目录>/backups/<配置>/mod-revisions/，
 * 按「每 Mod 保留 N 份 / 超过 M 天（至少保底 1 份）/ 单配置上限 GB」自动修剪，不把整包 mods/ 打成大 zip。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const paths = require('../engine/paths');
const config = require('../engine/config');
const store = require('../engine/jsonstore');
const { safeJoin, fileNameOnly, under } = require('../engine/fileops');
const { exists, hashFile, renameRetry, rmrf } = require('../engine/util');

const INDEX_OPTS = { label: 'Mod 旧版索引', fallback: { entries: [] } };
const safeId = (id) => String(id).slice(0, 200).replace(/[\\/:*?"<>|]/g, '_').replace(/^[. ]+$/, '_');
const backupRoot = () => path.join(paths.dataDir(), 'backups');
const revDirOf = (id) => path.join(backupRoot(), safeId(id), 'mod-revisions');
const indexFile = (id) => path.join(revDirOf(id), 'index.json');
const DAY_MS = 86400 * 1000;

/** 识别同一个 Mod 的稳定键（优先平台项目 ID，其次 Mod ID / 文件名） */
function modKeyOf(m) {
  if (!m) return 'unknown';
  if (m.modKey) return String(m.modKey).toLowerCase();
  const mr = m.modrinth && m.modrinth.projectId;
  if (mr) return `mr:${String(mr).toLowerCase()}`;
  const cf = m.curseforge && m.curseforge.projectId;
  if (cf) return `cf:${String(cf).toLowerCase()}`;
  const id = (m.ids && m.ids[0]) || m.id || (m.base ? m.base.replace(/\.(jar|zip)$/i, '') : '');
  return String(id || m.file || 'unknown').toLowerCase();
}

function limits() {
  const b = (config.get() && config.get().backup) || {};
  const keep = Math.max(1, Math.min(20, Number(b.modRevKeep) || 3));
  const days = b.modRevDays === 0 ? 0 : Math.max(1, Number(b.modRevDays) || 30);
  const maxBytes = Math.max(0.25, Number(b.modRevMaxGB) || 1) * 1024 ** 3;
  return { keep, days, maxBytes };
}

/**
 * 读索引。ok=false：索引不存在、坏了没救回来或被占用读不了——这时索引是空的不代表没有旧版，
 * 不能拿它去判断哪些 jar 是「没登记的孤儿」，否则会把玩家留着回滚的旧版全删了
 */
async function loadIndex(id) {
  try {
    const r = await store.load(indexFile(id), INDEX_OPTS);
    const ok = r.status === 'ok' || r.status === 'recovered';
    return { ok, entries: ok && Array.isArray(r.data && r.data.entries) ? r.data.entries : [] };
  } catch {
    return { ok: false, entries: [] };
  }
}

async function readIndex(id) {
  return (await loadIndex(id)).entries;
}

/** 回滚槽里每个 jar 最近一次落盘的时间（复制出来的文件修改时间是旧的，所以取创建、修改、变更里最晚的） */
async function jarStamps(dir) {
  const out = [];
  for (const f of await fsp.readdir(dir).catch(() => [])) { // pitfall-ok：目录读不了当作没有 jar
    if (!/\.jar(\.aurora-tmp)?$/i.test(f)) continue;
    const st = await fsp.stat(path.join(dir, f)).catch(() => null); // pitfall-ok：刚被删掉的文件跳过
    if (st && st.isFile()) out.push({ name: f, at: Math.max(st.birthtimeMs || 0, st.mtimeMs || 0, st.ctimeMs || 0) });
  }
  return out;
}

/** 刚落盘不到这么久的 jar 不当孤儿：另一个保存可能已经复制完 jar、还没来得及写进索引 */
const ORPHAN_GRACE_MS = 10 * 60 * 1000;

/** 从记录与磁盘同步清理失效索引条目，并返回仍存在的文件列表（新到旧） */
async function validEntries(id) {
  const dir = revDirOf(id);
  const raw = await readIndex(id);
  const valid = [];
  for (const e of raw) {
    if (!e || !e.storedFile) continue;
    let p;
    try { p = safeJoin(dir, e.storedFile, 'Mod 历史版本'); } catch { continue; }
    const st = await fsp.stat(p).catch(() => null); // pitfall-ok：已从磁盘删掉的旧条目直接忽略
    if (st && st.isFile()) valid.push({ ...e, size: st.size, path: p });
  }
  valid.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return valid;
}

/**
 * 把即将被换掉的旧 jar 留存进回滚槽。
 * 传进来的 filePath 允许是 `.jar` 或 `.jar.disabled`；存下来统一去掉 `.disabled`。
 */
async function saveRevision(profileId, info = {}, { prune = true } = {}) {
  const src = info.filePath;
  if (!src || !(await exists(src))) return null;
  const dir = revDirOf(profileId);
  await fsp.mkdir(dir, { recursive: true });
  const rawName = String(info.fileName || path.basename(src)).replace(/\.disabled$/i, '');
  const cleanName = fileNameOnly(rawName, 'mod.jar');
  const st = await fsp.stat(src);
  if (!st.isFile()) return null;
  const sha1 = info.sha1 || await hashFile(src, 'sha1').catch(() => ''); // pitfall-ok：算不出哈希仅缺重排去重，仍保存旧 jar
  const now = Number(info.createdAt) || Date.now();
  const id = `${now}-${Math.random().toString(36).slice(2, 8)}`;
  const storedFile = `${id}-${cleanName}`;
  const dest = safeJoin(dir, storedFile, 'Mod 历史版本');
  const tmp = `${dest}.aurora-tmp`;
  try {
    await fsp.copyFile(src, tmp);
    await renameRetry(tmp, dest);
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {}); // pitfall-ok：清复制失败的临时文件
    throw e;
  }
  const entry = {
    id,
    modKey: modKeyOf({ ...info, file: cleanName, base: cleanName }),
    name: String(info.name || cleanName.replace(/\.jar$/i, '')).slice(0, 120),
    version: String(info.version || '').slice(0, 64),
    fileName: cleanName,
    storedFile,
    size: st.size,
    sha1,
    source: info.source || null,
    projectId: info.projectId || null,
    versionId: info.versionId || null,
    slug: info.slug || null,
    title: info.title || null,
    icon: info.icon || null,
    url: info.url || null,
    reason: info.reason || 'switch',
    createdAt: now,
  };
  await store.update(indexFile(profileId), (cur) => {
    const arr = Array.isArray(cur && cur.entries) ? cur.entries : [];
    return { entries: [entry, ...arr] };
  }, INDEX_OPTS);
  if (prune) await pruneProfile(profileId).catch((e) => console.warn('[modrevs] 修剪旧版失败', e.message));
  return { ...entry, path: dest };
}

/** 列出某配置的旧版记录（指定 modKey 时只列该 Mod） */
async function listRevisions(profileId, modKey = null) {
  const all = await validEntries(profileId);
  const k = modKey ? String(modKey).toLowerCase() : null;
  return k ? all.filter((e) => e.modKey === k) : all;
}

/**
 * 按规则修剪一个配置的旧版回滚槽：
 * 1. 每个 modKey 只留最近 keep 份；
 * 2. 超过 days 天的旧版清理，但每个 modKey 至少保留最新 1 份；
 * 3. 单配置旧版总大小超过 maxBytes 时从最旧开始删（尽量保底每 modKey 1 份，保底后仍超限再继续删）。
 */
async function pruneProfile(profileId, opts = {}) {
  const lim = { ...limits(), ...opts };
  const dir = revDirOf(profileId);
  if (!(await exists(dir))) return { removed: [], kept: 0 };
  const entries = await validEntries(profileId);
  const now = Number(opts.now) || Date.now();
  const byKey = new Map();
  for (const e of entries) {
    if (!byKey.has(e.modKey)) byKey.set(e.modKey, []);
    byKey.get(e.modKey).push(e);
  }
  const drop = new Set();
  const stay = [];
  for (const group of byKey.values()) {
    group.forEach((e, idx) => {
      const tooOld = lim.days > 0 && idx >= 1 && (now - (e.createdAt || 0)) > lim.days * DAY_MS;
      if (idx >= lim.keep || tooOld) drop.add(e.id);
      else stay.push({ e, isLatest: idx === 0 });
    });
  }
  let total = stay.reduce((s, x) => s + (x.e.size || 0), 0);
  if (total > lim.maxBytes) {
    // 先淘汰非最新保底的，按创建时间从旧到新
    const nonLatest = stay.filter((x) => !x.isLatest).sort((a, b) => (a.e.createdAt || 0) - (b.e.createdAt || 0));
    for (const x of nonLatest) {
      if (total <= lim.maxBytes) break;
      drop.add(x.e.id);
      total -= x.e.size || 0;
    }
    if (total > lim.maxBytes) {
      const latest = stay.filter((x) => x.isLatest && !drop.has(x.e.id)).sort((a, b) => (a.e.createdAt || 0) - (b.e.createdAt || 0));
      for (const x of latest) {
        if (total <= lim.maxBytes) break;
        drop.add(x.e.id);
        total -= x.e.size || 0;
      }
    }
  }
  const removed = [];
  const kept = [];
  for (const e of entries) {
    if (drop.has(e.id)) {
      await fsp.rm(e.path, { force: true }).catch(() => {}); // pitfall-ok：清理启动器自管的过期旧 jar
      removed.push(e.id);
    } else kept.push(e);
  }
  const keptClean = kept.map(({ path: _p, ...rest }) => rest);
  const seen = await loadIndex(profileId);
  if (seen.ok && (removed.length || keptClean.length !== seen.entries.length)) {
    // 读改写：只去掉这次删了的和文件已经不在的；修剪途中别处新存进来的旧版照留
    const gone = new Set(removed);
    const onDisk = (e) => {
      try { return fs.statSync(safeJoin(dir, e.storedFile, 'Mod 历史版本')).isFile(); } catch { return false; }
    };
    await store.update(indexFile(profileId), (cur) => {
      const arr = Array.isArray(cur && cur.entries) ? cur.entries : [];
      return { entries: arr.filter((e) => e && e.storedFile && !gone.has(e.id) && onDisk(e)) };
    }, INDEX_OPTS).catch((e) => console.warn('[modrevs] 更新索引失败', e.message));
  }
  // 没登记的文件：半截的临时文件过一会儿就清；没登记的 jar 只在索引确实读到了、而且放得比保留天数还久时才清
  const idx = await loadIndex(profileId);
  const validStored = new Set(idx.entries.map((e) => e && e.storedFile));
  const jarMaxAge = (lim.days > 0 ? lim.days : 30) * DAY_MS;
  for (const f of await jarStamps(dir)) {
    if (validStored.has(f.name)) continue;
    const age = Date.now() - f.at;
    const isTmp = /\.aurora-tmp$/i.test(f.name);
    if (isTmp ? age < ORPHAN_GRACE_MS : (!idx.ok || age < jarMaxAge)) continue;
    await fsp.rm(path.join(dir, f.name), { force: true }).catch(() => {}); // pitfall-ok：清掉自管回滚槽里没登记的旧 jar 和临时文件
  }
  return { removed, kept: keptClean.length };
}

/** 从回滚槽恢复某个旧版 jar 到游戏配置 mods/ 目录，若当前版本存在先存一份再替换 */
async function restoreRevision(profileId, revId, { currentPath = null } = {}) {
  const list = await validEntries(profileId);
  const entry = list.find((e) => e.id === revId);
  if (!entry) throw new Error('要回滚的旧版本已经不在了');
  const versions = require('./versions');
  const profiles = require('./profiles');
  const info = await versions.versionInfo(profileId);
  if (!info) throw new Error('游戏配置不存在');
  const modsDir = path.join(versions.gameDirFor(profileId, info), 'mods');
  await fsp.mkdir(modsDir, { recursive: true });

  let keepEnabled = true;
  if (currentPath) {
    const resolvedCur = path.resolve(currentPath);
    if (!under(resolvedCur, modsDir) || resolvedCur === path.resolve(modsDir)) {
      throw new Error('要替换的 Mod 不在当前配置的 mods 文件夹里');
    }
    keepEnabled = !/\.disabled$/i.test(resolvedCur);
    if (await exists(resolvedCur)) {
      const { mods: all } = await require('./mods').listMods(profileId, { withHash: true });
      const curMod = all.find((m) => path.resolve(m.path) === resolvedCur);
      if (!curMod || !entry.sha1 || curMod.sha1 !== entry.sha1) {
        const src = curMod && (curMod.modrinth || curMod.curseforge);
        await saveRevision(profileId, {
          filePath: resolvedCur,
          modKey: (curMod && (curMod.modrinth || curMod.curseforge)) ? modKeyOf(curMod) : entry.modKey,
          name: (curMod && curMod.name) || entry.name,
          version: (curMod && curMod.version) || '',
          fileName: path.basename(resolvedCur),
          sha1: curMod && curMod.sha1,
          source: src && src.source,
          projectId: src && src.projectId,
          versionId: src && src.versionId,
          slug: src && src.slug,
          title: src && src.title,
          icon: src && src.icon,
          url: src && src.url,
          reason: 'rollback-swap',
        }, { prune: false });
      }
      if (path.basename(resolvedCur).replace(/\.disabled$/i, '').toLowerCase() !== entry.fileName.toLowerCase()) {
        await fsp.rm(resolvedCur, { force: true });
        await profiles.setModInfo(profileId, { [path.basename(resolvedCur)]: null }).catch(() => {}); // pitfall-ok：清旧文件名元数据，下次列表会自动忽略不存在的文件
      }
    }
  }

  const destName = keepEnabled ? entry.fileName : `${entry.fileName}.disabled`;
  const dest = safeJoin(modsDir, destName, 'Mod 文件名');
  const tmp = `${dest}.aurora-tmp`;
  try {
    await fsp.copyFile(entry.path, tmp);
    await renameRetry(tmp, dest);
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {}); // pitfall-ok：清回滚复制失败的临时文件
    throw e;
  }
  if (entry.source && entry.projectId) {
    await profiles.setModInfo(profileId, {
      [entry.fileName]: {
        projectId: entry.projectId,
        versionId: entry.versionId,
        versionNumber: entry.version,
        slug: entry.slug,
        title: entry.title || entry.name,
        icon: entry.icon,
        url: entry.url,
        source: entry.source,
      },
    }).catch(() => {}); // pitfall-ok：恢复文件已完成，补充来源信息失败不挡回滚结果
  }
  await pruneProfile(profileId).catch((e) => console.warn('[modrevs] 回滚后修剪失败', e.message));
  return { file: destName, name: entry.name, version: entry.version };
}

/** 统计全部配置的旧版 Mod 备份大小与份数 */
async function usage() {
  const bRoot = backupRoot();
  const dirs = await fsp.readdir(bRoot, { withFileTypes: true }).catch(() => []); // pitfall-ok：还没有任何备份目录时返回空列表
  let total = 0;
  let count = 0;
  const profilesList = [];
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const entries = await validEntries(d.name);
    if (!entries.length) continue;
    const size = entries.reduce((s, e) => s + (e.size || 0), 0);
    total += size;
    count += entries.length;
    profilesList.push({ profile: d.name, size, count: entries.length });
  }
  return { dir: bRoot, total, count, profiles: profilesList.sort((a, b) => b.size - a.size) };
}

/** 清理全部或指定配置的旧版 Mod 备份 */
async function clean({ profile = null } = {}) {
  const bRoot = backupRoot();
  const dirs = profile ? [{ name: safeId(profile), isDirectory: () => true }] : await fsp.readdir(bRoot, { withFileTypes: true }).catch(() => []); // pitfall-ok：目录不存在时视为 0 条可清
  let removed = 0;
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const dir = revDirOf(d.name);
    if (!(await exists(dir))) continue;
    const entries = await validEntries(d.name);
    removed += entries.length;
    await rmrf(dir).catch((e) => console.warn('[modrevs] 清理回滚槽失败', e.message)); // pitfall-ok：清启动器自管的 mod-revisions 回滚槽目录，不是玩家的 mods 文件夹
  }
  return removed;
}

/** 修剪全部配置的旧版回滚槽（已删除且无主配置的旧版按天数一并清理） */
async function pruneAll() {
  const bRoot = backupRoot();
  const dirs = await fsp.readdir(bRoot, { withFileTypes: true }).catch(() => []); // pitfall-ok：无备份根目录时跳过
  // 列不出装了哪些配置时，一个都不当成「已删的配置」
  const list = await require('./versions').listInstalled().catch(() => null); // pitfall-ok：列不出来就跳过「已删配置」的清理
  const installed = list ? new Set(list.map((v) => safeId(v.id))) : null;
  const lim = limits();
  const now = Date.now();
  let removed = 0;
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const dir = revDirOf(d.name);
    if (!(await exists(dir))) continue;
    if (installed && !installed.has(d.name) && lim.days > 0) {
      const { ok } = await loadIndex(d.name);
      const entries = await validEntries(d.name);
      // 索引读不到时按 jar 自己的落盘时间算，不能因为「索引里没有」就当它们都过期了
      const stamps = ok ? entries.map((e) => e.createdAt || 0) : (await jarStamps(dir)).map((f) => f.at);
      if (stamps.every((t) => (now - t) > lim.days * DAY_MS)) {
        removed += entries.length;
        await rmrf(dir).catch((e) => console.warn('[modrevs] 清理已删配置回滚槽失败', e.message)); // pitfall-ok：清已删配置且超天数的自管 mod-revisions 备份槽
        continue;
      }
    }
    const r = await pruneProfile(d.name);
    removed += r.removed.length;
  }
  return removed;
}

module.exports = { modKeyOf, saveRevision, listRevisions, restoreRevision, pruneProfile, pruneAll, usage, clean, revDirOf, limits };
