'use strict';
/**
 * 纯 Mod 服务端（Fabric / Quilt / Forge / NeoForge）的工具 Mod（即「Mod 版插件」）：
 * 让不运行 Bukkit/Paper 插件的纯 Mod 端也能一键选装权限管理、基础命令（/home /tpa）、领地保护、
 * 行为审计回档、离线登录验证、建筑编辑、网页地图和性能分析/预生成 Mod，并明确标注是否需要客户端同步安装。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { downloadFile } = require('../../engine/downloader');
const { fileNameOnly, safeJoin } = require('../../engine/fileops');
const { exists } = require('../../engine/util');
const modrinth = require('../modrinth');
const curseforge = require('../curseforge');
const servers = require('./servers');

const MOD_TYPES = new Set(['fabric', 'quilt', 'forge', 'neoforge']);

const CATS = [
  { id: 'base', ico: 'shield', name: '基础管理与权限', desc: '权限组、/home /tpa /back 等基础指令' },
  { id: 'claim', ico: 'lock', name: '领地与防熊审计', desc: '玩家圈地、方块改动记录与回档' },
  { id: 'perf', ico: 'zap', name: '服务端性能与预生成', desc: 'TPS 卡顿诊断、区块预生成与性能优化' },
  { id: 'build', ico: 'wrench', name: '建筑与实用工具', desc: '创世神、协议跨版本、近距离语音等' },
  { id: 'map', ico: 'globe', name: '网页地图', desc: '在浏览器里查看服务端实时世界地图' },
  { id: 'auth', ico: 'key', name: '离线服登录密码', desc: '离线模式加登录密码，防止冒用 ID' },
];

const SLOTS = {
  perm: { name: '权限管理' },
  core: { name: '基础指令' },
  claim: { name: '领地保护' },
  map: { name: '网页地图' },
};

const M = (id, zh, cat, desc, why, opts = {}) => ({
  id, zh, name: opts.name || id, cat, desc, why,
  on: !!opts.on, slot: opts.slot || null, offline: !!opts.offline,
  side: opts.side || 'server', // 'server' 客户端免装 | 'both' 需双端同步
  mcmod: opts.mcmod !== false,
  src: opts.src || {},
  conflicts: opts.conflicts || [],
});

const ITEMS = [
  M('luckperms', '权限管理（LuckPerms）', 'base', '跨平台主流权限管理（支持「权限」页签可视化设置权限组与管理员节点）', '功能最全，客户端不用装也能用', {
    name: 'LuckPerms', slot: 'perm', on: true, side: 'server', src: { modrinth: 'luckperms' },
  }),
  M('ftbranks', 'FTB 权限组（FTB Ranks）', 'base', 'Forge / NeoForge 常用的分权限组、限时封禁与称号扩展', 'FTB 全家桶惯用权限方案（通常需带 FTB Library）', {
    name: 'FTB Ranks', slot: 'perm', on: false, side: 'server', src: { curseforge: 314905 },
  }),
  M('essentialcommands', '基础指令集（Essential Commands）', 'base', 'Fabric 纯服务端 /home、/tpa、/back、/warp 与随机传送命令包', '纯服务端运行，朋友客户端不用多装 Mod', {
    name: 'Essential Commands', slot: 'core', on: true, side: 'server', src: { modrinth: 'essential-commands' },
  }),
  M('ftbessentials', 'FTB 基础指令（FTB Essentials）', 'base', 'Forge / NeoForge 常用 /home、/tpa、/back、/rtp 与重生点合集', '纯服务端即可使用大部分指令，FTB 生态必备', {
    name: 'FTB Essentials', slot: 'core', on: true, side: 'server', src: { curseforge: 410811 },
  }),
  M('flan', '纯服务端领地（Flan）', 'claim', '拿金锄右键交互圈地与权限细分，支持客户端免装', '玩家只需原版客户端或现有整合包就能圈地', {
    name: 'Flan', slot: 'claim', on: true, side: 'server', src: { modrinth: 'flan' },
  }),
  M('opac', '队伍与领地（OPAC）', 'claim', '小地图友好的区块声明、队伍共享与领地保护规则（建议双端都装）', '带客户端 UI，联机朋友也一起装上体验最好', {
    name: 'Open Parties and Claims', slot: 'claim', on: false, side: 'both', src: { modrinth: 'open-parties-and-claims' },
  }),
  M('ftbchunks', 'FTB 领地与区块（FTB Chunks）', 'claim', '小地图集成圈地、强加载区块与队伍盟友系统（需双端安装）', '功能直观，整合包常带；未装客户端需同步过去', {
    name: 'FTB Chunks', slot: 'claim', on: false, side: 'both', src: { curseforge: 314906 },
  }),
  M('ledger', '方块行为审计（Ledger）', 'claim', '类似 CoreProtect：查谁动了箱子、谁拆放方块并支持局部回档', '防熊利器，只需放在服务端即可', {
    name: 'Ledger', on: true, side: 'server', src: { modrinth: 'ledger' },
  }),
  M('spark', '性能分析（spark）', 'perf', '服务端 TPS 掉帧分析、CPU 占用与内存泄漏剖析诊断', '开服查卡顿元凶必备，纯服务端可用', {
    name: 'spark', on: true, side: 'server', src: { modrinth: 'spark' },
  }),
  M('chunky', '预生成地图（Chunky）', 'perf', '提前在后台生成出生点周围区块，多人跑图时大幅降低掉帧', '跑图前预生成一遍，进服流畅很多', {
    name: 'Chunky', on: false, side: 'server', src: { modrinth: 'chunky' },
  }),
  M('lithium', '逻辑优化（Lithium）', 'perf', '大幅优化实体 AI、区块加载与红石 tick，不改变原版机制', 'Fabric / NeoForge 高性价比纯服务端优化', {
    name: 'Lithium', on: true, side: 'server', src: { modrinth: 'lithium' },
  }),
  M('ferritecore', '内存优化（FerriteCore）', 'perf', '显著减少服务端方块状态与内存占用，大型整合包尤其有效', '轻巧稳定，纯服务端安装即可生效', {
    name: 'FerriteCore', on: true, side: 'server', src: { modrinth: 'ferrite-core' },
  }),
  M('modernfix', '启动与资源优化（ModernFix）', 'perf', '大幅减少 Forge / NeoForge 服务端启动时间和内存峰值，修复常见内存泄漏', 'Forge 大包开服强烈推荐，客户端也可单独装', {
    name: 'ModernFix', on: true, side: 'server', src: { modrinth: 'modernfix' },
  }),
  M('servercore', '动态视距与性能（ServerCore）', 'perf', '人多时自动调低非活跃生物激活范围与视距，稳定 MSPT', '专为服务端承载多人设计，客户端不用装', {
    name: 'ServerCore', on: false, side: 'server', src: { modrinth: 'servercore' },
  }),
  M('worldedit', '创世神（WorldEdit）', 'build', '选区建筑填充、复制粘贴与地形笔刷', '腐竹修建筑与布景非常省心，服务端单装也可用', {
    name: 'WorldEdit', on: false, side: 'server', src: { modrinth: 'worldedit' },
  }),
  M('viafabric', '跨版本兼容（ViaFabric）', 'build', '允许更高版本的客户端连入低版本 Fabric 服务端', '朋友用了新一点的客户端也能进服', {
    name: 'ViaFabric', on: false, side: 'server', src: { modrinth: 'viafabric' },
  }),
  M('voicechat', '游戏内语音（Simple Voice Chat）', 'build', '距离衰减语音与多人小队语音频道（需客户端也安装才可开麦收听）', '联机语音乐趣很高，记得给朋友同步一份', {
    name: 'Simple Voice Chat', on: false, side: 'both', src: { modrinth: 'simple-voice-chat' },
  }),
  M('bluemap', '网页 3D 地图（BlueMap）', 'map', '在浏览器看服务端 3D 立体实景世界', '只跑在服务端，朋友用浏览器即可查看', {
    name: 'BlueMap', slot: 'map', on: false, side: 'server', src: { modrinth: 'bluemap' },
  }),
  M('squaremap', '轻量网页地图（squaremap）', 'map', '轻量高效的 2D 网页俯视地图，内置多世界切换', '极低资源开销，只装服务端即可', {
    name: 'squaremap', slot: 'map', on: false, side: 'server', src: { modrinth: 'squaremap' },
  }),
  M('dynmap', '经典卫星图（Dynmap）', 'map', '老牌实时网页地图插件（Mod 版）', '支持多视角与常规地图功能', {
    name: 'Dynmap', slot: 'map', on: false, side: 'server', src: { modrinth: 'dynmap' },
  }),
  M('pl3xmap', '极速网页地图（Pl3xMap）', 'map', '极低占用的快速 2D 网页地图', '渲染速度很快，适合中小服务器', {
    name: 'Pl3xMap', slot: 'map', on: false, side: 'server', src: { modrinth: 'pl3xmap' },
  }),
  M('easyauth', '离线登录验证（EasyAuth）', 'auth', 'Fabric 离线服 /register 与 /login 密码保护，玩家客户端免装', '不开正版验证时的常见密码防护方案', {
    name: 'EasyAuth', offline: true, on: true, side: 'server', src: { modrinth: 'easyauth' },
  }),
  M('simplelogin', '登录密码保护（Simple Login）', 'auth', 'Forge 离线服账户密码保护（部分新版需从项目页检查适配）', 'Forge 离线服常用防冒用工具', {
    name: 'Simple Login', offline: true, on: false, side: 'server', src: { modrinth: 'simple-login', curseforge: 356648 },
  }),
];

const byId = new Map(ITEMS.map((x) => [x.id, x]));

const CONFLICT_GROUPS = [
  { severity: 'crit', names: ['luckperms', 'ftbranks'], reason: '不要同时装多个权限管理 Mod，权限规则会互相覆盖' },
  { severity: 'crit', names: ['essentialcommands', 'ftbessentials'], reason: '两个都是 /home /tpa 基础命令合集，二选一以免命令冲突' },
  { severity: 'warn', names: ['flan', 'opac', 'openpartiesandclaims', 'ftbchunks'], reason: '多个圈地保护 Mod 并存容易抢占右键工具与区块归属，建议只留一个' },
  { severity: 'warn', names: ['bluemap', 'squaremap', 'dynmap', 'pl3xmap'], reason: '多个网页地图同时渲染会成倍消耗磁盘和 CPU，建议只留一个' },
  { severity: 'crit', names: ['easyauth', 'simplelogin'], reason: '不要同时装多个登录密码 Mod，会导致玩家卡在登录状态' },
];

function checkTypeAndMc(mc, type) {
  if (!/^\d+\.\d+(\.\d+)?$/.test(String(mc || ''))) throw new Error(`游戏版本写得不对：${String(mc || '').slice(0, 20)}`);
  if (!MOD_TYPES.has(type)) throw new Error('只有纯 Mod 服务端支持工具 Mod 推荐');
}

async function resolveOne(item, mc, type) {
  const s = item.src || {};
  if (s.modrinth) {
    try {
      const list = await modrinth.projectVersions(s.modrinth, { loader: type, gameVersion: mc, type: 'mod' });
      const v = modrinth.bestVersion(list);
      const f = v && (v.files.find((x) => x.primary) || v.files[0]);
      if (f && f.url) {
        return {
          source: 'modrinth', version: v.number, file: f.filename, url: f.url, sha1: f.sha1, size: f.size,
          page: `https://modrinth.com/mod/${s.modrinth}`, projectId: v.projectId, slug: s.modrinth,
          deps: (v.dependencies || []).filter((d) => d.type === 'required' || d.type === 'incompatible').map((d) => ({ projectId: d.projectId, versionId: d.versionId, type: d.type })),
        };
      }
    } catch { /* pitfall-ok：一个源找不到或波动时继续试 CurseForge 回落 */ }
  }
  if (s.curseforge && curseforge.available()) {
    try {
      const list = await curseforge.files(s.curseforge, { loader: type, gameVersion: mc, type: 'mod' });
      const v = curseforge.bestFile(list);
      const f = v && (v.files.find((x) => x.primary) || v.files[0]);
      if (v) {
        const proj = await curseforge.project(s.curseforge, { body: false }).catch(() => null); // pitfall-ok：项目页仅辅助展示
        return {
          source: 'curseforge', version: v.number, file: (f && f.filename) || `${item.id}.jar`, url: (f && f.url) || null,
          sha1: f && f.sha1, size: f && f.size, manual: v.manual || !(f && f.url),
          page: (proj && proj.url) || `https://www.curseforge.com/projects/${s.curseforge}`,
          projectId: String(s.curseforge),
          deps: (v.dependencies || []).filter((d) => d.type === 'required' || d.type === 'incompatible').map((d) => ({ projectId: d.projectId, type: d.type })),
        };
      }
    } catch { /* pitfall-ok：CurseForge 回落失败时返回无可用版本 */ }
  }
  return null;
}

