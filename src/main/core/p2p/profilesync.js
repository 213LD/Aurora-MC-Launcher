'use strict';
/**
 * 联机时对比房主和自己的游戏配置（aurora:profile 扩展，两边都用极光启动器时才有）。
 * 房主发：游戏版本、加载器、启用的 Mod（文件名、SHA-1、大小、Mod ID、版本、Modrinth / CurseForge 来源）。
 * 来加入的人对比出：游戏版本 / 加载器一不一样、缺哪些 Mod、哪些版本不同、自己多装了哪些。
 * 补装只从 Modrinth（按 SHA-1 找到同一个文件）和 CurseForge（房主记着的来源）下载，不在房间里直接传 jar。
 */
const path = require('path');

const MAX_MODS = 1000;

function cleanStr(v, n = 200) { return typeof v === 'string' ? v.slice(0, n) : ''; }

/** 房主这边：要发出去的配置信息 */
async function describe(versionId) {
  if (!versionId) return null;
  const versions = require('../versions');
  const info = await versions.versionInfo(versionId);
  if (!info) return null;
  let mods = [];
  try {
    const r = await require('../mods').listMods(versionId, { withHash: true });
    mods = (r.mods || []).filter((m) => m.enabled).slice(0, MAX_MODS).map((m) => ({
      name: cleanStr(m.name, 100), file: cleanStr(m.file, 200), sha1: cleanStr(m.sha1, 40), size: Number(m.size) || 0,
      id: cleanStr((m.ids && m.ids[0]) || m.id || '', 100), version: cleanStr(m.version, 60), env: cleanStr(m.env, 10),
      modrinth: m.modrinth && m.modrinth.projectId ? { projectId: cleanStr(m.modrinth.projectId, 40), versionId: cleanStr(m.modrinth.versionId, 40) } : null,
      curseforge: m.curseforge && m.curseforge.projectId ? { projectId: Number(m.curseforge.projectId) || 0, fileId: Number(m.curseforge.fileId) || 0 } : null,
    }));
  } catch { /* 读不出 Mod 就只发版本 */ }
  return {
    format: 1,
    name: cleanStr(versionId, 100),
    mc: cleanStr(info.mcVersion, 40),
    loader: info.loader && info.loader.type ? { type: cleanStr(info.loader.type, 20), version: cleanStr(info.loader.version, 60) } : null,
    mods,
  };
}

/** 别人发来的配置信息：只留认得的字段 */
function sanitize(p) {
  if (!p || typeof p !== 'object') return null;
  const mods = Array.isArray(p.mods) ? p.mods.slice(0, MAX_MODS).map((m) => ({
    name: cleanStr(m && m.name, 100), file: path.basename(cleanStr(m && m.file, 200).replace(/\\/g, '/')), sha1: /^[0-9a-f]{40}$/i.test(m && m.sha1) ? m.sha1.toLowerCase() : '',
    size: Number(m && m.size) || 0, id: cleanStr(m && m.id, 100), version: cleanStr(m && m.version, 60), env: cleanStr(m && m.env, 10),
    modrinth: m && m.modrinth && /^[A-Za-z0-9]{6,12}$/.test(m.modrinth.projectId || '') ? { projectId: m.modrinth.projectId, versionId: /^[A-Za-z0-9]{6,12}$/.test(m.modrinth.versionId || '') ? m.modrinth.versionId : '' } : null,
    curseforge: m && m.curseforge && Number(m.curseforge.projectId) > 0 ? { projectId: Number(m.curseforge.projectId), fileId: Number(m.curseforge.fileId) || 0 } : null,
  })) : [];
  return {
    name: cleanStr(p.name, 100), mc: cleanStr(p.mc, 40),
    loader: p.loader && typeof p.loader.type === 'string' ? { type: cleanStr(p.loader.type, 20), version: cleanStr(p.loader.version, 60) } : null,
    mods,
  };
}

/** 只装在客户端的 Mod（小地图、光影之类）：房主没有也不影响进房间 */
const clientOnly = (m) => m.env === 'client';

/**
 * 对比：返回 { sameGame, mcDiff, loaderDiff, missing[], different[], extra[], ok }。
 * ok = 游戏版本、加载器类型一样，而且没有缺的、没有版本不同的（这时不用弹提醒）
 */
