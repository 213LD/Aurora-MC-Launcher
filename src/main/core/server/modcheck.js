'use strict';
/**
 * 一键检查 Mod：游戏配置里每个启用的 Mod 能不能放进服务端，说明根据；判断不了的交给玩家选。
 * 线索（从强到弱）：
 * 1. Mod 自己写的：Fabric / Quilt 的 environment（client 只装在客户端、server 只装在服务端），Forge / NeoForge 的 clientSideOnly = true；
 * 2. Modrinth 上作者标的：server_side = unsupported 是只装在客户端；required / optional 是服务端能用（按 SHA-1 认出是哪个项目）；
 * 3. 常见的只装在客户端的 Mod（光影、小地图、帧率优化、界面类），按 Mod ID 认；
 * 4. Forge 的 displayTest = IGNORE_SERVER_VERSION：多半只装在客户端，但只当线索，交给玩家选。
 * 结论：server（放进服务端）、client（不放）、unknown（判断不了，默认放：大多数 Mod 两边都要）。
 */
const KNOWN_CLIENT = new Set([
  'optifine', 'sodium', 'sodium-extra', 'sodiumextra', 'reeses_sodium_options', 'reeses-sodium-options', 'iris', 'oculus', 'embeddium', 'rubidium', 'indium',
  'modmenu', 'xaerominimap', 'xaeroworldmap', 'xaerominimapfair', 'entityculling', 'dynamic_fps', 'dynamicfps', 'zoomify', 'lambdynlights', 'continuity',
  'immediatelyfast', 'skinlayers3d', 'notenoughanimations', 'betterf3', 'controlling', 'mousetweaks', 'chat_heads', 'fpsreducer', 'cullleaves',
  'enhancedblockentities', 'betterbiomeblend', 'emojitype', 'smoothboot', 'betterthirdperson', 'freecam', 'litematica', 'minihud', 'tweakeroo', 'itemscroller',
  'inventoryprofilesnext', 'durabilitytooltip', 'legendarytooltips', 'equipmentcompare', 'firstperson', 'firstpersonmod', 'visuality', 'wavey_capes', 'capes',
]);

const { BUILTIN } = require('../troubleshoot/compat');
const ALL_BUILTIN = new Set(Object.values(BUILTIN).flat().map((x) => x.toLowerCase()));

const NAME = { client: '只装在客户端', server: '放进服务端', unknown: '判断不了' };

/** 一个 Mod 的结论：{ verdict, reasons[], hint } */
function judge(m, mr) {
  const reasons = [];
  const ids = [...new Set([...(m.ids || []), m.id].filter(Boolean).map((x) => String(x).toLowerCase()))];
  // 1. Mod 自己写的
  if (m.env === 'client') return { verdict: 'client', reasons: ['Mod 自己写明只在客户端运行（environment = client）'] };
  if (m.forgeSide === 'client') return { verdict: 'client', reasons: ['Mod 自己写明只装在客户端（clientSideOnly）'] };
  if (m.env === 'server') return { verdict: 'server', reasons: ['Mod 自己写明只在服务端运行'] };
  // 2. Modrinth
  if (mr && mr.serverSide === 'unsupported') return { verdict: 'client', reasons: ['Modrinth 上作者标了「服务端不支持」'] };
  if (mr && (mr.serverSide === 'required' || mr.serverSide === 'optional')) {
    reasons.push(mr.serverSide === 'required' ? 'Modrinth 上作者标了「服务端需要」' : 'Modrinth 上作者标了「服务端可选」');
    if (mr.serverSide === 'optional' && mr.clientSide === 'required') reasons.push('服务端可以不装，装上也没关系');
    return { verdict: 'server', reasons };
  }
  // 3. 常见的客户端 Mod
  if (ids.some((x) => KNOWN_CLIENT.has(x))) return { verdict: 'client', reasons: ['常见的只装在客户端的 Mod（画面、界面、小地图之类）'] };
  // 4. 线索
  if (m.forgeSide === 'client-hint') return { verdict: 'unknown', hint: 'client', reasons: ['Mod 写了「服务端装不装都行」，多半只装在客户端'] };
  if (m.env === '*' && (m.loader === 'fabric' || m.loader === 'quilt')) return { verdict: 'unknown', hint: 'server', reasons: ['Mod 写的是两边都能装，但很多客户端 Mod 也这么写'] };
  return { verdict: 'unknown', hint: 'server', reasons: ['Mod 没写，Modrinth 上也查不到'] };
}