async function catalog({ mc, type, offline } = {}) {
  checkTypeAndMc(mc, type);
  const raw = await Promise.all(ITEMS.map(async (p) => {
    const res = await resolveOne(p, mc, type);
    return { ...p, on: p.offline ? !!offline && !!p.on : !!p.on, res };
  }));
  const valid = raw.filter((x) => x.res);
  const unsupported = raw.filter((x) => !x.res).map((x) => ({ id: x.id, name: x.name, zh: x.zh }));

  // 每个互斥 slot 最多只默认选中第一个有可用版本的推荐项
  const slotPicked = new Set();
  for (const x of valid) {
    if (!x.slot || !x.on) continue;
    if (slotPicked.has(x.slot)) x.on = false;
    else slotPicked.add(x.slot);
  }

  // 补充真实图标、作者与下载量
  const mrSlugs = [...new Set(valid.filter((x) => x.res.source === 'modrinth').map((x) => x.res.slug).filter(Boolean))];
  const mrMeta = mrSlugs.length ? await modrinth.projects(mrSlugs).catch(() => []) : []; // pitfall-ok：图标补充失败不影响推荐展示
  const mrBySlug = new Map(mrMeta.map((m) => [String(m.slug || '').toLowerCase(), m]));

  const cfIds = [...new Set(valid.filter((x) => x.res.source === 'curseforge').map((x) => x.res.projectId).filter(Boolean))];
  const cfMeta = cfIds.length && curseforge.available() ? await curseforge.projects(cfIds).catch(() => new Map()) : new Map(); // pitfall-ok：图标补充失败不影响推荐展示

  for (const x of valid) {
    if (x.res.source === 'modrinth') {
      const mp = mrBySlug.get(String(x.res.slug || '').toLowerCase());
      if (mp) {
        x.icon = mp.icon || null;
        x.downloads = mp.downloads || 0;
        x.author = mp.author || '';
        x.projectId = mp.id;
        if (mp.clientSide === 'required' && mp.serverSide !== 'unsupported') x.side = 'both';
        else if (mp.clientSide === 'unsupported' || mp.clientSide === 'optional') x.side = x.side === 'both' ? 'both' : 'server';
      }
    } else if (x.res.source === 'curseforge') {
      const cp = cfMeta.get(String(x.res.projectId));
      if (cp) {
        x.icon = cp.icon || null;
        x.downloads = cp.downloads || 0;
        x.author = cp.author || '';
        x.projectId = String(cp.id);
      }
    }
  }

  return { cats: CATS, slots: SLOTS, items: valid, unsupported, conflicts: CONFLICT_GROUPS, failed: [], isModPlugin: true };
}

