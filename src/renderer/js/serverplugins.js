'use strict';
/*
 * 服务端插件选购面板：既用在「新建服务端向导」，也通过 openModal 用在已有服务端的「插件」页签。
 * 支持两种模式切换：
 *   1. 「按功能推荐（可切换同类）」：按功能卡片筛选，同一职能（权限/基础核心/领地/建筑/地图）可用单选切换同类替代品（如 LuckPerms / GroupManager / PermissionsEx）；
 *   2. 「浏览热门 & 搜索」：自动加载当前服务端版本的热门插件并支持分类、排序、翻页、关键词搜索、真实图标、MC 百科信息（内部版）与一键翻译。
 * A.serverPlugins = { step, picks, openModal }
 */
(function () {
  const { h, icon, api } = A;
  const SRC = { modrinth: 'Modrinth', hangar: 'Hangar', spigot: 'SpigotMC' };
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const DEFAULT_SLOTS = {
    perm: { name: '权限管理' },
    core: { name: '基础核心命令' },
    claim: { name: '领地保护' },
    build: { name: '建筑编辑' },
    map: { name: '网页地图' },
  };
  const optLabel = (p) => {
    if (!p) return '';
    if (p.zh && p.name && p.zh.toLowerCase().includes(p.name.toLowerCase())) return p.zh;
    return p.zh ? `${p.zh} (${p.name})` : p.name;
  };
  function detailTip(p, { slotName, clash } = {}) {
    if (!p) return '';
    const r = p.res || {};
    const title = optLabel(p);
    const lines = [slotName ? `${slotName}：${title}` : title];
    const meta = [
      SRC[r.source || p.source] || r.source || p.source,
      r.version ? `版本 ${r.version}` : '',
      p.downloads ? `${A.fmtNum(p.downloads)} 下载` : '',
      p.side === 'both' ? '需双端同步' : p.side === 'server' ? '仅服务端免装' : '',
    ].filter(Boolean);
    if (meta.length) lines.push(meta.join(' · '));
    const desc = p.desc || p.summary || '';
    if (desc) lines.push(desc);
    if (p.why) lines.push(`推荐理由：${p.why}`);
    if (clash && clash.reason) lines.push(`⚠ ${clash.reason}`);
    return lines.join('\n');
  }
  const DEFAULT_CONFLICTS = [
    { severity: 'crit', names: ['worldedit', 'fastasyncworldedit', 'fawe'], reason: '创世神与快速创世神不能同时装，二选一' },
    { severity: 'crit', names: ['luckperms', 'groupmanager', 'permissionsex', 'pex', 'ultrapermissions', 'bpermissions'], reason: '不要同时装多个权限插件，权限会互相冲突' },
    { severity: 'crit', names: ['essentialsx', 'essentials', 'cmi', 'sunlight'], reason: 'EssentialsX、CMI 与 SunLight 都是基础命令合集，命令和经济系统会冲突' },
    { severity: 'crit', names: ['essentialsx', 'essentials', 'huskhomes'], reason: '和基础命令合集的 /home、/tpa 等传送命令重复，只留一个' },
    { severity: 'crit', names: ['authme', 'authmereloaded', 'nlogin', 'loginsecurity', 'fastlogin'], reason: '不要同时装多个登录验证插件，会导致进服验证冲突' },
    { severity: 'crit', names: ['vault', 'vaultunlocked'], reason: 'Vault 与 VaultUnlocked 提供同一个经济接口，不要同时装' },
    { severity: 'warn', names: ['griefprevention', 'residence', 'lands', 'towny', 'claimchunk', 'griefdefender'], reason: '同时装多个领地插件容易抢占圈地工具和保护范围，建议只留一个' },
    { severity: 'warn', names: ['bluemap', 'dynmap', 'squaremap', 'pl3xmap'], reason: '同时装多个网页地图插件会占用大量硬盘和 CPU，建议只留一个' },
    { severity: 'warn', names: ['quickshop', 'quickshophikari', 'chestshop', 'shopkeepers'], reason: '同类商店插件功能重叠，建议确认是否需要同时使用' },
  ];
  const BROWSE_CATS = [
    ['', '全部分类'],
    ['economy', '经济 / 商店'],
    ['management', '管理 / 权限'],
    ['chat', '聊天 / 社交'],
    ['world-generation', '世界 / 地形'],
    ['game-mechanics', '玩法 / 机制'],
    ['utility', '实用工具'],
    ['optimization', '性能优化'],
  ];
  const BROWSE_MOD_CATS = [
    ['', '全部分类'],
    ['management', '管理 / 权限'],
    ['utility', '实用工具'],
    ['optimization', '性能优化'],
    ['worldgen', '世界 / 地形'],
    ['social', '社交 / 语音'],
    ['technology', '科技'],
    ['decoration', '装饰'],
  ];
  const BROWSE_SORTS = [
    ['downloads', '按下载量'],
    ['relevance', '按相关度'],
    ['updated', '按最近更新'],
    ['newest', '按最新发布'],
  ];

  // MC 百科上有的（同时也是 Mod 的插件）或内部版查到的给「百科」；公开版为空不显示
  const wikiOf = (p) => {
    if (p && p.mcmodUrl) return p.mcmodUrl;
    return (p && p.mcmod && A.mcmodUi && A.mcmodUi.searchUrl ? A.mcmodUi.searchUrl(p.name) : '');
  };

  function renderIcon(src, size = 32) {
    if (src) {
      return h('img.pr-ico.srv-plugin-img', {
        src, alt: '', loading: 'lazy',
        onerror: (e) => { e.target.replaceWith(h('span.srv-plug-ico', icon('puzzle', Math.min(20, size)))); },
      });
    }
    return h('span.srv-plug-ico', icon('puzzle', 18));
  }

  /** state：{ key, mode, loading, error, cats, slots, items, picked, on, extra, browse, trMap } */
  function step({ mc, type, offline, state: S, typeName, onChange, test, installedNames, modeKind = 'plugin' }) {
    const el = h('div.srv-plug');
    const isMod = modeKind === 'modplugin';
    const key = `${modeKind}|${type}|${mc}|${offline ? 1 : 0}`;
    const installedSet = new Set((installedNames || []).map((n) => norm(n)).filter(Boolean));
    if (!S.mode) S.mode = 'rec';
    if (!S.trMap) S.trMap = new Map();
    if (!S.slotLast) S.slotLast = new Map();
    if (!S.browse) S.browse = { loading: false, error: '', query: '', category: '', sort: 'downloads', offset: 0, limit: 18, total: 0, hits: [], partial: '', initDone: false, serverOnly: true };
    const draw = () => A.mount(el, body());

    async function load() {
      if (S.key === key && (S.items || S.loading)) return;
      Object.assign(S, {
        key, loading: true, error: '', items: null, cats: [], slots: DEFAULT_SLOTS,
        picked: S.picked || null, on: new Map(), slotLast: new Map(), extra: S.extra || [],
        conflicts: DEFAULT_CONFLICTS, unsupported: [],
      });
      S.browse = { ...S.browse, loading: false, error: '', offset: 0, total: 0, hits: [], partial: '', initDone: false };
      draw();
      try {
        const r = test ? JSON.parse(JSON.stringify(test)) : await api(isMod ? 'servers:modPluginCatalog' : 'servers:pluginCatalog', { mc, type, offline: !!offline });
        if (S.key !== key) return;
        S.cats = r.cats || [];
        S.slots = { ...DEFAULT_SLOTS, ...(r.slots || {}) };
        S.items = r.items || [];
        S.failed = r.failed || [];
        S.conflicts = Array.isArray(r.conflicts) && r.conflicts.length ? r.conflicts : DEFAULT_CONFLICTS;
        S.unsupported = r.unsupported || [];
        if (!S.picked) S.picked = new Set(S.cats.filter((c) => S.items.some((p) => p.cat === c.id && p.on)).map((c) => c.id).slice(0, 4));
        for (const p of S.items) S.on.set(p.id, !!p.on && S.picked.has(p.cat));
      } catch (e) { S.error = A.errText(e); }
      S.loading = false;
      draw(); onChange && onChange();
    }

    let browseSeq = 0;
    async function loadBrowse(resetOffset = false) {
      if (resetOffset) S.browse.offset = 0;
      const b = S.browse;
      const my = ++browseSeq;
      b.loading = true; b.error = ''; b.initDone = true;
      draw();
      try {
        let r;
        if (test && Array.isArray(test.browseHits)) {
          r = { total: test.browseHits.length, offset: b.offset, hits: test.browseHits.slice(b.offset, b.offset + b.limit), partial: '' };
        } else {
          r = await api(isMod ? 'servers:modPluginBrowse' : 'servers:pluginBrowse', {
            mc, type, query: (b.query || '').trim(),
            category: b.category || '', sort: b.sort || 'downloads',
            offset: b.offset || 0, limit: b.limit || 18,
            ...(isMod ? { serverOnly: b.serverOnly !== false } : {}),
          });
        }
        if (my !== browseSeq || S.key !== key) return;
        b.hits = r.hits || [];
        b.total = r.total || b.hits.length;
        b.offset = r.offset || 0;
        b.partial = r.partial || '';
      } catch (e) {
        if (my !== browseSeq) return;
        b.error = A.errText(e); b.hits = []; b.total = 0;
      }
      b.loading = false;
      if (my === browseSeq) draw();
    }

    async function translateSummary(item) {
      const text = String(item.summary || '').trim();
      if (!text) return;
      const tKey = `${item.source || 'rec'}:${item.key || item.id || item.name}`;
      const cur = S.trMap.get(tKey);
      if (cur && cur.text && !cur.error) {
        S.trMap.set(tKey, { ...cur, showRaw: !cur.showRaw });
        draw();
        return;
      }
      S.trMap.set(tKey, { loading: true });
      draw();
      try {
        const res = await api('servers:translate', text, 'zh-CN');
        S.trMap.set(tKey, { text: res.text || text, engine: res.engine || '', showRaw: false });
      } catch (e) {
        S.trMap.set(tKey, { error: A.errText(e) });
      }
      draw();
    }

    // 选中的（含要一起装的前置）；前置是自动加的，锁着
    function chosen() {
      const items = S.items || [];
      const on = items.filter((p) => S.on.get(p.id));
      const need = new Map();
      const missingDeps = [];
      for (const p of on) {
        for (const d of p.needs || []) {
          if (S.on.get(d)) continue;
          const dep = items.find((x) => x.id === d);
          if (dep) need.set(d, { ...dep, by: [...(need.get(d) ? need.get(d).by : []), p.zh || p.name] });
          else missingDeps.push({ plugin: p, depId: d });
        }
      }
      return { on, deps: [...need.values()], extra: S.extra.filter((x) => x.on), missingDeps };
    }
    function selectedAll() {
      const c = chosen();
      return [...c.on, ...c.deps, ...c.extra];
    }
    const labelOf = (p) => (p.zh ? `${p.zh}（${p.name}）` : p.name);
    function conflictInfo(p, sel) {
      const others = sel.filter((x) => x !== p && x.id !== p.id);
      for (const cId of p.conflicts || []) {
        const hit = others.find((x) => x.id === cId);
        if (hit) return { other: hit, reason: `和「${hit.zh || hit.name}」功能重复，只留一个` };
      }
      for (const other of others) {
        if ((other.conflicts || []).includes(p.id)) return { other, reason: `和「${other.zh || other.name}」功能重复，只留一个` };
      }
      const pKeys = new Set([norm(p.name), norm(p.id)].filter(Boolean));
      for (const grp of S.conflicts || DEFAULT_CONFLICTS) {
        const gSet = new Set((grp.names || []).map(norm));
        if (![...pKeys].some((k) => gSet.has(k))) continue;
        const hit = others.find((x) => gSet.has(norm(x.name)) || gSet.has(norm(x.id)));
        if (hit) return { other: hit, reason: `${grp.reason}（已选「${hit.zh || hit.name}」）` };
      }
      const pProj = p.projectId || (p.res && p.res.projectId);
      if (pProj) {
        for (const other of others) {
          const deps = (other.res && other.res.deps) || [];
          if (deps.some((d) => d.type === 'incompatible' && d.projectId === pProj)) {
            return { other, reason: `Modrinth 标注与「${other.zh || other.name}」不兼容` };
          }
        }
      }
      return null;
    }
    function compatSummary() {
      const c = chosen();
      const sel = [...c.on, ...c.deps, ...c.extra];
      const lines = [];
      const seenPairs = new Set();
      for (const p of sel) {
        const clash = conflictInfo(p, sel);
        if (!clash) continue;
        const pair = [p.id || p.name, clash.other.id || clash.other.name].sort().join('|');
        if (seenPairs.has(pair)) continue;
        seenPairs.add(pair);
        lines.push(`插件冲突：${labelOf(p)} 与 ${labelOf(clash.other)}：${clash.reason}`);
      }
      for (const m of c.missingDeps) {
        const u = (S.unsupported || []).find((x) => x.id === m.depId);
        lines.push(`${labelOf(m.plugin)} 需要前置插件「${u ? (u.zh || u.name) : m.depId}」，但当前服务端版本没找到可直接下载的版本`);
      }
      return lines;
    }

    function pickInSlot(slotList, targetId) {
      for (const p of slotList) S.on.set(p.id, p.id === targetId);
      draw(); onChange && onChange();
    }

    function row(p, { dep, extra } = {}) {
      const r = p.res || {};
      const zh = p.zh ? h('b', p.zh) : null;
      const on = dep ? true : extra ? p.on : !!S.on.get(p.id);
      const sel = on ? selectedAll() : [];
      const clash = !dep && on ? conflictInfo(p, sel) : null;
      const missDep = on && (p.needs || []).find((d) => !(S.items || []).some((x) => x.id === d));
      const alreadySrv = installedSet.has(norm(p.name));
      return h('div', { class: `plan-row ${on ? '' : 'off'} ${clash || missDep ? 'marked warn' : ''}` },
        dep ? h('span.pr-lock', { 'data-tip': '别的插件要它才能用，会一起装' }, icon('shield', 14))
          : h('label.pr-check', h('input', {
            type: 'checkbox', checked: on, 'aria-label': p.zh || p.name,
            onchange: (e) => {
              if (extra) {
                p.on = e.target.checked;
              } else {
                S.on.set(p.id, e.target.checked);
                if (e.target.checked && p.slot && S.items) {
                  for (const o of S.items) if (o.id !== p.id && o.slot === p.slot) S.on.set(o.id, false);
                }
              }
              draw(); onChange && onChange();
            },
          })),
        renderIcon(p.icon),
        h('div.pr-body', { 'data-tip': detailTip(p, { clash }) },
          h('div.pr-title', zh, h('span', { class: zh ? 'faint' : '', 'data-no-tr': '' }, p.name),
            r.source ? h('span.badge', SRC[r.source] || r.source) : null,
            (isMod || p.side) ? (p.side === 'both' ? h('span.badge.warn', { 'data-tip': '客户端也要装这份 Mod 才能进服或看到菜单' }, '需双端同步') : h('span.badge.ok', { 'data-tip': '只放进服务端 mods 文件夹即可，客户端不用装' }, '仅服务端免装')) : null,
            !dep && !extra && p.on ? A.recBadge(p.why || '常用、还在更新') : null,
            dep ? h('span.badge', '前置') : null,
            alreadySrv ? h('span.badge.ok', '服务端已装') : null,
            r.manual ? h('span.badge.warn', r.premium ? '付费，要自己下载' : '要自己下载') : null,
            missDep ? h('span.badge.warn', { 'data-tip': `需要的前置 ${missDep} 在当前版本没找到可直接下载的版本` }, '缺少前置') : null,
            clash ? h('span.badge.warn', { 'data-tip': clash.reason }, '功能重复') : null),
          h('div.pr-desc', dep ? `被 ${p.by.join('、')} 需要 · ${p.desc}` : (p.desc || h('span', { 'data-no-tr': '' }, p.summary || '')))),
        h('div.pr-status', r.version ? h('span.ver-num', { 'data-no-tr': '' }, r.version) : null),
        wikiOf(p) ? h('button.btn.sm.ghost', { type: 'button', 'data-net': '', onclick: () => api('shell:external', wikiOf(p)) }, icon('globe', 14), '百科') : null,
        r.page ? h('button.btn.sm.icon.ghost', { type: 'button', 'data-net': '', 'data-tip': '打开插件的网页', 'aria-label': '打开插件的网页', onclick: () => api('shell:external', r.page) }, icon('external', 14)) : null);
    }

    function catGroup(cat) {
      const list = S.items.filter((p) => p.cat === cat.id && !p.lib);
      if (!list.length) return null;
      const n = list.filter((p) => S.on.get(p.id)).length;
      const slotOrder = [];
      const bySlot = new Map();
      const plain = [];
      for (const p of list) {
        if (p.slot) {
          if (!bySlot.has(p.slot)) { bySlot.set(p.slot, []); slotOrder.push(p.slot); }
          bySlot.get(p.slot).push(p);
        } else plain.push(p);
      }
      const children = [];
      for (const sk of slotOrder) {
        const slist = bySlot.get(sk);
        if (slist.length < 2) {
          plain.push(...slist);
          continue;
        }
        const meta = (S.slots && S.slots[sk]) || DEFAULT_SLOTS[sk] || { name: '同功能方案' };
        const active = slist.find((p) => S.on.get(p.id)) || null;
        const rememberedId = S.slotLast && S.slotLast.get(sk);
        const cur = active || slist.find((p) => p.id === rememberedId) || slist[0];
        if (S.slotLast && !S.slotLast.has(sk)) S.slotLast.set(sk, cur.id);
        const on = !!active;
        const r = cur.res || {};
        const sel = on ? selectedAll() : [];
        const clash = on ? conflictInfo(cur, sel) : null;
        const missDep = on && (cur.needs || []).find((d) => !(S.items || []).some((x) => x.id === d));
        const alreadySrv = installedSet.has(norm(cur.name));
        children.push(h('div', { class: `plan-row srv-plug-slot-row ${on ? '' : 'off'} ${clash || missDep ? 'marked warn' : ''}` },
          h('label.pr-check', h('input', {
            type: 'checkbox', checked: on, 'aria-label': meta.name,
            onchange: (e) => {
              if (e.target.checked) {
                S.slotLast && S.slotLast.set(sk, cur.id);
                pickInSlot(slist, cur.id);
              } else {
                for (const p of slist) S.on.set(p.id, false);
                draw(); onChange && onChange();
              }
            },
          })),
          renderIcon(cur.icon),
          h('div.pr-body', { 'data-tip': detailTip(cur, { slotName: meta.name, clash }) },
            h('div.pr-title', h('b', meta.name),
              cur.name ? h('span.faint', { 'data-no-tr': '' }, cur.name) : null,
              r.source ? h('span.badge', SRC[r.source] || r.source) : null,
              (isMod || cur.side) ? (cur.side === 'both' ? h('span.badge.warn', { 'data-tip': '客户端也要装这份 Mod 才能进服或看到菜单' }, '需双端同步') : h('span.badge.ok', { 'data-tip': '只放进服务端 mods 文件夹即可，客户端不用装' }, '仅服务端免装')) : null,
              cur.on ? A.recBadge(cur.why || '常用、还在更新') : null,
              alreadySrv ? h('span.badge.ok', '服务端已装') : null,
              r.manual ? h('span.badge.warn', r.premium ? '付费，要自己下载' : '要自己下载') : null,
              missDep ? h('span.badge.warn', { 'data-tip': `需要的前置 ${missDep} 在当前版本没找到可直接下载的版本` }, '缺少前置') : null,
              clash ? h('span.badge.warn', { 'data-tip': clash.reason }, '功能重复') : null),
            h('div.pr-desc', cur.desc || h('span', { 'data-no-tr': '' }, cur.summary || ''))),
          h('div.srv-plug-slot-ctl',
            A.select({
              options: slist.map((p) => ({
                value: p.id,
                label: optLabel(p),
                sub: [SRC[p.res && p.res.source], p.res && p.res.version, p.side === 'both' ? '需双端同步' : ''].filter(Boolean).join(' · '),
                img: p.icon || undefined,
                tip: detailTip(p, { slotName: meta.name }),
              })),
              value: cur.id,
              small: true,
              width: 220,
              menuWidth: 360,
              onChange: (val) => { S.slotLast && S.slotLast.set(sk, val); pickInSlot(slist, val); },
            }),
            wikiOf(cur) ? h('button.btn.sm.ghost', { type: 'button', 'data-net': '', onclick: () => api('shell:external', wikiOf(cur)) }, icon('globe', 14), '百科') : null,
            r.page ? h('button.btn.sm.icon.ghost', { type: 'button', 'data-net': '', 'data-tip': '打开插件的网页', 'aria-label': '打开插件的网页', onclick: () => api('shell:external', r.page) }, icon('external', 14)) : null)));
      }
      for (const p of plain) children.push(row(p));
      return h('div.plan-group',
        h('div.pg-head', h('b', cat.name), h('span.faint', `${n}/${list.length}`), h('div.spacer'),
          h('button.btn.sm.ghost', {
            type: 'button',
            onclick: () => {
              const all = n < list.length;
              if (!all) list.forEach((p) => S.on.set(p.id, false));
              else {
                const usedSlots = new Set();
                for (const p of list) {
                  if (p.slot) {
                    if (usedSlots.has(p.slot)) { S.on.set(p.id, false); continue; }
                    if (p.on || !list.some((x) => x.slot === p.slot && x.on)) { S.on.set(p.id, true); usedSlots.add(p.slot); }
                    else S.on.set(p.id, false);
                  } else S.on.set(p.id, true);
                }
              }
              draw(); onChange && onChange();
            },
          }, n < list.length ? '推荐全选' : '全不选')),
        ...children);
    }

    function isExtraPicked(x) {
      const id = `${x.source}:${x.key}`;
      const matchExtra = S.extra.find((e) => e.id === id && e.on);
      if (matchExtra) return true;
      const k = norm(x.name);
      return (S.items || []).some((p) => S.on.get(p.id) && norm(p.name) === k);
    }

    function toggleExtra(x) {
      const id = `${x.source}:${x.key}`;
      const idx = S.extra.findIndex((e) => e.id === id);
      if (idx >= 0) {
        S.extra[idx].on = !S.extra[idx].on;
        if (!S.extra[idx].on) S.extra.splice(idx, 1);
      } else {
        S.extra.push({
          ...x, id, on: true,
          res: { source: x.source, manual: x.manual, page: x.page },
        });
      }
      draw(); onChange && onChange();
    }

    function browseSection() {
      const b = S.browse;
      if (!b.initDone && !b.loading) setTimeout(() => loadBrowse(false), 0); // pitfall-ok：切到浏览页签时异步触发首屏加载
      const qInp = h('input.input.srv-plug-browse-q', {
        type: 'search', value: b.query || '',
        placeholder: '输入插件英文/拼音或关键词搜索（如 LuckPerms、经济、领地）…',
        'aria-label': '搜索插件', 'data-fk': 'plug-browse-q',
        oninput: A.debounce(() => { b.query = qInp.value; loadBrowse(true); }, 500),
        onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); b.query = qInp.value; loadBrowse(true); } },
      });
      const catSel = h('select.select.srv-plug-browse-sel', {
        'aria-label': isMod ? 'Mod 分类' : '插件分类',
        onchange: (e) => { b.category = e.target.value; loadBrowse(true); },
      }, ...(isMod ? BROWSE_MOD_CATS : BROWSE_CATS).map(([val, lbl]) => h('option', { value: val, selected: b.category === val }, lbl)));
      const sortSel = h('select.select.srv-plug-browse-sel', {
        'aria-label': '排序方式',
        onchange: (e) => { b.sort = e.target.value; loadBrowse(true); },
      }, ...BROWSE_SORTS.map(([val, lbl]) => h('option', { value: val, selected: b.sort === val }, lbl)));
      const serverOnlyChk = isMod ? h('label.srv-bk-wchip',
        h('input', { type: 'checkbox', checked: b.serverOnly !== false, onchange: (e) => { b.serverOnly = e.target.checked; loadBrowse(true); } }),
        '只看客户端免装') : null;

      const pages = Math.max(1, Math.ceil((b.total || 0) / (b.limit || 18)));
      const curPage = Math.floor((b.offset || 0) / (b.limit || 18)) + 1;
      const canMcmod = !!(A.mcmodUi && A.mcmodUi.fillZh && A.mcmodUi.keyOf && A.mcmodUi.projOf);
      const mrProjects = [];
      const browseGroup = !b.loading && b.hits.length
        ? h('div.plan-group',
          h('div.pg-head',
            h('b', (b.query || '').trim() ? `搜索「${b.query.trim()}」` : `热门插件（${typeName} ${mc}）`),
            h('span.faint', `共 ${b.total} 个，第 ${curPage}/${pages} 页`)),
          ...b.hits.map((x) => {
            const picked = isExtraPicked(x);
            const alreadySrv = installedSet.has(norm(x.name));
            const tKey = `${x.source}:${x.key || x.name}`;
            const tr = S.trMap.get(tKey);
            const descText = tr && tr.text && !tr.showRaw ? tr.text : (x.summary || '');
            let zhNode = null;
            if (canMcmod && x.source === 'modrinth') {
              const proj = A.mcmodUi.projOf({ source: 'modrinth', slug: x.slug || x.key, id: x.projectId || x.key, title: x.name }, 'modrinth');
              mrProjects.push(proj);
              const presetZh = x.zh || (A.modNames && A.modNames.zhOf ? A.modNames.zhOf({ name: x.name, slug: x.slug }) : '');
              zhNode = h('span.mn-zh', { 'data-key': A.mcmodUi.keyOf(proj) }, presetZh ? `${presetZh} ` : '');
            } else if (x.zh) {
              zhNode = h('b', x.zh);
            }
            return h('div', { class: `plan-row srv-browse-row ${picked ? '' : 'off'}` },
              renderIcon(x.icon),
              h('div.pr-body', { 'data-tip': detailTip({ ...x, desc: descText }) },
                h('div.pr-title',
                  zhNode,
                  h('span', { class: x.zh ? 'faint' : '', 'data-no-tr': '' }, x.name),
                  h('span.badge', SRC[x.source] || x.source),
                  (isMod || x.side) ? (x.side === 'both' ? h('span.badge.warn', '需双端同步') : h('span.badge.ok', '仅服务端免装')) : null,
                  alreadySrv ? h('span.badge.ok', '服务端已装') : null,
                  x.manual ? h('span.badge.warn', x.premium ? '付费' : '要自己下载') : null),
                h('div.pr-desc',
                  h('span', { 'data-no-tr': tr && tr.text && !tr.showRaw ? undefined : '' }, descText),
                  tr && tr.error ? h('span.badge.warn', { style: { marginLeft: '6px' } }, tr.error) : null,
                  x.summary ? h('button.btn.sm.ghost.srv-tr-btn', {
                    type: 'button', disabled: !!(tr && tr.loading),
                    onclick: () => translateSummary(x),
                  }, tr && tr.loading ? '翻译中…' : (tr && tr.text && !tr.showRaw ? '看原文' : '翻译')) : null)),
              h('div.pr-status', x.downloads ? h('span.faint.p2p-small', `${A.fmtNum(x.downloads)} 次`) : null),
              wikiOf(x) ? h('button.btn.sm.ghost', { type: 'button', 'data-net': '', onclick: () => api('shell:external', wikiOf(x)) }, icon('globe', 14), '百科') : null,
              x.page ? h('button.btn.sm.icon.ghost', { type: 'button', 'data-net': '', 'data-tip': '打开插件网页', 'aria-label': '打开插件网页', onclick: () => api('shell:external', x.page) }, icon('external', 14)) : null,
              h('button', {
                type: 'button',
                class: `btn sm ${picked ? 'ok' : 'primary'}`,
                onclick: () => toggleExtra(x),
              }, icon(picked ? 'check' : 'plus', 14), picked ? '已加入' : '加入清单'));
          }))
        : null;
      if (browseGroup && canMcmod && mrProjects.length) A.mcmodUi.fillZh(browseGroup, mrProjects);

      return h('div.srv-plug-browse',
        h('div.srv-plug-browse-bar', qInp, catSel, sortSel, serverOnlyChk,
          h('button.btn.sm.ghost', { type: 'button', disabled: b.loading, onclick: () => loadBrowse(false) }, icon('refresh', 14), '刷新')),
        b.partial ? h('div.faint.p2p-small', { style: { marginBottom: '6px' } }, `部分站暂时没连上：${b.partial}`) : null,
        b.error ? A.alert({ level: 'warn', compact: true, text: b.error, actions: [h('button.btn.sm', { onclick: () => loadBrowse(false) }, '重试')] }) : null,
        b.loading ? h('div.row.srv-plug-wait', h('span.spinner'), h('span.muted', `正在加载适合 ${typeName} ${mc} 的${isMod ? '工具 Mod' : '插件'}…`)) : null,
        !b.loading && !b.error && !b.hits.length ? h('div.faint.p2p-small', { style: { padding: '16px 4px' } }, '没有找到匹配这个服务端和版本的插件，换个关键词或分类试试。') : null,
        browseGroup,
        pages > 1 ? h('div.row.srv-browse-pager',
          h('button.btn.sm.ghost', { type: 'button', disabled: b.loading || curPage <= 1, onclick: () => { b.offset = Math.max(0, b.offset - b.limit); loadBrowse(false); } }, '上一页'),
          h('span.faint.p2p-small', `第 ${curPage} / ${pages} 页`),
          h('button.btn.sm.ghost', { type: 'button', disabled: b.loading || curPage >= pages, onclick: () => { b.offset = b.offset + b.limit; loadBrowse(false); } }, '下一页')) : null);
    }

    function body() {
      const c = chosen();
      const warnings = compatSummary();
      const total = c.on.length + c.deps.length + c.extra.length;
      const sponge = /^sponge/i.test(String(type || ''));
      const seg = A.seg([
        { value: 'rec', label: '按功能推荐（可切换同类）' },
        { value: 'browse', label: '浏览热门 & 搜索' },
      ], S.mode, (v) => { S.mode = v; draw(); });

      if (S.mode === 'rec' && (S.loading || (!S.items && !S.error))) {
        return h('div',
          h('div.srv-plug-topbar', seg, h('div.spacer'), h('span.badge.ok', `已选 ${total} 个`)),
          h('div.row.srv-plug-wait', h('span.spinner'), h('span.muted', `正在查这些插件有没有 ${typeName} ${mc} 能用的版本…`)));
      }
      if (S.mode === 'rec' && S.error) {
        return h('div',
          h('div.srv-plug-topbar', seg, h('div.spacer'), h('span.badge.ok', `已选 ${total} 个`)),
          A.alert({ level: 'warn', title: '推荐插件清单没拿到', text: `${S.error}。可以点右上角切换到「浏览热门 & 搜索」，或建好后在插件页下载。`, actions: [h('button.btn.sm', { onclick: () => { S.key = ''; load(); } }, '重试')] }));
      }

      const groups = (S.cats || []).filter((cat) => S.picked && S.picked.has(cat.id)).map(catGroup);
      const manual = [...c.on, ...c.deps, ...c.extra].filter((p) => p.res && p.res.manual);

      return h('div',
        sponge ? A.alert({ level: 'info', compact: true, className: 'srv-wz-gap', title: 'Sponge 生态说明', text: `${typeName} 使用 Sponge API，与 Bukkit / Spigot / Paper 插件不兼容；此处只从 Modrinth 检索适配 Sponge 的插件。` }) : null,
        isMod ? A.alert({ level: 'info', compact: true, className: 'srv-wz-gap', title: '纯 Mod 端「Mod 版插件」推荐', text: `${typeName} 不跑 Bukkit 插件，但可用同功能的工具 Mod（如 LuckPerms、FTB Essentials、Flan、Ledger、spark）。请留意「仅服务端免装」与「需双端同步」徽章。` }) : null,
        h('div.srv-plug-topbar', seg, h('div.spacer'), h('span.badge.ok', `已选 ${total} 个`)),
        warnings.length ? A.alert({ level: 'warn', compact: true, className: 'srv-wz-gap srv-plug-warn', title: `插件兼容提醒（${warnings.length} 项）`, text: warnings.join('；') }) : null,
        S.mode === 'rec'
          ? h('div',
            h('div.srv-wz-lead', h('div.srv-wz-title', '想要哪些功能？'), h('div.srv-wz-sub', sponge
              ? `可多选，从 Modrinth（sponge 分类）挑选适配 ${typeName} ${mc} 的插件`
              : isMod
                ? `可多选，按功能推荐适配 ${typeName} ${mc} 的服务端工具 Mod，可切换同类方案`
                : `可多选，按功能推荐常用插件，每个分类里都能切换同类插件（如 GroupManager / LuckPerms）`)),
            h('div.choices.srv-plug-cats', (S.cats || []).filter((cat) => (S.items || []).some((p) => p.cat === cat.id && !p.lib)).map((cat) => A.choice({
              iconName: cat.ico, title: cat.name, desc: cat.desc, on: S.picked.has(cat.id),
              onClick: () => {
                if (S.picked.has(cat.id)) {
                  S.picked.delete(cat.id);
                  (S.items || []).filter((p) => p.cat === cat.id).forEach((p) => S.on.set(p.id, false));
                } else {
                  S.picked.add(cat.id);
                  const pickedSlots = new Set();
                  for (const p of (S.items || []).filter((x) => x.cat === cat.id && x.on)) {
                    if (p.slot) { if (pickedSlots.has(p.slot)) continue; pickedSlots.add(p.slot); }
                    S.on.set(p.id, true);
                  }
                }
                draw(); onChange && onChange();
              },
            }))),
            h('div.srv-plug-head', h('b', '推荐清单（可切换同类）'), h('span.badge.ok', `已选 ${total} 个`), h('div.spacer'),
              h('button.btn.sm.ghost', { type: 'button', onclick: () => { S.mode = 'browse'; draw(); } }, icon('search', 14), '去浏览更多插件')),
            ...groups,
            c.deps.length ? h('div.plan-group', h('div.pg-head', h('b', '自动加上的前置插件'), h('span.faint', String(c.deps.length))), c.deps.map((p) => row(p, { dep: true }))) : null,
            A.noSponsor('推荐的插件'),
            S.unsupported && S.unsupported.length ? h('div.faint.p2p-small', `已自动隐藏 ${S.unsupported.length} 个暂不支持 ${typeName} ${mc} 的常用插件`) : null)
          : browseSection(),
        S.extra.length ? h('div.plan-group', h('div.pg-head', h('b', '从浏览/搜索加入的插件'), h('span.faint', String(S.extra.length))), S.extra.map((p) => row(p, { extra: true }))) : null,
        manual.length ? A.alert({ level: 'info', compact: true, className: 'srv-wz-gap', text: `有 ${manual.length} 个插件不能直接下（放在别的网站上，或者是付费的）：建好后点它的网页按钮自己下载，放进服务端的插件文件夹。` }) : null,
        h('div.faint.p2p-small', '中文名和说明：常用插件用启动器自带的中文资料（断网也有）；MC 百科只收了一部分插件，有的才显示「百科」'));
    }

    load();
    draw();
    return { el, refresh: draw, chosen };
  }

  /** 传给 servers:create / servers:pluginInstall / servers:modPluginInstall */
  function picks(S) {
    if (!S) return [];
    const byId = new Map();
    if (S.items) {
      const on = S.items.filter((p) => S.on.get(p.id));
      for (const p of on) {
        byId.set(p.id, { id: p.id, ...(p.side ? { side: p.side } : {}) });
        for (const d of p.needs || []) if (!byId.has(d)) byId.set(d, { id: d });
      }
    }
    const extra = (S.extra || []).filter((x) => x.on).map((x) => ({
      source: x.source, key: x.key, name: x.name, icon: x.icon || '', slug: x.slug || '', ...(x.side ? { side: x.side } : {}),
    }));
    return [...byId.values(), ...extra];
  }

  /** 已有服务端「下载插件 / 工具 Mod」弹窗 */
  function openModal({ serverId, serverName, mc, type, typeName, offline, installedNames, onInstalled, modeKind = 'plugin', fromProfile = '' } = {}) {
    if (!serverId) return;
    const isMod = modeKind === 'modplugin';
    const S = { mode: isMod ? 'rec' : 'browse', on: new Map(), extra: [] };
    let syncClient = true;
    let modalRef = null;
    const syncBar = h('div.srv-wz-gap');
    const updateSyncBar = () => {
      if (!isMod || !fromProfile) { A.mount(syncBar); return; }
      const hasBoth = picks(S).some((x) => x.side === 'both');
      A.mount(syncBar, hasBoth ? h('label.srv-check-row',
        h('input', { type: 'checkbox', checked: syncClient, onchange: (e) => { syncClient = e.target.checked; } }),
        h('div.srv-bk-cbody',
          h('div.srv-check-name', `同步复制到客户端配置「${A.nm(fromProfile)}」`),
          h('div.faint.p2p-small', '所选项里包含标有「需双端同步」的 Mod，不复制到客户端进服会报错'))) : null);
    };
    const w = step({
      mc, type, offline, state: S, typeName, installedNames, modeKind,
      onChange: () => {
        updateSyncBar();
        if (modalRef) modalRef.setActions(buildActions());
      },
    });
    updateSyncBar();
    function buildActions() {
      const n = picks(S).length;
      return [
        {
          label: isMod ? '去下载中心找更多 Mod' : '去下载中心完整浏览', kind: 'ghost', left: true, icon: 'globe',
          onClick: () => { A.go('download', isMod ? { tab: 'mod' } : { tab: 'plugin', serverId }); return true; },
        },
        { label: '取消', kind: '' },
        {
          label: n ? `安装选中的 ${n} 个${isMod ? '工具 Mod' : '插件'}` : (isMod ? '请先选工具 Mod' : '请先选插件'), kind: 'primary', icon: 'download',
          ref: (b) => { b.disabled = n === 0; },
          onClick: async () => {
            const list = picks(S);
            if (!list.length) return false;
            try {
              const res = isMod
                ? await api('servers:modPluginInstall', serverId, list, { syncClient: !!(fromProfile && syncClient) })
                : await api('servers:pluginInstall', serverId, list);
              const okCount = res && Array.isArray(res.ok) ? res.ok.length : list.length;
              const failCount = res && Array.isArray(res.fail) ? res.fail.length : 0;
              const manualCount = res && Array.isArray(res.manual) ? res.manual.length : 0;
              A.toast({
                level: failCount ? 'warn' : 'ok',
                text: `已安装 ${okCount} 个${isMod ? '工具 Mod' : '插件'}` + (manualCount ? `，${manualCount} 个需前往官网自取` : '') + (failCount ? `，${failCount} 个未下载成功` : ''),
              });
              onInstalled && onInstalled();
              return true;
            } catch (e) { A.errorToast(isMod ? '安装工具 Mod 失败' : '安装插件失败', e); return false; }
          },
        },
      ];
    }
    modalRef = A.modal({
      title: `${isMod ? '工具 Mod（Mod 版插件）' : '下载插件'} · ${serverName || typeName}（${mc}）`,
      icon: 'puzzle',
      width: 'clamp(740px, calc(100vw - 88px), 1180px)',
      className: 'srv-plug-dialog',
      body: h('div.srv-plug-modal', w.el, syncBar),
      actions: buildActions(),
    });
  }

  /** 向导中「按游戏配置生成」选纯 Mod 端时弹出挑选服务端工具 Mod */
  function openPickerModal({ mc, type, typeName, offline, state: S, onConfirm } = {}) {
    if (!S) S = { mode: 'rec', on: new Map(), extra: [] };
    if (!S.mode) S.mode = 'rec';
    if (!S.on) S.on = new Map();
    if (!S.extra) S.extra = [];
    let modalRef = null;
    const w = step({
      mc, type, offline, state: S, typeName, modeKind: 'modplugin',
      onChange: () => { if (modalRef) modalRef.setActions(buildActions()); },
    });
    function buildActions() {
      const n = picks(S).length;
      return [
        { label: '取消', kind: '' },
        {
          label: n ? `确认选用（${n} 个）` : '暂不添加（0 个）', kind: 'primary', icon: 'check',
          onClick: () => { onConfirm && onConfirm(S); return true; },
        },
      ];
    }
    modalRef = A.modal({
      title: `挑选服务端工具 Mod · ${typeName}（${mc}）`,
      icon: 'puzzle',
      width: 'clamp(740px, calc(100vw - 88px), 1180px)',
      className: 'srv-plug-dialog',
      body: h('div.srv-plug-modal', w.el),
      actions: buildActions(),
    });
  }

  A.serverPlugins = { step, picks, openModal, openPickerModal };
})();