async function compare(hostProfile, versionId) {
  const host = sanitize(hostProfile);
  if (!host) return null;
  const versions = require('../versions');
  const info = await versions.versionInfo(versionId);
  if (!info) throw new Error('这个游戏配置不存在');
  const mine = { mc: info.mcVersion || '', loader: info.loader && info.loader.type ? info.loader : null };
  const mcDiff = !!host.mc && host.mc !== mine.mc;
  const ht = host.loader ? host.loader.type : '';
  const mt = mine.loader ? mine.loader.type : '';
  const loaderDiff = ht !== mt;
  const loaderVersionDiff = !loaderDiff && !!ht && !!host.loader.version && host.loader.version !== (mine.loader.version || '');
  let local = [];
  try { local = ((await require('../mods').listMods(versionId, { withHash: true })).mods || []); } catch { local = []; }
  const enabled = local.filter((m) => m.enabled);
  const bySha = new Set(enabled.map((m) => m.sha1).filter(Boolean));
  const idOf = (m) => String((m.ids && m.ids[0]) || m.id || '').toLowerCase();
  const byId = new Map(enabled.map((m) => [idOf(m), m]).filter(([k]) => k));
  const missing = [];
  const different = [];
  const hostIds = new Set();
  for (const m of host.mods) {
    const id = String(m.id || '').toLowerCase();
    if (id) hostIds.add(id);
    if (m.sha1 && bySha.has(m.sha1)) continue;
    const same = id ? byId.get(id) : null;
    if (same) different.push({ host: m, mine: { file: same.file, path: same.path, version: same.version || '', sha1: same.sha1 || '' } });
    else missing.push(m);
  }
  const hostShas = new Set(host.mods.map((m) => m.sha1).filter(Boolean));
  const extra = enabled.filter((m) => !(m.sha1 && hostShas.has(m.sha1)) && !(idOf(m) && hostIds.has(idOf(m))))
    .map((m) => ({ file: m.file, name: m.name, env: m.env || '', clientOnly: m.env === 'client' }));
  const blocking = missing.filter((m) => !clientOnly(m));
  return {
    host: { name: host.name, mc: host.mc, loader: host.loader, mods: host.mods.length },
    mine: { name: versionId, mc: mine.mc, loader: mine.loader },
    sameGame: !mcDiff && !loaderDiff,
    mcDiff, loaderDiff, loaderVersionDiff,
    missing, different, extra,
    ok: !mcDiff && !loaderDiff && !blocking.length && !different.length,
  };
}

/**
 * 在 versionId 这个配置里补上房主有、自己没有的 Mod；版本不同的把自己那份停用（改成 .disabled，能改回来）再装房主的。
 * 返回 { installed[], disabled[], unavailable[] }
 */
async function apply(hostProfile, versionId, task) {
  const diff = await compare(hostProfile, versionId);
  if (!diff) throw new Error('没有房主的配置信息');
  if (!diff.sameGame) throw new Error('游戏版本或加载器和房主的不一样，没法在这个配置里补装。新建一个配置再试');
  const modrinth = require('../modrinth');
  const mods = require('../mods');
  const want = [...diff.missing, ...diff.different.map((d) => d.host)];
  const out = { installed: [], disabled: [], unavailable: [] };
  if (!want.length) return out;
  if (task) task.update({ detail: '在 Modrinth 上找同一个文件…', progress: -1 });
  let found = {};
  try { found = await modrinth.identify(want.map((m) => m.sha1).filter(Boolean)); } catch (e) { if (task) task.update({ detail: `Modrinth 暂时用不了：${e.message}` }); }
  // 版本不同的先停用自己那份（装好房主的之后才算数；装不上的不停用）
  for (const m of want) {
    const pv = m.sha1 ? found[m.sha1] : null;
    let ok = false;
    if (pv) {
      try { await mods.installProjectVersion({ versionId, projectVersion: pv, withDeps: false }, task || { update() {} }); ok = true; } catch (e) { if (e.cancelled) throw e; }
    } else if (m.curseforge && m.curseforge.fileId) {
      try {
        const cf = require('../curseforge');
        const pv2 = await cf.file(m.curseforge.projectId, m.curseforge.fileId);
        const r = await cf.installFile({ versionId, projectVersion: pv2, withDeps: false }, task || { update() {} });
        // 作者关了第三方下载的文件装不上（要玩家自己去网页下载），算找不到
        ok = !(r && r.manual && r.manual.length);
      } catch (e) { if (e.cancelled) throw e; }
    }
    if (!ok) { out.unavailable.push({ name: m.name || m.file, file: m.file }); continue; }
    out.installed.push(m.name || m.file);
    const d = diff.different.find((x) => x.host === m);
    if (d && d.mine.path) {
      try { await mods.toggleMod(d.mine.path, false); out.disabled.push(d.mine.file); } catch { /* 停用不了就留着，界面上会列出 */ }
    }
  }
  return out;
}

module.exports = { describe, sanitize, compare, apply, clientOnly };