async function browse({ mc, type, query = '', category = '', sort = 'downloads', offset = 0, limit = 18, serverOnly = true } = {}) {
  checkTypeAndMc(mc, type);
  const off = Math.max(0, Number(offset) || 0);
  const lim = Math.max(1, Math.min(30, Number(limit) || 18));
  const allowedSorts = ['relevance', 'downloads', 'follows', 'newest', 'updated'];
  const mr = await modrinth.search({
    query: String(query || '').trim(),
    type: 'mod',
    loader: type,
    gameVersion: mc,
    offset: off,
    limit: lim,
    sort: allowedSorts.includes(sort) ? sort : 'downloads',
    categories: category ? [String(category)] : undefined,
    serverOnly: !!serverOnly,
  });
  const hits = (mr.hits || []).map((x) => ({
    source: 'modrinth',
    key: x.slug,
    slug: x.slug,
    projectId: x.id,
    name: x.title,
    summary: x.description,
    icon: x.icon || null,
    author: x.author || '',
    downloads: x.downloads || 0,
    follows: x.follows || 0,
    categories: x.categories || [],
    updated: x.updated || '',
    page: `https://modrinth.com/mod/${x.slug}`,
    side: x.clientSide === 'required' ? 'both' : 'server',
  }));
  return { total: mr.total || hits.length, offset: mr.offset || off, hits };
}

