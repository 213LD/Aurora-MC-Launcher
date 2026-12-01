'use strict';
/* 下载页的在线资源：Mod / 插件 / 资源包 / 光影 / 整合包；来源可以切换 Modrinth / CurseForge */
(function () {
  const { h, icon, api, state, t } = A;

  const rs = {
    type: 'mod', source: '', query: '', sort: 'relevance', target: null, offset: 0,
    hits: [], total: 0, seq: 0, packMc: '', packLoader: '',
    srvId: '', servers: [], srvTypes: {}, srvLoaded: false, srvContainer: null,
  };
  const cardTr = new Map(); // 下载中心卡片按「来源:项目ID」缓存简介与标题译文
  const cardPainters = new Map(); // 仅保存当前页卡片重绘函数，批量翻译后局部更新
  function setCardTr(key, val) {
    if (cardTr.size >= 500 && !cardTr.has(key)) {
      const first = cardTr.keys().next().value;
      if (first !== undefined) cardTr.delete(first);
    }
    cardTr.set(key, val);
  }
  const hasLatin = (s) => /[a-zA-Z]{2}/.test(String(s || ''));
  function splitTextChunks(raw, maxLen = 3600) {
    const lines = String(raw || '').split('\n');
    const chunks = [];
    let cur = '';
    for (const line of lines) {
      if (line.length > maxLen) {
        if (cur) { chunks.push(cur); cur = ''; }
        for (let i = 0; i < line.length; i += maxLen) chunks.push(line.slice(i, i + maxLen));
        continue;
      }
      const next = cur ? `${cur}\n${line}` : line;
      if (next.length > maxLen) {
        chunks.push(cur);
        cur = line;
      } else cur = next;
    }
    if (cur) chunks.push(cur);
    return chunks.length ? chunks : [''];
  }
  const TYPE_LABEL = { mod: 'Mod', plugin: '插件', resourcepack: '资源包', shader: '光影包', modpack: '整合包' };
  const PACK_LOADERS = ['fabric', 'quilt', 'forge', 'neoforge'];
  const LOADER_BADGES = new Set([
    'fabric', 'forge', 'neoforge', 'quilt', 'babric', 'legacy-fabric',
    'paper', 'purpur', 'spigot', 'bukkit', 'sponge', 'folia', 'waterfall', 'velocity', 'bungeecord',
  ]);
  const src = () => A.sources.get(rs.source);
  const isCf = () => rs.source === 'curseforge';

  function resTarget() {
    const found = state.installed.find((v) => v.id === rs.target);
    if (found) return found;
    const cur = A.currentVersion();
    if (rs.type === 'mod') return (cur && cur.loader ? cur : A.modTargets.moddedFirst()[0]) || cur || null;
    return cur || null;
  }

  async function ensurePluginServers(force = false) {
    if (rs.srvLoaded && !force) return;
    try {
      const [list, types] = await Promise.all([api('servers:list'), api('servers:types')]);
      const tmap = types || {};
      const all = Array.isArray(list) ? list : (list && list.servers) || [];
      rs.srvTypes = tmap;
      rs.servers = all.filter((s) => tmap[s.type] && tmap[s.type].plugins);
      rs.srvLoaded = true;
      if (rs.srvId && !rs.servers.some((s) => s.id === rs.srvId)) rs.srvId = '';
      if (!rs.srvId && rs.servers.length) rs.srvId = rs.servers[0].id;
    } catch (e) { // pitfall-ok：拿不到插件服务端列表时按无服务端仅浏览处理
      rs.servers = [];
      rs.srvLoaded = true;
      void e;
    }
  }

  function render(container, type, params) {
    const source = A.sources.current();
    if (rs.type !== type || rs.source !== source) { rs.type = type; rs.source = source; rs.hits = []; rs.offset = 0; }
    const isPack = type === 'modpack';
    const isPlugin = type === 'plugin';
    if (isPlugin) {
      rs.srvContainer = container;
      if (params && params.serverId) { rs.srvId = params.serverId; rs.srvLoaded = false; rs.hits = []; }
    }
    const tgt = isPack || isPlugin ? null : resTarget();
    if (!isPack && !isPlugin) rs.target = tgt ? tgt.id : null;
    const grid = h('div.res-grid');
    const more = h('div.row', { style: { justifyContent: 'center', marginTop: '16px' } });
    const warn = h('div');
    const zhEl = h('div.mn-match');
    const input = h('input.input', {
      placeholder: t('res.search', { source: src().name, type: TYPE_LABEL[type] }), value: rs.draft != null ? rs.draft : rs.query,
      onkeydown: (e) => { if (e.key === 'Enter') { rs.query = input.value.trim(); rs.picked = null; search(true); } },
      oninput: () => {
        rs.draft = input.value;
        if (!input.value.trim() && rs.query) { rs.query = ''; rs.picked = null; search(true); }
      },
    });
    const sortSel = A.select({
      options: [
        { value: 'relevance', label: '相关度' }, { value: 'downloads', label: '下载量' }, { value: 'follows', label: isCf() ? t('res.sortRating') : '关注数' },
        { value: 'newest', label: '最新发布' }, { value: 'updated', label: '最近更新' },
      ],
      value: rs.sort, width: 130, onChange: (v) => { rs.sort = v; search(true); },
    });
    // Mod 标签多一个来源「MC 百科国创」（内部版、简体中文界面才有，mcmodcn.js）；选它时整块交给 mcmodcn 画
    const cnOk = type === 'mod' && A.mcmodCn && A.mcmodCn.available();
    if (!cnOk) rs.cn = false;
    const sourceSeg = A.seg([...A.sources.list.map((s) => ({ value: s.id, label: s.name })), ...(cnOk ? [{ value: 'mcmodcn', label: 'MC 百科国创' }] : [])],
      rs.cn ? 'mcmodcn' : rs.source, (v) => { rs.cn = v === 'mcmodcn'; if (!rs.cn) A.sources.set(v); render(container, type); });
    if (rs.cn) {
      rs.els = null;
      rs.seq++; // 还在进行的 Modrinth / CurseForge 搜索作废
      A.mcmodCn.render(container, { head: h('div.toolbar.res-search', sourceSeg), target: tgt, openProject: (source2, slug) => openBySlug(container, type, source2, slug) });
      return;
    }
    const filterHost = h('div.row', { style: { gap: '8px', alignItems: 'center', flexWrap: 'wrap' } });
    function mountFilters() {
      if (isPack) {
        const releases = state.manifest ? state.manifest.versions.filter((v) => v.type === 'release').slice(0, 60) : [];
        A.mount(filterHost, [
          A.select({ options: [{ value: '', label: '全部版本' }, ...releases.map((v) => ({ value: v.id, label: v.id }))], value: rs.packMc, width: 140, searchable: true, onChange: (v) => { rs.packMc = v; search(true); } }),
          A.select({ options: [{ value: '', label: '全部加载器' }, ...PACK_LOADERS.map((l) => ({ value: l, label: A.LOADERS[l].name }))], value: rs.packLoader, width: 140, onChange: (v) => { rs.packLoader = v; search(true); } }),
        ]);
      } else if (isPlugin) {
        const opts = [
          { value: '', label: '不限服务端（仅浏览）', sub: '浏览全部插件' },
          ...rs.servers.map((s) => ({
            value: s.id,
            label: s.id,
            sub: `${(rs.srvTypes[s.type] && rs.srvTypes[s.type].name) || s.type} · ${s.mc}`,
          })),
        ];
        A.mount(filterHost, [
          h('span.faint', { style: { fontSize: '12.5px' } }, '安装到服务端'),
          A.select({
            options: opts,
            value: rs.srvId || '', width: 250, searchable: true, placeholder: '选择插件服务端…',
            onChange: (v) => { rs.srvId = v || ''; search(true); },
          }),
        ]);
      } else {
        A.mount(filterHost, [
          h('span.faint', { style: { fontSize: '12.5px' } }, '安装到'),
          A.select({
            options: [{ value: '', label: '不限版本', sub: '浏览全部资源' }, ...A.modTargets.options()],
            value: rs.target || '', width: 240, searchable: true, placeholder: '安装到…',
            onChange: (v) => { rs.target = v || null; search(true); },
          }),
        ]);
      }
    }
    mountFilters();

    const trPageBtnHost = h('span.res-tr-page-host');
    A.mount(container,
      h('div.toolbar.res-search',
        sourceSeg,
        h('div.input-wrap', icon('search', 16), input),
        h('button.btn.primary', { onclick: () => { rs.query = input.value.trim(); rs.picked = null; search(true); } }, '搜索')),
      h('div.toolbar', filterHost, h('div.spacer'), trPageBtnHost, sortSel),
      type === 'shader' ? A.shaderUi.panel({ isCf: isCf(), onChange: () => { rs.hits = []; render(container, type); } }) : null,
      zhEl, warn, grid, more);
    rs.els = { grid, more, warn, zhEl, mountFilters, trPageBtnHost };

    rs.renderWarn = () => {
      const tv = state.installed.find((v) => v.id === rs.target);
      A.clear(warn);
      if (type === 'mod' && tv && !tv.loader) {
        warn.appendChild(A.alert({
          level: 'warn', text: `「${tv.id}」没有安装 Mod 加载器，下载的 Mod 不会生效`,
          actions: [h('button.btn.sm', { onclick: () => A.installDialog(tv.mcVersion, { asProfile: true, requireLoader: true }) }, '创建 Mod 配置')],
        }));
      }
      if (isPlugin && rs.srvLoaded && !rs.servers.length) {
        warn.appendChild(A.alert({
          level: 'info', compact: true, text: '还没有插件服务端（可在「服务端」新建 Paper / Purpur / Sponge 服务端后再一键安装插件；纯 Mod 端请在服务端详情右上角点「工具 Mod」或在「Mod」页签下载 Mod 版插件）',
          actions: [h('button.btn.sm', { onclick: () => A.go('servers') }, '去新建服务端')],
        }));
      } else if (isPlugin && rs.srvId) {
        const srv = rs.servers.find((s) => s.id === rs.srvId);
        if (srv && (srv.status === 'running' || srv.status === 'starting' || srv.status === 'stopping')) {
          warn.appendChild(A.alert({ level: 'info', compact: true, text: `服务端「${srv.id}」正在运行，安装插件前请先在服务端页面停服` }));
        }
      }
      if (type === 'shader') warn.appendChild(h('div.faint', { style: { fontSize: '12.5px', margin: '-4px 0 12px' } }, '光影需要 Iris（Fabric/Quilt/NeoForge）或 OptiFine 才能使用'));
      if (isPack) warn.appendChild(h('div.faint', { style: { fontSize: '12.5px', margin: '-4px 0 12px' } }, isCf() ? t('res.packNoteCf', { profile: t('term.profile') }) : `整合包会被安装为一个独立的${t('term.profile')}；也可以把它导入「${t('term.planner')}」作为基础自由增删`));
    };
    if (isPlugin) {
      ensurePluginServers(!rs.srvLoaded).then(() => {
        if (rs.type !== 'plugin' || !rs.els) return;
        mountFilters();
        rs.renderWarn();
        if (rs.hits.length) renderHits(); else search(true);
      });
      rs.renderWarn();
      return;
    }
    rs.renderWarn();
    if (rs.hits.length) renderHits(); else search(true);
  }

  async function search(reset) {
    if (!rs.els) return;
    const isPack = rs.type === 'modpack';
    const isPlugin = rs.type === 'plugin';
    const tv = isPack || isPlugin ? null : state.installed.find((v) => v.id === rs.target);
    const srv = isPlugin ? rs.servers.find((s) => s.id === rs.srvId) : null;
    if (reset) { rs.offset = 0; rs.hits = []; A.mount(rs.els.grid, [...Array(6)].map(() => h('div.skeleton', { style: { height: '96px', borderRadius: '18px' } }))); A.clear(rs.els.more); }
    if (rs.renderWarn) rs.renderWarn();
    const my = ++rs.seq;
    const S = src();
    // Mod 和插件的中文名 / 缩写：本地对照表 → MC 百科（内部版；公开版 resolveQuery 自动直通）
    let query = rs.query;
    if (rs.type === 'mod' || rs.type === 'plugin') {
      const ex = await A.mcmodUi.resolveQuery(rs.query);
      if (my !== rs.seq) return;
      query = rs.picked || ex.query;
      if (reset) A.mount(rs.els.zhEl, A.mcmodUi.matchBar(ex, query, (en) => { rs.picked = en; search(true); }, () => search(true)));
    } else A.clear(rs.els.zhEl);
    // 光影的性能 / 特性 / 风格筛选（1.5.9）
    const extra = rs.type === 'shader' ? await A.shaderUi.params(isCf()) : {};
    if (my !== rs.seq) return;
    if (extra.empty) {
      rs.hits = []; rs.total = 0;
      rs.els.grid.style.display = 'block';
      A.mount(rs.els.grid, A.emptyState({ iconName: 'search', title: '没有适合这台电脑的光影', text: extra.empty }));
      A.clear(rs.els.more);
      return;
    }
    try {
      const r = await S.search({
        ...extra, query, type: rs.type, sort: rs.sort, offset: rs.offset,
        gameVersion: isPack ? rs.packMc || undefined : isPlugin ? (srv ? srv.mc : undefined) : tv ? tv.mcVersion : undefined,
        loader: isPack ? rs.packLoader || undefined : isPlugin ? (srv ? srv.type : undefined) : (rs.type === 'mod' && tv && tv.loader ? tv.loader.type : undefined),
      });
      if (my !== rs.seq) return;
      rs.hits = reset ? r.hits : [...rs.hits, ...r.hits];
      rs.total = r.total;
      rs.offset = rs.hits.length;
      renderHits();
    } catch (e) {
      if (my !== rs.seq) return;
      rs.els.grid.style.display = 'block';
      A.mount(rs.els.grid, A.emptyState({
        iconName: 'xCircle', title: t('res.connectFailed', { source: S.name }), text: e.message,
        action: h('div.row', h('button.btn', { onclick: () => search(true) }, '重试'), A.sources.setupAction(e)),
      }));
    }
  }

  async function translateCardProject(p, trKey, { needTitle = false, silent = false } = {}) {
    const descText = String(p.description || '').trim();
    const titleText = needTitle && hasLatin(p.title) ? String(p.title || '').trim() : '';
    if (!descText && !titleText) return null;
    setCardTr(trKey, { loading: true });
    const paint = cardPainters.get(trKey);
    if (paint) paint();
    try {
      const [descRes, titleRes] = await Promise.all([
        descText ? api('servers:translate', descText.slice(0, 2000), 'zh-CN') : Promise.resolve(null),
        titleText ? api('servers:translate', titleText, 'zh-CN').catch(() => null) : Promise.resolve(null), // pitfall-ok：标题译失败不阻断简介译文
      ]);
      const val = {
        text: descRes ? (descRes.text || descText) : '',
        titleZh: titleRes && titleRes.text ? String(titleRes.text).trim() : '',
        showRaw: false,
      };
      setCardTr(trKey, val);
      const paintAfter = cardPainters.get(trKey);
      if (paintAfter) paintAfter();
      renderTrPageBtn();
      return val;
    } catch (err) {
      cardTr.delete(trKey);
      const paintAfter = cardPainters.get(trKey);
      if (paintAfter) paintAfter();
      renderTrPageBtn();
      if (!silent) {
        A.toast({
          level: 'crit',
          title: '翻译失败',
          text: `${(err && err.message) || err}`,
          actions: [{ label: '翻译设置', onClick: () => A.go('settings', { focus: 'translate' }) }],
        });
      }
      if (silent) throw err;
      return null;
    }
  }

  let pageTrBusy = false;
  function renderTrPageBtn() {
    if (!rs.els || !rs.els.trPageBtnHost) return;
    const translatable = (rs.hits || []).filter((p) => String(p.description || '').trim() || hasLatin(p.title));
    if (!translatable.length) { A.clear(rs.els.trPageBtnHost); return; }
    const allShownTr = translatable.every((p) => {
      const st = cardTr.get(`${rs.source}:${p.id}`);
      return st && !st.loading && !st.showRaw && (st.text || st.titleZh);
    });
    A.mount(rs.els.trPageBtnHost, h('button.btn.sm.ghost', {
      type: 'button',
      'data-net': '',
      disabled: pageTrBusy,
      'data-tip': allShownTr ? '将本页卡片全部切回原文' : '翻译本页尚未有中文译名的标题与简介',
      onclick: async () => {
        if (allShownTr) {
          for (const p of translatable) {
            const k = `${rs.source}:${p.id}`;
            const cur = cardTr.get(k);
            if (cur && (cur.text || cur.titleZh)) setCardTr(k, { ...cur, showRaw: true });
            const fn = cardPainters.get(k);
            if (fn) fn();
          }
          renderTrPageBtn();
          return;
        }
        const seqSnap = rs.seq;
        const queue = [];
        for (const p of translatable) {
          const k = `${rs.source}:${p.id}`;
          const cur = cardTr.get(k);
          if (cur && (cur.text || cur.titleZh)) {
            if (cur.showRaw) {
              setCardTr(k, { ...cur, showRaw: false });
              const fn = cardPainters.get(k);
              if (fn) fn();
            }
          } else {
            queue.push(p);
          }
        }
        if (!queue.length) { renderTrPageBtn(); return; }
        pageTrBusy = true;
        renderTrPageBtn();
        let stopErr = null;
        let idx = 0;
        const worker = async () => {
          while (!stopErr && rs.seq === seqSnap) {
            const p = queue[idx++];
            if (!p) break;
            const k = `${rs.source}:${p.id}`;
            const needTitle = !A.modNames.zhOf(p);
            try {
              await translateCardProject(p, k, { needTitle, silent: true });
            } catch (e) {
              stopErr = e;
              break;
            }
          }
        };
        await Promise.all([worker(), worker(), worker()]);
        pageTrBusy = false;
        renderTrPageBtn();
        if (stopErr && rs.seq === seqSnap) {
          A.toast({
            level: 'crit',
            title: '翻译本页中断',
            text: `${(stopErr && stopErr.message) || stopErr}`,
            actions: [{ label: '翻译设置', onClick: () => A.go('settings', { focus: 'translate' }) }],
          });
        }
      },
    }, icon('globe', 14), pageTrBusy ? '翻译本页中…' : (allShownTr ? '全部原文' : '翻译本页')));
  }

  function renderHits() {
    const { grid, more } = rs.els;
    cardPainters.clear();
    if (!rs.hits.length) {
      A.mount(grid, A.emptyState({ iconName: 'search', title: '没有找到相关资源', text: '换个关键词或更换筛选条件试试' }));
      grid.style.display = 'block';
      A.clear(more);
      renderTrPageBtn();
      return;
    }
    grid.style.display = '';
    A.mount(grid, rs.hits.map(resCard));
    // Mod 与插件的中文名：MC 百科缓存补充（内部版；公开版为空操作）
    if (rs.type === 'mod' || rs.type === 'plugin') {
      A.mcmodUi.fillZh(grid, rs.hits.map((p) => A.mcmodUi.projOf(p, isCf() ? 'curseforge' : 'modrinth')));
    }
    renderTrPageBtn();
    A.mount(more, rs.hits.length < rs.total
      ? h('button.btn', { onclick: (e) => { e.currentTarget.disabled = true; search(false); } }, `加载更多（${rs.hits.length}/${rs.total}）`)
      : h('span.faint', { style: { fontSize: '12.5px' } }, `共 ${rs.total} 个结果`));
    // 光影徽章；CurseForge 只能在拿到结果后按借来的标签藏掉不适合的
    if (rs.type === 'shader') {
      const seq = rs.seq;
      A.shaderUi.fill(grid, rs.hits, isCf()).then((hidden) => {
        if (!hidden || seq !== rs.seq) return;
        more.insertBefore(h('div.faint', { style: { fontSize: '12.5px', marginBottom: '8px', textAlign: 'center' } }, `已隐藏 ${hidden} 个可能带不动或性能未知的光影`), more.firstChild);
        if (hidden === rs.hits.length && rs.hits.length >= rs.total) grid.appendChild(h('div.faint', { style: { gridColumn: '1 / -1', textAlign: 'center', padding: '20px' } }, '这一页没有适合这台电脑的光影'));
      });
    }
  }

  /** 标题前的中文名：本地对照表先写上，MC 百科缓存 / 查到的译名再换上去 */
  const zhSpan = (p) => {
    const zh = A.modNames.zhOf(p);
    return h('span.mn-zh', { 'data-key': A.mcmodUi.keyOf(A.mcmodUi.projOf(p, isCf() ? 'curseforge' : 'modrinth')) }, zh ? `${zh} ` : '');
  };

  function resCard(p) {
    const fallback = rs.type === 'mod' ? 'fabric' : rs.type === 'plugin' ? 'diamond' : rs.type === 'shader' ? 'diamond' : rs.type === 'modpack' ? 'neoforge' : 'grass';
    const showZh = rs.type === 'mod' || rs.type === 'plugin';
    const trKey = `${rs.source}:${p.id}`;
    const descEl = h('div.r-desc');
    const canTr = !!(String(p.description || '').trim() || hasLatin(p.title));
    const trBtnHost = canTr ? h('span.res-tr-wrap') : null;
    const titleZhNode = showZh ? zhSpan(p) : h('span.mn-zh');
    const bodyEl = h('div.r-body',
      // 名字、作者、简介是作者自己写的（和详情里的正文一样）：不自动整页翻译
      h('div.r-title', h('b', { 'data-no-tr': '' }, titleZhNode, A.nm(p.title)), h('span.r-author', { 'data-no-tr': '', title: p.author ? A.nm(p.author) : '' }, `by ${A.nm(p.author)}`)),
      descEl,
      h('div.r-meta',
        h('span', icon('download', 12), A.fmtNum(p.downloads)),
        // CurseForge 的点赞数接口一直返回 0，不显示
        p.follows ? h('span', icon('heart', 12), A.fmtNum(p.follows)) : null,
        h('span', icon('clock', 12), A.fmtRelative(p.updated)),
        p.allowDistribution === false ? A.sources.manualBadge(rs.type === 'modpack' ? t('res.packManualTip') : undefined) : null,
        rs.type === 'shader' ? A.shaderUi.slot(p) : null,
        ...p.categories.filter((c) => !LOADER_BADGES.has(String(c).toLowerCase())).slice(0, 3).map((c) => h('span.badge', { title: c }, A.tagLabel(c))),
        trBtnHost));
    const paintCardDesc = () => {
      const st = cardTr.get(trKey);
      const trActive = !!(st && !st.showRaw && (st.text || st.titleZh));
      const shownDesc = (trActive && st.text) ? st.text : A.nm(p.description);
      if (trActive && st.text) {
        descEl.removeAttribute('data-no-tr');
        descEl.textContent = st.text;
      } else {
        descEl.setAttribute('data-no-tr', '');
        descEl.textContent = A.nm(p.description);
      }
      if (trActive && st.titleZh && !titleZhNode.textContent.trim()) {
        titleZhNode.textContent = `${st.titleZh} `;
        titleZhNode.dataset.trTitle = '1';
      } else if ((!trActive || !st || !st.titleZh) && titleZhNode.dataset.trTitle) {
        titleZhNode.textContent = '';
        delete titleZhNode.dataset.trTitle;
      }
      const curZh = titleZhNode.textContent.trim();
      const headLine = `${curZh ? `${curZh} · ` : ''}${A.nm(p.title)}${p.author ? ` · by ${A.nm(p.author)}` : ''}`;
      bodyEl.dataset.tip = [headLine, `${A.fmtNum(p.downloads)} 下载`, shownDesc].filter(Boolean).join('\n');
      if (trBtnHost) {
        A.mount(trBtnHost, h('button.btn.sm.ghost.res-tr-btn', {
          type: 'button',
          'data-net': '',
          disabled: !!(st && st.loading),
          onclick: async (e) => {
            e.stopPropagation();
            const cur = cardTr.get(trKey);
            if (cur && (cur.text || cur.titleZh) && !cur.error) {
              setCardTr(trKey, { ...cur, showRaw: !cur.showRaw });
              paintCardDesc();
              renderTrPageBtn();
              return;
            }
            const hadPresetZh = !!(titleZhNode.textContent.trim() && !titleZhNode.dataset.trTitle);
            await translateCardProject(p, trKey, { needTitle: !hadPresetZh, silent: false });
          },
        }, st && st.loading ? '翻译中…' : (trActive ? '原文' : '翻译')));
      }
    };
    cardPainters.set(trKey, paintCardDesc);
    paintCardDesc();
    return h('div.res-card', { tabindex: '0', role: 'button', onclick: () => openProject(p) },
      h('img.r-ico', { src: p.icon || A.blockImage(fallback, 64), loading: 'lazy', onerror: (e) => { e.target.src = A.blockImage('unknown', 64); } }),
      bodyEl);
  }

  /** 国创浏览里点「在启动器里安装」：切回对应来源，找到这个项目打开它的安装界面 */
  async function openBySlug(container, type, source, slug) {
    rs.cn = false;
    A.sources.set(source);
    render(container, type);
    try {
      let p;
      if (source === 'modrinth') p = await A.sources.get('modrinth').project(slug);
      else {
        const r = await A.sources.get('curseforge').search({ query: slug.replace(/-/g, ' '), type: 'mod', sort: 'relevance', offset: 0 });
        p = r.hits.find((x) => String(x.slug).toLowerCase() === slug) || null;
      }
      if (!p) throw new Error(`在 ${A.sources.get(source).name} 上没找到「${slug}」`);
      openProject(p);
    } catch (e) { A.errorToast('打开失败', e); }
  }

  async function openProject(p) {
    const isPack = rs.type === 'modpack';
    const isPlugin = rs.type === 'plugin';
    const S = src();
    const cf = isCf();
    const tv = isPack || isPlugin ? null : state.installed.find((v) => v.id === rs.target);
    const srv = isPlugin ? rs.servers.find((s) => s.id === rs.srvId) : null;
    let showAll = isPlugin ? !srv : !tv;
    const verList = h('div.list');
    let rawBody = p.description || '';
    let translatedBody = '';
    let translatedTitle = '';
    let showTranslated = false;
    let translating = false;
    let modalClosed = false;
    const desc = h('div.md-body', { 'data-no-tr': '', style: { maxHeight: '220px', overflow: 'auto', marginBottom: '6px' } }, h('p', p.description));
    const trBar = h('div.row', { style: { justifyContent: 'flex-end', marginBottom: '6px', gap: '8px' } });
    const showZh = rs.type === 'mod' || isPlugin;
    const titleZh = showZh ? zhSpan(p) : h('span.mn-zh');
    function syncDetailTitle() {
      if (showTranslated && translatedTitle && !titleZh.textContent.trim()) {
        titleZh.textContent = `${translatedTitle} `;
        titleZh.dataset.trTitle = '1';
      } else if ((!showTranslated || !translatedTitle) && titleZh.dataset.trTitle) {
        titleZh.textContent = '';
        delete titleZh.dataset.trTitle;
      }
    }
    function renderDesc() {
      if (showTranslated && translatedBody) A.mount(desc, A.markdown(translatedBody));
      else A.mount(desc, A.markdown(rawBody.slice(0, 20000)));
      syncDetailTitle();
    }
    function renderTrBar() {
      A.mount(trBar, [
        h('button.btn.sm.ghost', {
          type: 'button',
          'data-net': '',
          disabled: translating || (!String(rawBody).trim() && !hasLatin(p.title)),
          onclick: async () => {
            if (translatedBody || translatedTitle) {
              showTranslated = !showTranslated;
              renderDesc();
              renderTrBar();
              return;
            }
            translating = true;
            renderTrBar();
            try {
              const snippet = String(rawBody || p.description || '').slice(0, 7500);
              const chunks = snippet.trim() ? splitTextChunks(snippet, 3600).slice(0, 3) : [];
              const needTitle = !titleZh.textContent.trim() && hasLatin(p.title);
              const titlePromise = needTitle ? api('servers:translate', p.title, 'zh-CN').catch(() => null) : Promise.resolve(null); // pitfall-ok：标题译失败不阻断正文翻译
              const outParts = [];
              for (const part of chunks) {
                if (modalClosed) return;
                const res = await api('servers:translate', part, 'zh-CN');
                outParts.push(res.text || part);
              }
              const tRes = await titlePromise;
              if (modalClosed) return;
              translatedBody = outParts.join('\n');
              translatedTitle = tRes && tRes.text ? String(tRes.text).trim() : '';
              showTranslated = true;
              renderDesc();
            } catch (e) {
              if (!modalClosed) {
                A.toast({
                  level: 'crit',
                  title: '翻译失败',
                  text: `${(e && e.message) || e}`,
                  actions: [{ label: '翻译设置', onClick: () => { if (m && m.close) m.close(); A.go('settings', { focus: 'translate' }); } }],
                });
              }
            }
            translating = false;
            if (!modalClosed) renderTrBar();
          },
        }, icon('globe', 14), translating ? '翻译中…' : ((translatedBody || translatedTitle) && showTranslated ? '显示原文' : '翻译介绍')),
        h('button.btn.sm.ghost', {
          type: 'button',
          'data-tip': '切换谷歌、小牛、火山、阿里云、讯飞、百度等翻译引擎',
          onclick: () => { if (m && m.close) m.close(); A.go('settings', { focus: 'translate' }); },
        }, icon('settings', 14), '翻译设置'),
      ]);
    }
    renderTrBar();

    if (showZh) A.mcmodUi.fillZh(titleZh, [A.mcmodUi.projOf(p, cf ? 'curseforge' : 'modrinth')]);
    const setTitleZh = (info) => { if (info) A.mcmodUi.setZh(titleZh, info.zh); };
    const header = h('div.row', { style: { gap: '14px', marginBottom: '14px' } },
      h('img', { src: p.icon || A.blockImage('unknown', 64), style: { width: '64px', height: '64px', borderRadius: '16px', objectFit: 'cover', background: 'var(--surface-2)' } }),
      h('div', { style: { flex: 1, minWidth: 0 } },
        h('div', { style: { fontSize: '19px', fontWeight: 750 } }, titleZh, A.nm(p.title)),
        h('div.muted', { style: { fontSize: '12.5px' } }, `by ${A.nm(p.author)} · ${A.fmtNum(p.downloads)} 次下载${p.follows ? ` · ${A.fmtNum(p.follows)} 关注` : ''}`),
        h('div.row.wrap', { style: { marginTop: '6px', gap: '5px' } }, p.categories.slice(0, 6).map((c) => h('span.badge', { title: c }, A.tagLabel(c))))));
    const hasFilterTarget = isPlugin ? !!srv : !!tv;
    const allToggle = h('label.row', { style: { cursor: 'pointer', fontSize: '12.5px', gap: '8px' } }, A.toggle(showAll, (v) => { showAll = v; loadVersions(); }), '显示全部版本');

    const m = A.modal({
      title: '',
      size: 'lg',
      onClose: () => { modalClosed = true; },
      body: h('div', header,
        p.allowDistribution === false ? A.alert({ level: 'info', compact: true, text: isPack ? t('res.packManualTip') : t('res.manualTip') }) : null,
        showZh ? A.mcmodUi.detailBlock(p, cf ? 'curseforge' : 'modrinth', { onInfo: setTitleZh }) : null,
        rs.type === 'shader' ? A.shaderUi.detail(p, cf) : null,
        trBar,
        desc,
        h('div.row', { style: { margin: '16px 0 10px' } },
          h('b', isPack ? '整合包版本' : '可用版本'),
          srv ? h('span.faint', { style: { fontSize: '12.5px' } }, `适用于 ${A.nm(srv.id)}（${srv.mc}）`) : (tv ? h('span.faint', { style: { fontSize: '12.5px' } }, `适用于 ${A.nm(A.displayName(tv))}`) : null),
          h('div.spacer'), hasFilterTarget ? allToggle : null),
        verList),
      actions: [
        { label: t('res.viewOn', { source: S.name }), kind: 'ghost', left: true, icon: 'external', onClick: () => { api('shell:external', S.page(p, rs.type)); return false; } },
        isPack && !cf ? { label: `用${t('term.planner')}定制`, kind: '', icon: 'sparkles', onClick: () => { A.go('planner', { fromModpack: p }); } } : null,
        { label: t('common.close'), kind: '' },
      ].filter(Boolean),
    });

    S.project(p.id).then((d) => {
      if (d && d.body) {
        rawBody = d.body;
        if (!showTranslated) renderDesc();
        renderTrBar();
      }
    }).catch((err) => { /* pitfall-ok：正文中摘要已展示，详情正文获取失败不影响选版本安装 */ void err; });

    const packButton = (v) => {
      if (v.manual) {
        return h('button.btn.sm', {
          'data-tip': t('res.packManualTip'),
          onclick: () => { api('shell:external', `${p.url}/download/${v.id}`); A.toast({ level: 'info', duration: 10000, title: t('res.packManual'), text: t('res.packManualToast', { importPack: t('term.importPack') }) }); },
        }, icon('external', 14), t('res.packManual'));
      }
      return h('button.btn.sm.primary', {
        onclick: () => {
          A.modpackInstallDialog({
            title: `安装整合包：${A.nm(p.title)}`,
            subtitle: `${A.nm(v.name || v.number)} · Minecraft ${v.gameVersions.join(', ')}`,
            name: p.title,
            mc: v.gameVersions[v.gameVersions.length - 1],
            loader: (v.loaders || []).find((l) => PACK_LOADERS.includes(l)),
            onConfirm: async (name, extras, iso) => {
              if (A.nameProblem(name)) { A.toast({ level: 'warn', text: A.nameProblem(name) }); return false; }
              const params = { name, icon: p.icon, title: p.title, extras: { ...extras, isolation: iso } };
              if (cf) await api('modpack:installCurseforge', { ...params, projectId: p.id, fileId: v.id });
              else await api('modpack:installModrinth', { ...params, projectId: p.id, versionId: v.id });
              A.toast({ level: 'info', text: `开始安装整合包 ${name}` });
              m.close();
              return true;
            },
          });
        },
      }, icon('download', 14), '安装');
    };

    const installButton = (v) => {
      if (isPlugin) {
        return h('button.btn.sm.primary', {
          disabled: !rs.srvId,
          'data-tip': rs.srvId ? `安装到服务端 ${rs.srvId}` : '请先在上方选择要安装到的插件服务端',
          onclick: async () => {
            try {
              await api('servers:installPluginVersion', rs.srvId, {
                source: cf ? 'curseforge' : 'modrinth',
                projectVersion: v,
                title: p.title,
                icon: p.icon || '',
                slug: p.slug || '',
                projectId: p.id || '',
              });
              A.toast({ level: 'ok', text: `已将「${A.nm(p.title)}」安装到服务端 ${rs.srvId}` });
              m.close();
            } catch (e) { A.errorToast('安装插件失败', e); }
          },
        }, icon('download', 14), '安装');
      }
      return h('button.btn.sm.primary', {
        disabled: !rs.target,
        'data-tip': rs.target ? `安装到 ${rs.target}` : '请先选择要安装到的配置',
        onclick: async () => {
          try {
            await S.install({ versionId: rs.target, projectVersion: v, kind: rs.type, title: p.title, withDeps: true });
            A.toast({ level: 'info', text: `开始下载 ${A.nm(p.title)}` });
            m.close();
          } catch (e) { A.errorToast('无法下载', e); }
        },
      }, icon('download', 14), '安装');
    };

    let verSeq = 0;
    async function loadVersions() {
      const my = ++verSeq;
      A.mount(verList, h('div.row', { style: { justifyContent: 'center', padding: '20px' } }, h('span.spinner')));
      try {
        const opts = isPlugin
          ? (showAll || !srv ? { type: 'plugin' } : { type: 'plugin', loader: srv.type, gameVersion: srv.mc })
          : (showAll || !tv ? { type: rs.type } : { type: rs.type, loader: tv.loader ? tv.loader.type : undefined, gameVersion: tv.mcVersion });
        const vs = await S.versions(p.id, opts);
        if (my !== verSeq) return;
        if (!vs.length) {
          A.mount(verList, A.emptyState({
            iconName: 'box',
            title: '没有适用于该版本的文件',
            text: srv ? `${A.nm(p.title)} 暂不支持 ${A.nm(srv.mc)} · ${(rs.srvTypes[srv.type] && rs.srvTypes[srv.type].name) || srv.type}`
              : (tv ? `${A.nm(p.title)} 暂不支持 ${A.nm(tv.mcVersion)}${tv.loader ? ` · ${(A.LOADERS[tv.loader.type] || {}).name}` : ''}` : ''),
          }));
          return;
        }
        A.mount(verList, vs.slice(0, 30).map((v, i) => {
          const file = v.files.find((f) => f.primary) || v.files[0];
          const typeBadge = v.type === 'release' ? h('span.badge.ok', '正式') : v.type === 'beta' ? h('span.badge.warn', 'Beta') : h('span.badge.crit', 'Alpha');
          return h('div.list-row',
            h('div.body',
              h('div.title', h('span', A.nm(v.name || v.number)), typeBadge, i === 0 ? h('span.badge.accent', '最新') : null, v.manual ? A.sources.manualBadge(isPack ? t('res.packManualTip') : undefined) : null),
              h('div.sub', `${v.gameVersions.slice(-4).join(', ')}${v.gameVersions.length > 4 ? ' …' : ''} · ${v.loaders.join(', ')} · ${A.fmtDate(v.published)} · ${file ? A.fmtBytes(file.size) : ''}`)),
            h('div.actions', isPack ? packButton(v) : installButton(v)));
        }));
      } catch (e) {
        if (my === verSeq) A.mount(verList, A.errInline('加载失败', e));
      }
    }
    loadVersions();
  }

  A.resources = { render };
})();