/**
 * 必需前置闭包：服务端已经决定要装的 Mod 如果声明了必需的前置（且未标明只装在服务端/客户端冲突），
 * 即使该前置带着 displayTest=IGNORE_SERVER_VERSION（被误归为 client-hint），也自动一起放进服务端；
 * 绝不覆盖用户在 choices 里显式关闭的项，也不强拉 env==='client' / forgeSide==='client' 的纯客户端 Mod。
 */
function expandRequiredDeps(entries) {
  const byModId = new Map();
  for (const e of entries) {
    const m = e.m || {};
    const ids = [...new Set([...(m.ids || []), m.id, ...(m.provides || [])].filter(Boolean).map((x) => String(x).toLowerCase()))];
    for (const id of ids) {
      if (!byModId.has(id)) byModId.set(id, []);
      byModId.get(id).push(e);
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const e of entries) {
      if (!e.include) continue;
      const m = e.m || {};
      const byLoader = m.byLoader || {};
      const caller = m.name || m.id || m.file || '';
      for (const sec of Object.values(byLoader)) {
        const deps = (sec && (sec.serverDeps || sec.deps)) || {};
        for (const rawId of Object.keys(deps)) {
          const depId = String(rawId || '').toLowerCase();
          if (!depId || ALL_BUILTIN.has(depId)) continue;
          const providers = byModId.get(depId);
          if (!providers || providers.some((p) => p.include)) continue;
          const pick = providers.find((p) => !p.chosen && (!p.m || (p.m.env !== 'client' && p.m.forgeSide !== 'client')));
          if (!pick) continue;
          pick.auto = true;
          pick.include = true;
          if (!pick.requiredBy) pick.requiredBy = [];
          if (caller && !pick.requiredBy.includes(caller)) pick.requiredBy.push(caller);
          changed = true;
        }
      }
    }
  }
  for (const e of entries) {
    if (e.requiredBy && e.requiredBy.length) {
      const note = `被服务端要装的 Mod（${e.requiredBy.join('、')}）声明为必需前置，已自动保留`;
      if (!e.reasons) e.reasons = [];
      if (!e.reasons.includes(note)) e.reasons.push(note);
    }
  }
  return entries;
}

/**
 * 检查。opts.online：去 Modrinth 查（默认查；没网时只按本地线索）。
 * 返回 { mods: [{ file, name, id, verdict, include, reasons, hint }], online, counts }
 */
async function check(profileId, { online = true, choices = null } = {}) {
  const r = await require('../mods').listMods(profileId, { withHash: true });
  const list = (r.mods || []).filter((m) => m.enabled && /\.jar$/i.test(m.file));
  let byProject = {};
  let projectOf = {};
  let onlineOk = false;
  if (online && list.length) {
    try {
      const modrinth = require('../modrinth');
      const found = await modrinth.identify(list.map((m) => m.sha1).filter(Boolean));
      for (const [sha, v] of Object.entries(found)) projectOf[sha] = v.projectId;
      const projects = await modrinth.projects([...new Set(Object.values(projectOf))]);
      byProject = Object.fromEntries(projects.map((p) => [p.id, p]));
      onlineOk = true;
    } catch { byProject = {}; projectOf = {}; } // pitfall-ok：查不到 Modrinth 就只按本地线索，结果里写着 online: false
  }
  const ch = choices || {};
  const entries = list.map((m) => {
    const mr = m.sha1 && projectOf[m.sha1] ? byProject[projectOf[m.sha1]] : null;
    const j = judge(m, mr);
    const key = keyOf(m);
    const chosen = typeof ch[key] === 'boolean';
    const auto = j.verdict === 'client' ? false : j.verdict === 'server' ? true : j.hint !== 'client';
    return { m, file: m.file, name: m.name, id: (m.ids && m.ids[0]) || m.id || '', key, verdict: j.verdict, reasons: [...j.reasons], hint: j.hint || '', auto, include: chosen ? ch[key] : auto, chosen };
  });
  expandRequiredDeps(entries);
  const mods = entries.map(({ m: _m, requiredBy: _rb, ...rest }) => rest);
  const counts = { server: 0, client: 0, unknown: 0 };
  for (const m of mods) counts[m.verdict]++;
  return { mods, online: onlineOk, counts };
}

/** 玩家的选择按 Mod ID 记（换了版本、文件名变了也认得），没有 ID 的按文件名 */
const keyOf = (m) => String((m.ids && m.ids[0]) || m.id || m.file).toLowerCase();

module.exports = { check, judge, keyOf, expandRequiredDeps, KNOWN_CLIENT, NAME };