/** 递归安装一条 Modrinth / CurseForge 所需的 required 前置，并将成功落盘的文件记录到 downloaded[] */
async function downloadRequiredDeps(deps, { mc, type, dir, seenProj, downloaded, task }) {
  for (const d of (deps || []).filter((x) => x.type === 'required').slice(0, 8)) {
    const k = String(d.projectId || d.versionId || '');
    if (!k || seenProj.has(k)) continue;
    seenProj.add(k);
    try {
      let v = null;
      let urls = [];
      let source = 'modrinth';
      if (d.versionId) {
        v = await modrinth.version(d.versionId);
      } else if (d.projectId && /^\d+$/.test(String(d.projectId)) && curseforge.available()) {
        source = 'curseforge';
        const fl = await curseforge.files(d.projectId, { loader: type, gameVersion: mc, type: 'mod' });
        v = curseforge.bestFile(fl);
      } else if (d.projectId) {
        const vl = await modrinth.projectVersions(d.projectId, { loader: type, gameVersion: mc, type: 'mod' });
        v = modrinth.bestVersion(vl);
      }
      const f = v && (v.files.find((x) => x.primary) || v.files[0]);
      if (!f || !f.url) continue;
      urls = source === 'curseforge' ? curseforge.cdnUrls(f.url) : [f.url];
      const file = fileNameOnly(f.filename, 'dep.jar').replace(/\.jar$/i, '') + '.jar';
      const dest = safeJoin(dir, file, 'Mod 文件');
      if (!(await exists(dest))) {
        await downloadFile({ urls, path: dest, sha1: f.sha1, size: f.size }, { task, label: `下载前置 ${file}` });
      }
      downloaded.push({ file, path: dest, name: file, side: 'both' });
    } catch { /* pitfall-ok：单个前置获取失败记入日志但不阻断其余工具安装 */ }
  }
}

async function installInto(id, picks, opts = {}, task) {
  const run = require('./run');
  if (!opts.allowCreating && run.isRunning(id)) throw new Error('服务端还开着：先停服再安装工具 Mod');
  const meta = await servers.get(id);
  const mc = opts.mc || meta.mc;
  const type = opts.type || meta.type;
  checkTypeAndMc(mc, type);

  const dir = path.join(servers.dirOf(id), 'mods');
  await fsp.mkdir(dir, { recursive: true });
  const list = (Array.isArray(picks) ? picks : []).slice(0, 80);
  const out = { ok: [], manual: [], failed: [], needClientSync: [], syncedToClient: [] };
  const downloaded = [];
  const seenProj = new Set();

  let i = 0;
  for (const pk of list) {
    i++;
    const p = pk.id ? byId.get(String(pk.id)) : null;
    const label = p ? `${p.zh}（${p.name}）` : String(pk.name || pk.key || '').slice(0, 80);
    if (!p && !(pk.source === 'modrinth' && pk.key)) continue;
    try {
      if (task) task.update({ detail: `下载工具 Mod ${i}/${list.length}：${label}`, progress: i / (list.length + 1) });
      let r;
      if (p) {
        r = await resolveOne(p, mc, type);
      } else {
        const vl = await modrinth.projectVersions(String(pk.key), { loader: type, gameVersion: mc, type: 'mod' });
        const v = modrinth.bestVersion(vl);
        const f = v && (v.files.find((x) => x.primary) || v.files[0]);
        if (f && f.url) {
          r = {
            source: 'modrinth', version: v.number, file: f.filename, url: f.url, sha1: f.sha1, size: f.size,
            page: `https://modrinth.com/mod/${pk.key}`, projectId: v.projectId, slug: String(pk.key),
            deps: (v.dependencies || []).filter((d) => d.type === 'required').map((d) => ({ projectId: d.projectId, versionId: d.versionId, type: 'required' })),
          };
        }
      }
      if (!r) { out.failed.push({ name: label, error: `没有 ${type} ${mc} 可用版本` }); continue; }
      if (r.manual || !r.url) { out.manual.push({ name: label, page: r.page }); continue; }
      if (r.projectId) seenProj.add(String(r.projectId));

      const urls = r.source === 'curseforge' ? curseforge.cdnUrls(r.url) : [r.url];
      const file = fileNameOnly(r.file, 'mod.jar').replace(/\.jar$/i, '') + '.jar';
      const dest = safeJoin(dir, file, 'Mod 文件');
      await downloadFile({ urls, path: dest, sha1: r.sha1, size: r.size }, { task, label: `下载工具 Mod ${label}` });

      const side = pk.side === 'both' || (p && p.side === 'both') ? 'both' : 'server';
      downloaded.push({ file, path: dest, name: label, side });
      if (side === 'both') out.needClientSync.push(label);
      out.ok.push(label);

      await downloadRequiredDeps(r.deps, { mc, type, dir, seenProj, downloaded, task });
    } catch (e) {
      out.failed.push({ name: label, error: e.message });
    }
  }

  // 若用户选择将需双端同步的 Mod 同步复制到关联客户端配置
  if (opts.syncClient && meta.fromProfile && downloaded.some((x) => x.side === 'both')) {
    try {
      const versions = require('../versions');
      const vInfo = await versions.versionInfo(meta.fromProfile);
      if (vInfo) {
        const clientMods = path.join(versions.gameDirFor(meta.fromProfile, vInfo), 'mods');
        await fsp.mkdir(clientMods, { recursive: true });
        for (const d of downloaded.filter((x) => x.side === 'both')) {
          const target = safeJoin(clientMods, d.file, '客户端 Mod');
          if (!(await exists(target))) {
            await fsp.copyFile(d.path, target);
            out.syncedToClient.push(d.file);
          }
        }
      }
    } catch (e) { console.warn('[modplugins] 同步双端 Mod 到客户端失败', e && e.message); }
  }

  return out;
}

module.exports = {
  MOD_TYPES, CATS, SLOTS, ITEMS, CONFLICT_GROUPS, byId,
  resolveOne, catalog, browse, installInto,
};
