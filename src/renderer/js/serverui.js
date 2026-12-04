'use strict';
/* 服务端（腐竹版）：列表、一键开服（新建向导在 serverwizard.js）、详情（概览卡 + 分页签：控制台和常用命令、玩家和封禁、游戏规则、插件、设置；同步 Mod、打包、崩溃原因）。页面壳在 js/pages/servers.js */
(function () {
  const { h, icon, api, state } = A;

  const box = h('div.srv');
  let servers = null; // servers:list
  let types = null;
  let current = ''; // 正在看的服务端
  let detail = null; // servers:get
  let sync = null; // servers:syncStatus
  const logs = new Map(); // id → { lines: [], seq }
  let consoleEl = null;
  let consoleCtrl = null;
  let consoleMulti = false;
  let consoleQuery = '';
  let consoleSelBarEl = null;
  let consoleMultiBtn = null;
  let consoleEmptyEl = null;
  let follow = true;
  let big = false;
  let cmdText = '';
  let eulaTick = false;
  let loading = false;
  let tpsBusy = false;
  let addrs = null; // servers:addresses
  let addrGen = 0; // 换了服务端以后，上一个的地址查询回来了不用
  let pendingStart = ''; // 一键开服：建好后接着开的服务端
  let tab = 'console'; // 详情页现在的页签：console / players / rules / plugins / backups / settings
  let srvBk = { id: '', inspect: null, list: null, loading: false, error: '', parts: { worlds: true, perms: true, configs: true, mods: false }, pickWorlds: null, includeTiles: false, note: '', exportingLp: false };

  const STATE = { stopped: '已停止', starting: '正在启动…', running: '运行中', stopping: '正在停止…', crashed: '崩溃了' };
  const LEVEL = { stopped: '', starting: 'info', running: 'ok', stopping: 'info', crashed: 'crit' };

  // 常用命令：{ cmd, label, arg（要填的参数，填了才发）, group（控制台旁边分组：服务器 / 游戏规则 / 玩家） }
  const COMMANDS = [
    { cmd: 'list', label: '在线玩家', group: 'player' },
    { cmd: 'save-all', label: '立刻保存世界', group: 'server' },
    { cmd: 'time set day', label: '调成白天', group: 'server' },
    { cmd: 'weather clear', label: '天气晴', group: 'server' },
    { cmd: 'difficulty peaceful', label: '和平难度', group: 'server' },
    { cmd: 'difficulty normal', label: '普通难度', group: 'server' },
    // 游戏规则：规则名各版本不一样，点了按这个服务端认得的名字改（游戏规则面板同一套）
    { cmd: 'gamerule keepInventory true', label: '死亡不掉落', rule: 'keepInventory', value: true, group: 'rule' },
    { cmd: 'gamerule doFireTick false', label: '禁止火蔓延', rule: 'doFireTick', value: false, group: 'rule' },
    { cmd: 'gamerule mobGriefing false', label: '禁止生物破坏地形', rule: 'mobGriefing', value: false, group: 'rule' },
    { cmd: 'gamerule tntExplodes false', label: '禁止 TNT 爆炸', rule: 'tntExplodes', value: false, group: 'rule' },
    { cmd: 'gamerule doDaylightCycle false', label: '时间停在现在', rule: 'doDaylightCycle', value: false, group: 'rule' },
    { cmd: 'say {text}', label: '服务器公告', arg: '要说的话', group: 'server' },
    { cmd: 'op {player}', label: '设为管理员', arg: '玩家名', group: 'player' },
    { cmd: 'deop {player}', label: '取消管理员', arg: '玩家名', group: 'player' },
    { cmd: 'gamemode creative {player}', label: '切创造模式', arg: '玩家名', group: 'player' },
    { cmd: 'gamemode survival {player}', label: '切生存模式', arg: '玩家名', group: 'player' },
    { cmd: 'tp {player} {target}', label: '传送到另一个玩家', arg: '玩家名 目标玩家', group: 'player' },
    { cmd: 'whitelist add {player}', label: '加进白名单', arg: '玩家名', group: 'player' },
    { cmd: 'kick {player}', label: '踢出', arg: '玩家名', group: 'player' },
    { cmd: 'ban {player}', label: '封禁', arg: '玩家名', group: 'player' },
    { cmd: 'pardon {player}', label: '解封', arg: '玩家名', group: 'player' },
  ];

  const typeName = (t) => (types && types[t] && types[t].name) || t;

  const statusOf = (s) => (s && s.status) || { state: 'stopped', players: [] };
  const isOn = (st) => ['starting', 'running', 'stopping'].includes(st.state);

  async function openServerDir(id) {
    try { await api('shell:open', await api('servers:folder', id)); } catch (e) { A.errorToast('打不开文件夹', e); }
  }

  async function refresh() {
    try {
      [servers, types] = await Promise.all([api('servers:list'), types ? Promise.resolve(types) : api('servers:types')]);
      if (current) {
        detail = servers.some((s) => s.id === current) ? await api('servers:get', current) : null;
        if (!detail) current = '';
        sync = detail && detail.fromProfile ? await api('servers:syncStatus', current).catch(() => null) : null; // pitfall-ok：同步状态拿不到就不显示那一条
      }
    } catch (e) { A.errorToast('读服务端列表失败', e); }
    draw();
  }

  function render() {
    if (servers === null && !loading) { loading = true; refresh().finally(() => { loading = false; }); }
    draw();
    return box;
  }

  function draw() {
    if (!box.isConnected && servers !== null) { /* 不在页面上也照样画好，切回来就是新的 */ }
    if (servers === null) { A.mount(box, h('div.card', h('span.spinner.sm'), ' 正在读服务端…')); return; }
    // 整页重画（状态变了、TPS 查回来了……）时，正在打字的输入框（标了 data-fk）接着有焦点、光标不跳；控制台往上翻着看的位置不变
    const act = document.activeElement;
    const fk = act && box.contains(act) ? act.getAttribute('data-fk') : null;
    let sel = null;
    try { sel = fk ? [act.selectionStart, act.selectionEnd] : null; } catch { sel = null; } // 数字框没有光标位置
    const keep = consoleEl && !follow ? consoleEl.scrollTop : null;
    consoleEl = null;
    A.mount(box, current && detail ? detailView() : listView());
    // 详情里由概览卡当标题：页面顶上的大标题和介绍收起来，控制台能多占一点高度
    if (box.parentElement) box.parentElement.classList.toggle('srv-in-detail', !!(current && detail));
    if (fk) {
      const el = box.querySelector(`[data-fk="${fk}"]`);
      if (el) { el.focus({ preventScroll: true }); try { if (sel && sel[0] != null) el.setSelectionRange(sel[0], sel[1]); } catch { /* 数字框不能设光标 */ } }
    }
    if (consoleEl) consoleEl.scrollTop = follow || keep == null ? consoleEl.scrollHeight : keep;
  }

  // ───────────────────────── 列表 ─────────────────────────

  const modPluginServer = (s = detail) => !!(s && types && types[s.type] && types[s.type].mods && !types[s.type].plugins);

  async function openModPluginsModal(d, st) {
    if (!d) return;
    if (st && isOn(st)) { A.toast({ level: 'warn', text: '服务端正在运行，请先停服再安装工具 Mod' }); return; }
    let installedNames = [];
    try {
      const r = await api('servers:mods', d.id);
      installedNames = ((r && r.mods) || []).map((m) => m.name || m.file);
    } catch { installedNames = []; } // pitfall-ok：读不到现有 Mod 时不阻塞弹出选购窗口
    A.serverPlugins && A.serverPlugins.openModal({
      modeKind: 'modplugin',
      serverId: d.id,
      serverName: d.id,
      mc: d.mc,
      type: d.type,
      typeName: typeName(d.type),
      offline: !!(d.props && d.props['online-mode'] === 'false'),
      fromProfile: d.fromProfile || '',
      installedNames,
      onInstalled: () => refresh(),
    });
  }

  function openPluginsQuick(anchor) {
    const plSrvs = (servers || []).filter((s) => types && types[s.type] && types[s.type].plugins);
    const modSrvs = (servers || []).filter((s) => modPluginServer(s));
    const total = plSrvs.length + modSrvs.length;
    if (!total) {
      A.go('download', { tab: 'plugin' });
      return;
    }
    if (plSrvs.length === 1 && !modSrvs.length) {
      open(plSrvs[0].id).then(() => { tab = 'plugins'; draw(); }).catch((e) => A.errorToast('打不开插件页签', e));
      return;
    }
    if (modSrvs.length === 1 && !plSrvs.length) {
      const s = modSrvs[0];
      open(s.id).then(() => openModPluginsModal(detail || s, statusOf(s))).catch((e) => A.errorToast('打不开服务端详情', e));
      return;
    }
    A.menu(anchor, [
      { head: '选择要管理插件 / 工具 Mod 的服务端' },
      ...plSrvs.map((s) => ({
        label: s.id,
        sub: `${typeName(s.type)} · ${s.mc} · 插件页签`,
        icon: 'puzzle',
        onClick: () => open(s.id).then(() => { tab = 'plugins'; draw(); }).catch((e) => A.errorToast('打不开插件页签', e)),
      })),
      ...modSrvs.map((s) => ({
        label: s.id,
        sub: `${typeName(s.type)} · ${s.mc} · 工具 Mod（Mod 版插件）`,
        icon: 'sparkles',
        onClick: () => open(s.id).then(() => openModPluginsModal(detail || s, statusOf(s))).catch((e) => A.errorToast('打不开服务端详情', e)),
      })),
      { label: '去下载中心浏览插件', icon: 'globe', onClick: () => A.go('download', { tab: 'plugin' }) },
    ]);
  }

  function listView() {
    return h('div',
      h('div.row.srv-head', h('div.faint', { style: { flex: 1 } }, servers.length ? `${servers.length} 个服务端` : ''),
        h('button.btn', { onclick: (e) => openPluginsQuick(e.currentTarget), 'data-tip': '管理服务端的插件，或去下载中心浏览插件' }, icon('puzzle', 16), '插件管理'),
        h('button.btn', { onclick: () => openServerDir(), 'data-tip': '打开存放所有服务端的文件夹' }, icon('folder', 16), '打开文件夹'),
        h('button.btn.primary', { 'data-net': '', onclick: () => A.serverWizard.open() }, icon('plus', 16), '新建服务端')),
      servers.length ? h('div.srv-list', servers.map((s) => card(s)))
        : h('div.card.srv-empty', icon('server', 20), h('div', h('div', '还没有服务端'), h('div.faint', '点「新建服务端」：按你的游戏配置生成（能放的 Mod 也复制过去），或者从零开始一步一步选版本和玩法'))));
  }

  function card(s) {
    const st = statusOf(s);
    const t = types && types[s.type];
    return h('div.card.srv-card', { role: 'button', tabindex: '0', onclick: () => open(s.id), onkeydown: (e) => { if (e.key === 'Enter') open(s.id); } },
      h('div.srv-card-top', h('span', { class: `srv-hero-ico sm ${LEVEL[st.state] || ''}` }, icon('server', 18)),
        h('div', { style: { flex: 1, minWidth: 0 } }, h('div.p2p-title', { 'data-no-tr': '' }, s.id), h('div.faint.p2p-small', s.broken ? `信息文件读不了：${s.broken}` : `${typeName(s.type)} · ${s.mc}${s.loader ? ` · ${s.loader}` : ''}${s.fromProfile ? ` · 来自「${A.nm(s.fromProfile)}」` : ''}`)),
        t && t.hybrid ? h('span.badge.warn', '混合端') : null,
        h('span', { class: `srv-pill ${LEVEL[st.state] || ''}` }, STATE[st.state] || st.state),
        h('button.btn.sm.icon.ghost', {
          onclick: (e) => { e.stopPropagation(); openServerDir(s.id); },
          onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); },
          'aria-label': '打开文件夹',
          'data-tip': '打开这个服务端所在的文件夹',
        }, icon('folder', 15))),
      isOn(st) ? h('div.faint.p2p-small', `端口 ${st.port} · ${st.players.length} 人在线`) : null);
  }

  async function open(id) {
    if (id !== current) {
      tab = 'console';
      cmdText = '';
      consoleQuery = '';
      consoleMulti = false;
      consoleCtrl = null;
      pluginUpd = { id, map: new Map(), checking: false, updating: false };
      srvBk = { id: '', inspect: null, list: null, loading: false, error: '', parts: { worlds: true, perms: true, configs: true, mods: false }, pickWorlds: null, includeTiles: false, note: '', exportingLp: false };
      A.serverPerms.reset(id);
    }
    current = id; detail = null; sync = null; big = false; follow = true; addrs = null;
    await refresh();
    const g = ++addrGen;
    api('servers:addresses', id).then((a) => { if (g === addrGen) { addrs = a; draw(); } }).catch(() => {}); // pitfall-ok：地址拿不到就不显示那一块
    await pullLog(id, true);
  }

  // ───────────────────────── 新建（向导在 serverwizard.js） ─────────────────────────

  /** 一键检查 Mod 的结果：分三组列出来，每个可以勾 / 不勾；返回改过的结果（取消返回 null） */
  function modCheckModal(res, what) {
    return new Promise((resolve) => {
      const mods = res.mods.map((m) => ({ ...m }));
      const body = h('div');
      const groups = [['client', '只装在客户端，不放进服务端'], ['unknown', '判断不了：你来决定（默认放）'], ['server', '放进服务端']];
      const draw = () => A.mount(body,
        h('div.faint.p2p-small', res.online ? '按 Mod 自己写的、Modrinth 上作者标的、常见的客户端 Mod 名单判断。勾上的放进服务端。' : '没连上 Modrinth，只按 Mod 自己写的和常见的客户端 Mod 名单判断。勾上的放进服务端。'),
        groups.map(([v, title]) => {
          const list = mods.filter((m) => m.verdict === v);
          if (!list.length) return null;
          return h('div.srv-check-group', h('div.section-title', `${title}（${list.length}）`),
            list.map((m) => h('label.srv-check-row',
              h('input', { type: 'checkbox', checked: m.include, onchange: (e) => { m.include = e.target.checked; m.chosen = true; } }),
              h('div', { style: { minWidth: 0 } }, h('div.srv-check-name', { 'data-no-tr': '' }, m.name || m.file), h('div.faint.p2p-small', m.reasons.join('；')),
                m.verdict !== 'unknown' && m.include !== m.auto ? h('div.p2p-small', { style: { color: 'var(--warn)' } }, '你改了自动判断的结果') : null))));
        }));
      draw();
      A.modal({
        title: `检查 Mod：${what}`, size: 'lg', icon: 'puzzle', body,
        actions: [{ label: '取消', value: null }, { label: '就这样', kind: 'primary', value: 'ok' }],
        onClose: (r) => resolve(r === 'ok' ? { ...res, mods } : null),
      });
    });
  }

  /** 开服前同意 EULA：玩家自己勾选（启动器不替玩家同意）；返回同意了没有 */
  function eulaModal(id) {
    return new Promise((resolve) => {
      let tick = false;
      let okBtn = null;
      A.modal({
        title: '开服前要同意 Minecraft EULA', size: 'md', icon: 'server',
        body: h('div',
          h('div', `「${id}」第一次开服前，要你自己阅读并同意 Minecraft 最终用户许可协议（EULA）。这是 Mojang 的规定，启动器不会替你同意。`),
          h('div.row', { style: { gap: '10px', marginTop: '12px' } },
            h('label.row', { style: { gap: '8px' } }, h('input', { type: 'checkbox', onchange: (e) => { tick = e.target.checked; if (okBtn) okBtn.disabled = !tick; } }), '我已阅读并同意 Minecraft EULA'),
            h('button.btn.sm', { 'data-net': '', onclick: () => api('shell:external', 'https://aka.ms/MinecraftEULA') }, icon('external', 14), '看 EULA 原文'))),
        actions: [{ label: '取消', value: null }, { label: '同意并开服', kind: 'primary', ref: (b) => { okBtn = b; b.disabled = true; }, onClick: async () => {
          if (!tick) return false;
          try { await api('servers:acceptEula', id, true); return 'ok'; } catch (e) { A.errorToast('没能保存', e); return false; }
        } }],
        onClose: (r) => resolve(r === 'ok'),
      });
    });
  }

  /** 一键开服：这个游戏配置还没有服务端就先建（建好接着开），有了就直接开（第一次先同意 EULA） */
  async function quickStart(profileId) {
    if (servers === null) await refresh();
    const s = (servers || []).find((x) => x.fromProfile === profileId);
    if (!s) { A.serverWizard.open({ profile: profileId, start: true }); return; }
    await open(s.id);
    await startFlow(s.id);
  }

  async function startFlow(id) {
    const d = current === id && detail ? detail : await api('servers:get', id);
    if (isOn(d.status || {})) return;
    if (!d.eula && !(await eulaModal(id))) return;
    if (current === id) detail = await api('servers:get', id);
    await start(id);
  }

  // ───────────────────────── 详情 ─────────────────────────
  // 从上到下：概览卡（名字、状态、开服 / 停服、四个一样大的数据块）→ 有事时才出现的提示 → 分页签（控制台 / 玩家 / 游戏规则 / 插件 / 设置）。
  // 宽窄全交给 CSS 的容器查询（.srv 是容器）：拖窗口、收起侧边栏、1.5 倍缩放时跟着变

  function back() { current = ''; detail = null; big = false; draw(); }

  /** 换页签；focus：用方向键换的，焦点跟到新的页签上（鼠标点的不用，免得出现焦点框） */
  function goTab(k, focus) {
    tab = k;
    big = false;
    draw();
    const b = focus && box.querySelector(`#srv-tab-${k}`);
    if (b) b.focus({ preventScroll: true });
  }

  /** 卡片标题行：图标 + 标题（下面一行小字说明），右边几个小按钮 */
  function cardHead(ic, title, { sub, tools, cls } = {}) {
    return h('div', { class: `srv-card-head ${cls || ''}` },
      h('div.srv-card-titles', h('h3.srv-card-title', icon(ic, 16), h('span', title)), sub ? h('div.srv-card-sub', sub) : null),
      tools && tools.filter(Boolean).length ? h('div.srv-card-tools', tools.filter(Boolean)) : null);
  }
  const emptyNote = (ic, text) => h('div.srv-empty-note', icon(ic, 18), h('span', text));

  function detailView() {
    const d = detail;
    const st = d.status || { state: 'stopped', players: [] };
    const on = isOn(st);
    const t = types[d.type] || {};
    // 不管在哪个页签都要：玩家菜单要知道谁是管理员、常用命令按这个服务端的规则名写、页签上写插件个数
    ensureRules(st);
    ensureAdmin(st);
    ensurePlugins(st);
    if (tab === 'plugins' && !pluginServer()) tab = 'console';
    return h('div', { class: `srv-detail ${big ? 'big' : ''}` },
      h('div.srv-back', h('button.btn.sm.ghost', { onclick: back, 'data-tip': '回到服务端列表' }, icon('chevronLeft', 16), '全部服务端')),
      heroCard(d, st, on, t),
      noticesBox(d, st, on, t),
      tabBar(st, on),
      h('div.srv-panel', { role: 'tabpanel', id: 'srv-panel', 'aria-labelledby': `srv-tab-${tab}` }, panel(st, on)));
  }

  // ── 概览卡 ──
  function heroCard(d, st, on, t) {
    const meta = [typeName(d.type), d.mc, d.loader, d.fromProfile ? `来自「${A.nm(d.fromProfile)}」` : ''].filter(Boolean).join(' · ');
    const lv = LEVEL[st.state] || '';
    return h('section.card.srv-hero',
      h('div.srv-hero-top',
        h('span', { class: `srv-hero-ico ${lv}` }, icon('server', 22)),
        h('div.srv-hero-name',
          h('div.srv-hero-title',
            h('h2', { 'data-no-tr': '', title: d.id }, d.id),
            h('span', { class: `srv-pill ${lv}` }, h('span.srv-pill-dot'), STATE[st.state] || st.state),
            t.hybrid ? h('span.badge.warn', { 'data-tip': 'Mod + 插件混合端非常不稳定：需要调试，可能遇到各种 bug，非常不适合新手。' }, '混合端') : null),
          h('div.srv-hero-meta', meta, t.hybrid ? h('span.srv-hero-warn', ' · 混合端不稳定，可能遇到各种 bug，不适合新手') : null)),
        h('div.srv-hero-actions',
          on ? h('button.btn.srv-main-act', { disabled: st.state === 'stopping', onclick: () => stop(false) }, icon('stop', 16), '停服')
            : h('button.btn.primary.srv-main-act', { onclick: () => startFlow(d.id), 'data-tip': d.eula ? '' : '第一次开服要先同意 Minecraft EULA' }, icon('play', 16), '开服'),
          st.state === 'stopping' ? h('button.btn', { onclick: () => stop(true), 'data-tip': '不等它存世界，直接结束进程' }, '强制结束') : null,
          h('button.btn', { onclick: () => troubleshoot(), 'data-tip': '不开服先检查：EULA、端口、Java、内存、Mod（缺前置、只装在客户端的、版本不对……）' }, icon('wrench', 16), '一键排查'),
          pluginServer() ? h('button.btn', { class: tab === 'plugins' ? 'primary' : '', onclick: () => { tab = 'plugins'; draw(); }, 'data-tip': '管理、下载、更新或配置服务端插件' }, icon('puzzle', 16), '插件管理')
            : modPluginServer(d) ? h('button.btn', { 'data-net': '', onclick: () => openModPluginsModal(d, st), 'data-tip': '挑选并安装服务端工具 Mod（LuckPerms、FTB Essentials、Flan、spark 等）' }, icon('sparkles', 16), '工具 Mod') : null,
          h('button.btn', { onclick: () => openServerDir(d.id), 'data-tip': '打开这个服务端所在的文件夹' }, icon('folder', 16), '打开文件夹'),
          h('button.btn.icon', { onclick: (e) => moreMenu(e), 'aria-label': '更多操作', 'data-tip': '备份、导出、重新安装、删除' }, icon('more', 16)))),
      h('div.srv-stats', tpsStat(st), playersStat(st, d), addrStat(st, d), memStat(d)));
  }

  /** 一个数据块：小标题（右边一个小按钮）、大字、一行说明。四块一样高 */
  function stat({ cls = '', ic, label, value, mono, sub, subCls = '', act, tip }) {
    return h('div', { class: `srv-stat ${cls}`, 'data-tip': tip || null },
      h('div.srv-stat-head', icon(ic, 14), h('span.srv-stat-label', label), act || null),
      h('div', { class: `srv-stat-val ${mono ? 'mono' : ''}`, 'data-no-tr': mono ? '' : null }, value),
      h('div', { class: `srv-stat-sub ${subCls}` }, sub));
  }
  const statBtn = (ic, label, fn, disabled) => h('button.btn.sm.icon.ghost.srv-stat-act', { onclick: fn, disabled: !!disabled, 'aria-label': label, 'data-tip': label }, icon(ic, 14));

  /** TPS：启动器每 30 秒自己查一次；查不了的版本说原因；卡顿次数也在这里 */
  function tpsStat(st) {
    const run = st.state === 'running';
    const v = st.tps ? st.tps.value : null;
    const lvl = run && v != null ? (v >= 18 ? 'ok' : v >= 12 ? 'warn' : 'crit') : '';
    const value = !run ? '—' : v != null ? String(v) : st.tpsError ? '查不了' : '…';
    let sub = '开服后每 30 秒自动查一次';
    if (run) sub = st.lag ? `卡了 ${st.lag} 次（Can't keep up）` : v != null ? `${A.fmtRelative(st.tps.at)}查的 · 满的是 20` : (st.tpsError || '开好后几秒内自动查');
    return stat({ cls: `srv-tps ${lvl}`, ic: 'zap', label: 'TPS', value, sub, subCls: run && st.lag ? 'warn' : '',
      tip: run && st.lag ? '服务端跟不上了：人多或者 Mod 多时可以加点内存，或者调小视距' : '服务端每秒跑几刻，20 是满的；启动器每 30 秒自己查一次',
      act: statBtn('refresh', '马上查一次 TPS', () => queryTps(), !run || tpsBusy) });
  }

  function playersStat(st, d) {
    const max = (d.props || {})['max-players'] || '20';
    const ps = st.players || [];
    const run = isOn(st);
    return stat({ ic: 'users', label: '在线玩家', value: run ? `${ps.length} / ${max}` : '—',
      sub: run ? (ps.length ? h('span', { 'data-no-tr': '' }, ps.join(', ')) : '还没有人进来') : `最多 ${max} 人`,
      act: statBtn('chevronRight', '看在线玩家、管理员和封禁', () => goTab('players')) });
  }

  function addrList(st) {
    return (addrs || []).map((a) => ({ ...a, address: a.address.replace(/:\d+$/, `:${st.port}`) }));
  }

  function addrStat(st, d) {
    const on = st.state === 'running' || st.state === 'starting';
    const port = st.port || (d.props || {})['server-port'] || '25565';
    const list = on ? addrList(st) : [];
    const local = (list.find((a) => a.kind === 'local') || {}).address || `127.0.0.1:${port}`;
    const lan = list.find((a) => a.kind !== 'local');
    return stat({ ic: 'link', label: '连接地址', value: on ? local : `端口 ${port}`, mono: on,
      sub: on ? (lan ? h('span', '局域网 ', h('span', { 'data-no-tr': '' }, lan.address)) : '没找到局域网地址') : '开服后显示地址',
      act: on ? statBtn('copy', `复制地址 ${local}`, () => A.copy(local)) : statBtn('chevronRight', '朋友怎么进来', () => goTab('players')) });
  }

  function memStat(d) {
    const auto = !d.memory || !!d.memory.auto;
    const mb = auto ? d.memoryMB : d.memory.max;
    return stat({ ic: 'memory', label: '最大内存', value: mb ? A.fmtMem(mb) : '自动',
      sub: `${auto ? '自动分配' : '手动设置'} · ${!d.java || d.java === 'auto' ? 'Java 自动' : 'Java 自己选的'}`,
      act: statBtn('chevronRight', '改内存和 Java', () => goTab('settings')) });
  }

  // ── 有事时才出现的提示：崩溃、没同意 EULA、Mod 变了、端口换了（混合端的提醒在概览卡里） ──
  function noticesBox(d, st, on, t) {
    const items = [
      A.serverPerms.firstCard(d, draw), // 第一次开服成功：设管理员、设权限组
      st.state === 'crashed' && st.crash ? crashBox(st) : null,
      d.eula ? null : eulaBox(),
      syncBox(on),
      pluginNotesBox(d),
      st.notes && st.notes.length ? h('div.alert.info.p2p-alert', icon('info', 16), h('div', st.notes.map((n) => h('div', n)))) : null,
    ].filter(Boolean);
    return items.length ? h('div.srv-notices', items) : null;
  }

  // 新建时选的插件里，有要自己下载的（外链、付费）、没下成的或存在兼容/冲突的：列出来，给网页按钮
  function pluginNotesBox(d) {
    const n = d.pluginNotes;
    if (!n || (!(n.manual || []).length && !(n.failed || []).length && !(n.issues || []).length)) return null;
    const row = (x, why) => h('div.srv-pnote', h('span', { 'data-no-tr': '' }, x.name), h('span.faint', why), x.page ? h('button.btn.sm.ghost', { 'data-net': '', onclick: () => api('shell:external', x.page) }, icon('external', 14), '打开网页') : null);
    return A.alert({ level: (n.issues || []).length ? 'warn' : 'info', title: '插件安装提示', text: '下载好的 jar 放进插件文件夹（插件页签里有「插件文件夹」），重开服务端就生效',
      actions: [h('div.srv-pnotes',
        ...(n.issues || []).map((x) => h('div.srv-pnote', h('span', x.title), x.detail ? h('span.faint', x.detail) : null)),
        ...(n.manual || []).map((x) => row(x, '放在别的网站上或者是付费的')),
        ...(n.failed || []).map((x) => row(x, `没下成：${x.error}`))),
        h('button.btn.sm', { onclick: async () => { try { detail = await api('servers:setMeta', current, { pluginNotes: null }); draw(); } catch (e) { A.errorToast('没能保存', e); } } }, '知道了')] });
  }

  // ── 分页签 ──
  function tabBar(st, on) {
    const ps = (st.players || []).length;
    const pl = plugins.data && plugins.data.plugins ? plugins.data.plugins.length : null;
    const list = [
      { k: 'console', ic: 'terminal', label: '控制台' },
      { k: 'players', ic: 'users', label: '玩家', n: on ? ps : null },
      { k: 'perms', ic: 'shield', label: '权限' },
      { k: 'rules', ic: 'flag', label: '游戏规则' },
      pluginServer() ? { k: 'plugins', ic: 'puzzle', label: '插件', n: pl } : null,
      { k: 'backups', ic: 'save', label: '备份' },
      { k: 'settings', ic: 'settings', label: '设置' },
    ].filter(Boolean);
    return h('div.tabs.srv-tabs', { role: 'tablist', 'aria-label': '服务端的分页' }, list.map((x, i) => h('button', {
      class: `tab ${tab === x.k ? 'on' : ''}`, id: `srv-tab-${x.k}`, role: 'tab', 'aria-selected': String(tab === x.k), 'aria-controls': 'srv-panel', tabindex: tab === x.k ? '0' : '-1',
      onclick: () => goTab(x.k),
      onkeydown: (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        goTab(list[(i + (e.key === 'ArrowRight' ? 1 : list.length - 1)) % list.length].k, true);
      },
    }, icon(x.ic, 16), h('span', x.label), x.n != null ? h('span.srv-tab-n', String(x.n)) : null)));
  }

  function panel(st, on) {
    if (tab === 'players') return h('div.srv-players-layout', playersBox(st, on), connectBox(st), adminBox(st));
    if (tab === 'rules') return rulesBox(st);
    if (tab === 'plugins') return pluginsBox(st);
    if (tab === 'backups') return backupsBox(st, on);
    if (tab === 'perms') return A.serverPerms.panel(current, draw);
    if (tab === 'settings') return settingsBox(on);
    return h('div.srv-con-layout', consoleBox(st, on), h('div.srv-rail', quickBox(on)));
  }

  /** 开关：A.toggle 加上不能点、读屏名字 */
  function tog(on, fn, { disabled, label } = {}) {
    const el = A.toggle(on, fn);
    const input = el.querySelector('input');
    input.disabled = !!disabled;
    if (label) input.setAttribute('aria-label', label);
    return el;
  }

  // ── 备份与恢复页签（存在 aurora-backups/）──
  const BK_PART_LABEL = { worlds: '游戏世界', perms: '权限与名单', configs: '插件与核心配置', mods: 'Mod 与插件本体' };
  const BK_WORLD_KIND = { primary: '主世界', dimension: '维度', plugin: '多世界', other: '世界目录' };
  async function loadBackups(id) {
    srvBk.id = id;
    srvBk.loading = true;
    srvBk.error = '';
    try {
      const [ins, lst] = await Promise.all([api('servers:backupInspect', id), api('servers:backupList', id)]);
      if (srvBk.id !== id) return;
      srvBk.inspect = ins;
      srvBk.list = lst;
      if (!srvBk.pickWorlds) srvBk.pickWorlds = new Set((ins.worlds || []).map((w) => w.rel));
    } catch (e) {
      if (srvBk.id === id) srvBk.error = A.errText ? A.errText(e) : e.message;
    }
    if (srvBk.id === id) { srvBk.loading = false; draw(); }
  }
  function ensureBackups(id) {
    if (srvBk.id !== id && !srvBk.loading) setTimeout(() => loadBackups(id), 0);
  }
  async function createSrvBackup() {
    const parts = Object.entries(srvBk.parts).filter(([, on2]) => on2).map(([k]) => k);
    if (!parts.length) { A.toast({ level: 'warn', text: '至少勾一项要备份的内容' }); return; }
    const worlds = srvBk.pickWorlds ? [...srvBk.pickWorlds] : [];
    if (parts.includes('worlds') && srvBk.inspect && srvBk.inspect.worlds.length && !worlds.length) {
      A.toast({ level: 'warn', text: '勾了「游戏世界」但一个世界也没选' });
      return;
    }
    try {
      await api('servers:backupCreate', current, { parts, worlds, includeMapTiles: srvBk.includeTiles, note: srvBk.note.trim() });
      srvBk.note = '';
      A.toast({ level: 'ok', text: '已开始备份服务端，进度在任务中心', duration: 2800 });
    } catch (e) { A.errorToast('备份失败', e); }
  }
  async function exportLpSnap() {
    srvBk.exportingLp = true; draw();
    try {
      const r = await api('servers:backupLpExport', current);
      A.toast({ level: 'ok', text: `已导出权限快照 ${A.nm(r.name)}（${A.fmtBytes(r.size)}），停服备份时会一起打包` });
      await loadBackups(current);
    } catch (e) { A.errorToast('导出权限快照失败', e); }
    srvBk.exportingLp = false; draw();
  }
  async function restoreBackupModal(item) {
    const pickParts = new Set(item.parts || []);
    const pickWorlds = new Set((item.worlds || []).map((w) => w.rel));
    const body = h('div');
    const drawModal = () => {
      A.mount(body,
        h('div.faint.p2p-small', { style: { marginBottom: '10px' } }, '恢复前会先自动备份一次当前状态，防止误操作覆盖。'),
        h('div.srv-bk-opts', (item.parts || []).map((pk) => h('label.srv-check-row',
          h('input', { type: 'checkbox', checked: pickParts.has(pk), onchange: (e) => { if (e.target.checked) pickParts.add(pk); else pickParts.delete(pk); drawModal(); } }),
          h('span', BK_PART_LABEL[pk] || pk)))),
        pickParts.has('worlds') && (item.worlds || []).length ? h('div.srv-check-group',
          h('div.section-title', '要恢复哪些世界'),
          (item.worlds || []).map((w) => h('label.srv-check-row',
            h('input', { type: 'checkbox', checked: pickWorlds.has(w.rel), onchange: (e) => { if (e.target.checked) pickWorlds.add(w.rel); else pickWorlds.delete(w.rel); } }),
            h('span', { 'data-no-tr': '' }, w.name),
            h('span.badge', BK_WORLD_KIND[w.kind] || '世界')))) : null,
        (item.worldRegistries || []).length && pickParts.has('worlds') ? h('div.faint.p2p-small', { style: { marginTop: '6px' } }, `会同步恢复多世界配置文件：${item.worldRegistries.join('、')}`) : null);
    };
    drawModal();
    const ok = await new Promise((resolve) => A.modal({
      title: `恢复服务端备份：${A.nm(item.name)}`, size: 'md', icon: 'restore', body,
      actions: [{ label: '取消', value: null }, { label: '开始恢复', kind: 'primary', value: 'ok' }],
      onClose: (r) => resolve(r === 'ok'),
    }));
    if (!ok) return;
    if (!pickParts.size) { A.toast({ level: 'warn', text: '没有勾任何要恢复的内容' }); return; }
    try {
      await api('servers:backupRestore', current, item.file, { parts: [...pickParts], worlds: [...pickWorlds] });
      A.toast({ level: 'info', text: '正在恢复备份，进度在任务中心', duration: 3000 });
    } catch (e) { A.errorToast('恢复备份失败', e); }
  }
  async function deleteSrvBackup(item) {
    const ok = await A.dangerConfirm({ level: 2, title: '删除服务端备份', text: `确定要删除备份「${A.nm(item.name)}」吗？`, items: [{ icon: 'file', label: A.nm(item.name), sub: A.fmtBytes(item.size) }], note: '备份文件会永久删除（不影响当前正在运行或已有的世界数据）', noteLevel: 'warn' });
    if (!ok) return;
    try { await api('servers:backupRemove', current, item.file); A.toast({ level: 'ok', text: '已删除' }); loadBackups(current); } catch (e) { A.errorToast('删除失败', e); }
  }
  function backupsBox(st, on) {
    ensureBackups(current);
    const ins = srvBk.id === current ? srvBk.inspect : null;
    const list = srvBk.id === current ? (srvBk.list || []) : [];
    const tileBytes = ins ? (ins.configs.mapTiles || []).reduce((s, t) => s + t.size, 0) : 0;
    const permsMeta = ins && ins.perms;
    const lpSnapCount = permsMeta && permsMeta.luckperms ? permsMeta.luckperms.snapshots.length : 0;
    const backupDirOpen = async () => { try { await api('shell:open', `${detail.dir}\\aurora-backups`); } catch { openServerDir(current); } };
    const ab = {
      onStop: !!(detail && detail.autoBackup && detail.autoBackup.onStop),
      intervalMin: (detail && detail.autoBackup && Number(detail.autoBackup.intervalMin)) || 0,
      parts: (detail && detail.autoBackup && Array.isArray(detail.autoBackup.parts) && detail.autoBackup.parts.length) ? detail.autoBackup.parts : ['worlds', 'perms', 'configs'],
      includeMapTiles: !!(detail && detail.autoBackup && detail.autoBackup.includeMapTiles),
    };
    const saveAb = async (patch) => {
      const next = { ...ab, ...patch };
      try {
        detail = await api('servers:setMeta', current, { autoBackup: next });
        draw();
      } catch (e) { A.errorToast('保存自动备份设置失败', e); }
    };
    const toggleAbPart = (key, checked) => {
      const set = new Set(ab.parts);
      if (checked) set.add(key); else set.delete(key);
      if (!set.size) { A.toast({ level: 'warn', text: '自动备份至少保留一项内容' }); draw(); return; }
      saveAb({ parts: [...set] });
    };

    return h('div.srv-bk-layout',
      h('section.card.srv-bk-create',
        cardHead('save', '备份与恢复', {
          sub: '备份文件保存在这个服务端的 aurora-backups 文件夹里（导出云服务器包时会自动跳过，不会重复打包）',
          tools: [
            h('button.btn.sm.ghost', { onclick: backupDirOpen }, icon('folder', 14), '打开备份目录'),
            h('button.btn.sm.icon.ghost', { disabled: srvBk.loading, onclick: () => loadBackups(current), 'aria-label': '刷新备份状态', 'data-tip': '刷新' }, icon('refresh', 14)),
          ],
        }),
        on ? A.alert({ level: 'warn', compact: true, text: '服务端正在运行：为防世界或权限数据库损坏，请先停服再创建或恢复备份。' }) : null,
        srvBk.loading && !ins ? h('div.srv-empty-note', h('span.spinner.xs'), h('span', '正在扫描世界、权限和插件配置…'))
          : srvBk.error ? emptyNote('alert', `读取失败：${srvBk.error}`)
            : ins ? h('div.srv-bk-form',
              h('div.srv-bk-checks',
                h('label.srv-check-row',
                  h('input', { type: 'checkbox', checked: srvBk.parts.worlds, onchange: (e) => { srvBk.parts.worlds = e.target.checked; draw(); } }),
                  h('div.srv-bk-cbody',
                    h('div.srv-check-name', `游戏世界（${ins.worlds.length} 个）${ins.registries.length ? ' · 含多世界配置' : ''}`),
                    ins.worlds.length ? h('div.srv-bk-worlds', ins.worlds.map((w) => h('label.srv-bk-wchip',
                      h('input', { type: 'checkbox', disabled: !srvBk.parts.worlds, checked: srvBk.pickWorlds && srvBk.pickWorlds.has(w.rel), onchange: (e) => { if (!srvBk.pickWorlds) srvBk.pickWorlds = new Set(); if (e.target.checked) srvBk.pickWorlds.add(w.rel); else srvBk.pickWorlds.delete(w.rel); } }),
                      h('span', { 'data-no-tr': '' }, w.rel),
                      h('span.badge', BK_WORLD_KIND[w.kind] || '世界'),
                      h('span.faint', A.fmtBytes(w.size))))) : h('div.faint.p2p-small', '还没生成世界'))),
                h('label.srv-check-row',
                  h('input', { type: 'checkbox', checked: srvBk.parts.perms, onchange: (e) => { srvBk.parts.perms = e.target.checked; draw(); } }),
                  h('div.srv-bk-cbody',
                    h('div.srv-check-name', '权限组与玩家名单'),
                    h('div.faint.p2p-small', `${permsMeta && permsMeta.detectedPlugin ? `检测到 ${permsMeta.detectedPlugin}${permsMeta.luckperms && permsMeta.luckperms.present ? `（${permsMeta.luckperms.storage === 'external' ? `外置库 ${permsMeta.luckperms.method}` : `本地 ${permsMeta.luckperms.method}`}）` : ''}` : '基础名单（ops / whitelist / banned）'}${lpSnapCount ? ` · 已有 ${lpSnapCount} 份 /lp export 快照` : ''}`))),
                permsMeta && permsMeta.hasExternalDb ? A.alert({
                  level: 'warn', compact: true,
                  text: `LuckPerms 正在使用外置数据库（${permsMeta.luckperms.method}），直接打包文件夹不含数据库里的权限表；建议先在开服时导出一次权限快照后再停服备份。`,
                  actions: [h('button.btn.sm', { disabled: !on || !st.ready || srvBk.exportingLp, onclick: exportLpSnap }, icon('download', 14), srvBk.exportingLp ? '正在导出…' : '导出 LuckPerms 快照（/lp export）')],
                }) : null,
                h('label.srv-check-row',
                  h('input', { type: 'checkbox', checked: srvBk.parts.configs, onchange: (e) => { srvBk.parts.configs = e.target.checked; draw(); } }),
                  h('div.srv-bk-cbody',
                    h('div.srv-check-name', '插件与服务端核心配置'),
                    h('div.faint.p2p-small', `包含 server.properties、各类核心配置和 ${ins.configs.pluginDirs.length} 个插件配置文件夹（不含 .jar）`))),
                tileBytes > 0 ? h('label.srv-check-row.srv-bk-sub',
                  h('input', { type: 'checkbox', disabled: !srvBk.parts.configs, checked: srvBk.includeTiles, onchange: (e) => { srvBk.includeTiles = e.target.checked; draw(); } }),
                  h('div.srv-bk-cbody', h('div', `包含网页地图渲染瓦片缓存（${A.fmtBytes(tileBytes)}，通常可重生成，默认排除）`))) : null,
                ins.configs.hasMods ? h('label.srv-check-row',
                  h('input', { type: 'checkbox', checked: srvBk.parts.mods, onchange: (e) => { srvBk.parts.mods = e.target.checked; draw(); } }),
                  h('div.srv-bk-cbody', h('div.srv-check-name', 'Mod 与插件本体（.jar）'), h('div.faint.p2p-small', '一并保留当前使用的 Mod 与插件包，整服回退更省事'))) : null),
              h('div.row.wrap.gap-s', { style: { marginTop: '10px', alignItems: 'center' } },
                h('input.input.srv-bk-note', { value: srvBk.note, 'data-fk': 'srv-bk-note', placeholder: '备注（可选，例如 装新插件前）', oninput: (e) => { srvBk.note = e.target.value; } }),
                h('button.btn.primary', { disabled: on, onclick: createSrvBackup }, icon('save', 16), '立即备份'))) : null),
      h('section.card.srv-bk-auto',
        cardHead('clock', '自动备份设置', { sub: '同步 Mod 与恢复前的撤销备份始终自动生成；下方可按需开启停服后与运行期间定时自动备份' }),
        h('div.srv-bk-auto-grid',
          h('div.srv-bk-auto-row',
            h('div', h('b', '每次正常停服后自动备份'), h('div.faint.p2p-small', '点击「停服」或执行 /stop 安全退出后，自动按下方所选范围留一份备份')),
            tog(ab.onStop, (v) => saveAb({ onStop: v }), { label: '每次正常停服后自动备份' })),
          h('div.srv-bk-auto-row',
            h('div', h('b', '运行期间定时自动备份'), h('div.faint.p2p-small', '定时备份前会自动执行 save-off / save-all flush，打包完成后自动恢复 save-on；按天备份会在开服时对照上次备份时间，到期自动补备')),
            A.select({
              options: [
                { value: 0, label: '关闭定时备份' },
                { value: 30, label: '每 30 分钟' },
                { value: 60, label: '每 1 小时' },
                { value: 120, label: '每 2 小时' },
                { value: 360, label: '每 6 小时' },
                { value: 720, label: '每 12 小时' },
                { value: 1440, label: '每 1 天' },
                { value: 2880, label: '每 2 天' },
                { value: 4320, label: '每 3 天' },
                { value: 7200, label: '每 5 天' },
                { value: 10080, label: '每 7 天' },
                { value: 20160, label: '每 14 天' },
                { value: 43200, label: '每 30 天' },
              ],
              value: ab.intervalMin,
              width: 170,
              onChange: (v) => saveAb({ intervalMin: Number(v) || 0 }),
            })),
          h('div.srv-bk-auto-scope',
            h('span.faint.p2p-small', '自动备份内容范围：'),
            h('label.srv-bk-wchip', h('input', { type: 'checkbox', checked: ab.parts.includes('worlds'), onchange: (e) => toggleAbPart('worlds', e.target.checked) }), '游戏世界'),
            h('label.srv-bk-wchip', h('input', { type: 'checkbox', checked: ab.parts.includes('perms'), onchange: (e) => toggleAbPart('perms', e.target.checked) }), '权限与名单'),
            h('label.srv-bk-wchip', h('input', { type: 'checkbox', checked: ab.parts.includes('configs'), onchange: (e) => toggleAbPart('configs', e.target.checked) }), '插件与核心配置'),
            h('label.srv-bk-wchip', h('input', { type: 'checkbox', checked: ab.parts.includes('mods'), onchange: (e) => toggleAbPart('mods', e.target.checked) }), 'Mod 与插件本体（.jar）'),
            ab.parts.includes('configs') && tileBytes > 0
              ? h('label.srv-bk-wchip', h('input', { type: 'checkbox', checked: ab.includeMapTiles, onchange: (e) => saveAb({ includeMapTiles: e.target.checked }) }), '含网页地图渲染瓦片缓存')
              : null))),
      h('section.card.srv-bk-history',
        cardHead('history', '已有备份', { sub: list.length ? `共 ${list.length} 份 · 在「设置 → 数据与备份」可设服务端自动备份保留份数与总空间上限` : '还没有服务端完整备份' }),
        list.length ? h('div.srv-bk-items', list.map((b) => h('div.srv-bk-item',
          h('div.srv-bk-imain',
            h('div.row.gap-s.wrap',
              h('b', { 'data-no-tr': '' }, b.name),
              h('span.badge', b.auto ? `自动·${b.auto}` : '手动'),
              ...(b.parts || []).map((pk) => h('span.badge.info', BK_PART_LABEL[pk] || pk)),
              b.legacy ? h('span.badge', '旧版世界备份') : null,
              b.broken ? h('span.badge.crit', '损坏') : null),
            h('div.faint.p2p-small', { style: { marginTop: '3px' } }, `${A.fmtDate(b.createdAt)} · ${A.fmtBytes(b.size)}${b.worlds && b.worlds.length ? ` · 世界：${b.worlds.map((w) => w.name).join('、')}` : ''}${b.note ? ` · ${b.note}` : ''}`)),
          h('div.row.gap-s',
            h('button.btn.sm.primary', { disabled: on || b.broken, onclick: () => restoreBackupModal(b) }, '恢复…'),
            h('button.btn.sm.ghost', { onclick: () => deleteSrvBackup(b) }, icon('trash', 14), '删除')))))
          : emptyNote('save', '点击上方「立即备份」留下一份可随时回滚的存档与配置快照')));
  }

  // ── 游戏规则：开着时问服务端，没开时读世界存档；服务端开 / 停一次就重新读 ──
  let rules = { key: '', data: null, loading: false, error: '' };
  const stateKey = (st) => `${current}|${st.state === 'running' ? 'run' : st.state === 'stopped' || st.state === 'crashed' ? 'off' : 'busy'}`;
  async function loadRules(key) {
    rules = { key, data: rules.key.split('|')[0] === current ? rules.data : null, loading: true, error: '' };
    try { const d = await api('servers:gamerules', current); if (rules.key === key) rules = { key, data: d, loading: false, error: '' }; } catch (e) { if (rules.key === key) rules = { key, data: null, loading: false, error: A.errText ? A.errText(e) : e.message }; }
    draw();
  }
  function ensureRules(st) {
    const key = stateKey(st);
    if (!key.endsWith('busy') && rules.key !== key && !rules.loading) setTimeout(() => loadRules(key), 0);
  }
  function rulesBox(st) {
    const key = stateKey(st);
    const d = rules.data;
    const src = !d || d.source === 'none' ? '' : d.source === 'running' ? '从开着的服务端读的，改了马上生效' : '从世界存档读的：没开服时改，下次开服生效';
    const busy = st.state === 'starting' || st.state === 'stopping';
    return h('section.card.srv-rules',
      cardHead('flag', '游戏规则', { sub: src, tools: [h('button.btn.sm.icon.ghost', { disabled: rules.loading || busy, onclick: () => loadRules(key), 'aria-label': '重新读游戏规则', 'data-tip': '重新读一次' }, icon('refresh', 14))] }),
      rules.loading && !d ? h('div.srv-empty-note', h('span.spinner.xs'), h('span', '正在读…')) : null,
      rules.error ? emptyNote('alert', `没读出来：${rules.error}`) : null,
      d && d.source === 'none' ? emptyNote('flag', '世界还没生成：开一次服以后才能看和改') : null,
      d && d.source !== 'none' ? h('div.srv-rule-list', d.rules.map((r) => h('div', { class: `srv-rule ${r.name ? '' : 'na'}` },
        h('div.srv-rule-text', h('div.srv-rule-name', r.label), h('div.srv-rule-desc', r.name ? r.desc : '这个版本没有这条规则'),
          r.name ? h('code.srv-rule-key', { 'data-no-tr': '' }, r.name) : null),
        r.name ? tog(r.value === 'true', async (v) => {
          try { rules.data = await api('servers:setGamerule', current, r.key, v); A.toast({ level: 'ok', text: `「${r.label}」${v ? '打开' : '关掉'}了${d.source === 'level' ? '，下次开服生效' : ''}`, duration: 2200 }); } catch (e) { A.errorToast('改不了', e); }
          draw();
        }, { disabled: busy || rules.loading, label: r.label }) : h('span.faint.p2p-small', '—')))) : null);
  }

  function eulaBox() {
    return h('div.card.srv-eula',
      h('div.srv-eula-text', h('div.p2p-title', '开服前要同意 Minecraft 最终用户许可协议（EULA）'),
        h('div.faint.p2p-small', '这是 Mojang 的规定：开服的人要自己阅读并同意。启动器不会替你同意。')),
      h('div.srv-eula-acts',
        h('label.row', { style: { gap: '8px' } }, h('input', { type: 'checkbox', checked: eulaTick, onchange: (e) => { eulaTick = e.target.checked; draw(); } }), '我已阅读并同意 Minecraft EULA'),
        h('button.btn.sm', { 'data-net': '', onclick: () => api('shell:external', 'https://aka.ms/MinecraftEULA') }, icon('external', 14), '看 EULA 原文'),
        h('button.btn.primary.sm', { disabled: !eulaTick, onclick: async () => { try { detail = await api('servers:acceptEula', current, true); eulaTick = false; draw(); } catch (e) { A.errorToast('没能保存', e); } } }, '保存')));
  }

  function crashBox(st) {
    const reasons = st.crash.reasons || [];
    const hasLoaderVer = reasons.some((r) => r.code === 'loader-ver') && detail && detail.fromProfile;
    return h('div.card.p2p-error', { role: 'alert' },
      h('div.row', icon('alertCircle', 18), h('div', { style: { flex: 1, minWidth: 0 } },
        h('div.p2p-title', `服务端崩溃了（退出代码 ${st.exitCode}）`),
        reasons.length ? reasons.map((r) => h('div.srv-reason', h('div', r.reason, r.mod ? h('span.faint', ` · 可疑：${r.mod}`) : null), h('div.faint', `办法：${r.fix}`)))
          : h('div.faint', '没认出原因：看看控制台最后几行，或者在日志中心里打开这一局的完整日志'),
        h('div.row.wrap', { style: { gap: '8px', marginTop: '8px' } },
          hasLoaderVer ? h('button.btn.sm.primary', { onclick: () => A.go('mods', { versionId: detail.fromProfile, downgradeServer: current }) }, icon('history', 14), '去配置降级冲突 Mod') : null,
          h('button.btn.sm' + (hasLoaderVer ? '' : '.primary'), { onclick: () => troubleshoot() }, icon('wrench', 14), '一键排查'),
          h('button.btn.sm', { onclick: () => A.go('logs') }, icon('scroll', 14), '在日志中心看完整日志'),
          st.crash.reportPath ? h('button.btn.sm', { onclick: () => api('shell:showItem', st.crash.reportPath) }, icon('folder', 14), '打开崩溃报告') : null))));
  }

  function syncBox(on) {
    if (!sync) return null;
    if (sync.missingProfile) return h('div.alert.info.p2p-alert', icon('info', 16), h('div', `对应的游戏配置「${A.nm(detail.fromProfile)}」已经不在了，Mod 不会再同步`));
    if (!sync.changed) return null;
    const parts = [];
    if (sync.add.length) parts.push(`新增 ${sync.add.length} 个`);
    if (sync.update.length) parts.push(`更新 ${sync.update.length} 个`);
    if (sync.remove.length) parts.push(`去掉 ${sync.remove.length} 个`);
    return h('div.alert.warn.p2p-alert', icon('refresh', 16), h('div', { style: { flex: 1, minWidth: 0 } },
      h('div', `对应的游戏配置「${A.nm(detail.fromProfile)}」的 Mod 变了（${parts.join('、')}）。服务端和客户端的 Mod 对不上，朋友会进不来。`),
      h('div.faint.p2p-small', on ? '先停服才能同步。' : '同步前会先自动备份世界；换下来的 Mod 挪进 aurora-backups 文件夹，不会删掉。')),
    h('div.row', { style: { gap: '6px', flexShrink: 0 } }, h('button.btn.sm', { onclick: () => checkServerMods() }, '检查 Mod'), h('button.btn.sm', { disabled: on, onclick: () => doSync() }, '同步到服务端')));
  }

  // ── 玩家页签：在线玩家、朋友怎么进来、管理员和封禁 ──

  /** 朋友怎么进来：本机、局域网地址（复制），「测试连接」用对应的游戏配置启动并直接进来，「开房间」给不在一起的朋友 */
  function connectBox(st) {
    const on = st.state === 'running' || st.state === 'starting';
    const list = on ? addrList(st) : [];
    return h('section.card.srv-addr.srv-pl-connect',
      cardHead('link', '朋友怎么进来'),
      on ? h('div.srv-addr-list', list.map((a) => h('div.srv-addr-item', h('span.srv-addr-kind', a.kind === 'local' ? '这台电脑' : '同一个局域网'), h('code', { 'data-no-tr': '' }, a.address),
        h('button.btn.sm.icon.ghost', { onclick: () => A.copy(a.address), 'aria-label': `复制地址 ${a.address}` }, icon('copy', 14)))))
        : emptyNote('link', '开服后这里显示地址：同一个局域网的朋友直接用'),
      h('div.srv-addr-acts',
        canTestConnect() ? h('button.btn.sm', { disabled: st.state !== 'running', onclick: () => testConnect(st), 'data-tip': `用「${A.nm(detail.fromProfile)}」启动游戏，直接进这个服务端` }, icon('play', 14), '测试连接') : null,
        h('button.btn.sm', { disabled: st.state !== 'running', 'data-net': '', onclick: () => hostRoom(st), 'data-tip': '不用公网 IP：开一个联机房间，朋友在「一键联机」的「加入朋友的房间」里填房间码' }, icon('globe', 14), '开房间')),
      h('div.srv-foot-note', '同一个局域网的朋友用上面的地址；不在一起的朋友点「开房间」，让他们用房间码进来'),
      on ? h('div.srv-foot-note', '第一次开服时 Windows 可能会问「是否允许 Java 访问网络」：选「允许」，不然局域网里的朋友连不进来（这台电脑自己连不受影响）') : null);
  }

  // 装了 Mod 的配置转成的插件服：用那个配置进不去，不给「测试连接」
  function canTestConnect() {
    if (!detail.fromProfile) return false;
    const v = state.installed.find((x) => x.id === detail.fromProfile);
    return !(v && v.loader && v.loader.type && types[detail.type] && !types[detail.type].mods);
  }

  async function testConnect(st) {
    if (!detail.fromProfile) return;
    A.launch(detail.fromProfile, { join: `127.0.0.1:${st.port}`, again: true });
  }

  async function queryTps() {
    tpsBusy = true; draw();
    try { const r = await api('servers:tps', current); A.toast({ level: r.value >= 18 ? 'ok' : 'warn', text: `TPS ${r.value}${r.value >= 18 ? '：跑得很顺' : '：有点卡（满的是 20）'}`, duration: 3000 }); } catch (e) { A.errorToast('没查到 TPS', e); }
    tpsBusy = false;
    await refresh();
  }

  // ── 控制台页签：控制台（高度跟着窗口变）+ 右边的常用命令（窄窗口挪到下面） ──
  const TAG_RE = /(\[[^\]\r\n]{1,40}(?:\/|\s)(?:INFO|WARN|WARNING|ERROR|FATAL|DEBUG|TRACE|SEVERE)\]|\[(?:INFO|WARN|WARNING|ERROR|FATAL|DEBUG|TRACE|SEVERE)\])/;
  const TAG_MAP = { WARNING: 'WARN', SEVERE: 'ERROR' };
  function srvLineLevel(l) {
    const lv = String((l && l.level) || '');
    if (['INFO', 'WARN', 'ERROR', 'FATAL', 'DEBUG', 'TRACE', 'aurora', 'cmd'].includes(lv)) return lv;
    const t = String((l && l.text) || '');
    if (/^> /.test(t)) return 'cmd';
    if (/^\[Aurora\]/.test(t)) return lv === 'error' ? 'ERROR' : /警告|无法|失败/.test(t) ? 'WARN' : 'aurora';
    const m = /\/(INFO|WARN|ERROR|FATAL|DEBUG|TRACE)\]|(?:\[\d{1,2}:\d{2}:\d{2}(?:\.\d+)?\s+|\[)(INFO|WARN|WARNING|ERROR|FATAL|DEBUG|TRACE|SEVERE)\]/.exec(t);
    if (m) { const k = m[1] || m[2]; return TAG_MAP[k] || k; }
    if (lv === 'error' || /^\s+at |^Caused by:|^\s+\.\.\. \d+ more|\w*(?:Exception|Error):|^Cannot run server\b/.test(t)) return 'ERROR';
    return 'INFO';
  }
  function highlightNodes(text, q) {
    if (!q) return [text];
    const lower = text.toLowerCase();
    const out = [];
    let i = 0;
    let idx;
    while ((idx = lower.indexOf(q, i)) >= 0) {
      if (idx > i) out.push(text.slice(i, idx));
      out.push(h('mark', text.slice(idx, idx + q.length)));
      i = idx + q.length;
    }
    if (i < text.length) out.push(text.slice(i));
    return out;
  }
  function lineEl(l, q = consoleQuery.trim().toLowerCase()) {
    const text = String((l && l.text) || '');
    const lv = srvLineLevel(l);
    const done = lv === 'INFO' && /Done \([\d.,]+s\)!/.test(text);
    const cls = `srv-line ${lv}${done ? ' ok' : ''}`;
    const m = TAG_RE.exec(text);
    if (!m || ['cmd', 'aurora'].includes(lv)) return h('div', { class: cls }, ...highlightNodes(text, q));
    return h('div', { class: cls },
      ...highlightNodes(text.slice(0, m.index), q),
      h('span.srv-tag', ...highlightNodes(m[1], q)),
      ...highlightNodes(text.slice(m.index + m[1].length), q));
  }

  function filteredConsoleLines(L) {
    const q = consoleQuery.trim().toLowerCase();
    return q ? L.lines.filter((l) => String((l && l.text) || '').toLowerCase().includes(q)) : L.lines;
  }

  function updateConsoleEmpty(totalCount, shownCount, on) {
    if (!consoleEl || !consoleEl.parentElement) return;
    const isEmpty = shownCount === 0;
    consoleEl.parentElement.classList.toggle('is-empty', isEmpty);
    if (!consoleEmptyEl) return;
    if (totalCount > 0 && isEmpty && consoleQuery.trim()) {
      A.mount(consoleEmptyEl, icon('search', 18), h('span', '没有匹配的日志'));
    } else if (isEmpty) {
      A.mount(consoleEmptyEl, icon('terminal', 20), h('span', on ? '等服务端输出…' : '服务端还没开。开服后这里会显示控制台输出'));
    }
  }

  function renderConsoleSelBar() {
    if (consoleMultiBtn) {
      consoleMultiBtn.classList.toggle('primary', consoleMulti);
      consoleMultiBtn.setAttribute('aria-pressed', String(consoleMulti));
    }
    if (!consoleSelBarEl) return;
    A.mount(consoleSelBarEl, consoleCtrl ? A.logBlocks.selectionBar(consoleCtrl, {
      getExportName: () => `${String(current || 'server').replace(/[\\/:*?"<>|]/g, '_')}-console-selected.log`,
      onExit: () => { consoleMulti = false; renderConsoleSelBar(); },
    }) : null);
  }

  function renderConsoleBody() {
    if (!consoleCtrl || !consoleEl) return;
    const L = logs.get(current) || { lines: [], seq: 0 };
    const shown = filteredConsoleLines(L);
    consoleCtrl.setLines(shown.slice(-3000));
    const on = isOn(statusOf(detail));
    updateConsoleEmpty(L.lines.length, shown.length, on);
    renderConsoleSelBar();
    if (follow) consoleEl.scrollTop = consoleEl.scrollHeight;
  }

  function consoleBox(st, on) {
    const L = logs.get(current) || { lines: [], seq: 0 };
    consoleEl = h('div.srv-console', { role: 'log', 'aria-live': 'off', 'aria-label': '服务端控制台输出', 'data-no-tr': '', tabindex: '0', onscroll: (e) => { const el = e.target; follow = el.scrollTop + el.clientHeight >= el.scrollHeight - 30; } });
    consoleSelBarEl = h('div.srv-con-selbar');
    consoleMultiBtn = h('button', {
      type: 'button',
      class: `btn sm${consoleMulti ? ' primary' : ''}`,
      'aria-pressed': String(consoleMulti),
      'data-tip': '勾选多条日志块后批量复制、翻译或导出',
      onclick: () => {
        if (!consoleCtrl) return;
        consoleMulti = !consoleCtrl.isMulti();
        consoleCtrl.setMulti(consoleMulti);
        renderConsoleSelBar();
      },
    }, icon('check', 14), '多选');
    consoleCtrl = A.logBlocks.create({
      container: consoleEl,
      title: '控制台日志翻译',
      renderLine: (l) => lineEl(l, consoleQuery.trim().toLowerCase()),
      onChange: renderConsoleSelBar,
    });
    consoleCtrl.setMulti(consoleMulti);
    const shown = filteredConsoleLines(L);
    consoleCtrl.setLines(shown.slice(-3000));
    renderConsoleSelBar();
    consoleEmptyEl = h('div.srv-console-empty', icon('terminal', 20), h('span', on ? '等服务端输出…' : '服务端还没开。开服后这里会显示控制台输出'));
    const wrap = h('div', { class: `srv-console-wrap ${shown.length ? '' : 'is-empty'}` }, consoleEl, consoleEmptyEl);
    updateConsoleEmpty(L.lines.length, shown.length, on);
    const searchInput = h('input.input.sm.srv-con-search', {
      value: consoleQuery,
      'data-fk': 'srv-con-search',
      placeholder: '搜索日志…',
      'aria-label': '搜索控制台日志',
      spellcheck: 'false',
      oninput: A.debounce((e) => { consoleQuery = e.target.value; renderConsoleBody(); }, 180),
    });
    const input = h('input.input', { value: cmdText, 'data-fk': 'cmd', placeholder: on ? '输入命令（不用写 /），回车发送' : '开服后才能发命令', disabled: !on, 'aria-label': '控制台命令', spellcheck: 'false',
      oninput: (e) => { cmdText = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') send(cmdText); } });
    const consoleTrBtn = A.logBlocks.translateButton(consoleCtrl, {
      title: '控制台日志翻译',
      onMultiOpen: () => { consoleMulti = true; renderConsoleSelBar(); },
    });
    return h('section.card.srv-console-card',
      cardHead('terminal', '服务端输出', { cls: 'srv-console-head', tools: [
        searchInput,
        h('button.btn.sm', { onclick: () => { big = !big; draw(); }, 'aria-pressed': String(big), 'data-tip': big ? '缩回去' : '放大控制台' }, icon(big ? 'shrink' : 'square', 14), big ? '缩小' : '放大'),
        h('button.btn.sm', { onclick: () => A.copy(filteredConsoleLines(logs.get(current) || L).map((l) => l.text).join('\n')) }, icon('copy', 14), '复制日志'),
        consoleMultiBtn,
        consoleTrBtn] }),
      consoleSelBarEl,
      wrap,
      h('div.srv-cmd', h('span.srv-cmd-slash', '/'), input, h('button.btn.primary', { disabled: !on, onclick: () => send(cmdText) }, '发送')));
  }

  /** 控制台收到新的行：只往下加，不整页重画（输入框与搜索框都不丢焦点） */
  function appendLines(lines) {
    if (!lines.length || !consoleCtrl) return;
    const q = consoleQuery.trim().toLowerCase();
    const matched = q ? lines.filter((l) => String((l && l.text) || '').toLowerCase().includes(q)) : lines;
    if (!matched.length) return;
    consoleCtrl.append(matched, 3000);
    const L = logs.get(current) || { lines: [], seq: 0 };
    updateConsoleEmpty(L.lines.length, filteredConsoleLines(L).length, true);
    if (follow) consoleEl.scrollTop = consoleEl.scrollHeight;
  }

  const GROUPS = [['server', '服务器'], ['rule', '游戏规则'], ['player', '玩家']];
  function quickBox(on) {
    const d = plugins.data;
    const withCmds = pluginServer() && d && d.plugins ? d.plugins.filter((p) => p.enabled && p.commands && p.commands.length) : [];
    const item = (label, tip, copy, onSend, noTr) => h('div.srv-quick-item',
      h('button.btn.sm.srv-qbtn', { disabled: !on, onclick: onSend, 'data-tip': tip, 'data-no-tr': noTr ? '' : null }, h('span.srv-qlabel', label)),
      h('button.btn.sm.icon.srv-qcopy', { onclick: () => A.copy(copy), 'aria-label': `复制命令：${tip}`, 'data-tip': `复制 ${tip}` }, icon('copy', 14)));
    return h('section.card.srv-quick-card',
      cardHead('list', '常用命令', { sub: on ? '点名字发送，点复制按钮复制' : '开服后才能发送，现在可以复制' }),
      h('div.srv-quick-body',
        GROUPS.map(([g, title]) => h('div.srv-qgroup', h('div.srv-qgroup-title', title),
          h('div.srv-quick-list', COMMANDS.filter((c) => c.group === g).map((c) => item(c.label, `/${shownCmd(c)}`, `/${shownCmd(c).replace(/\{(\w+)\}/g, '')}`.replace(/\s+$/, ''), () => quick(c)))))),
        withCmds.length ? h('div.srv-plugin-cmds', withCmds.map((p) => h('div.srv-qgroup',
          h('div.srv-qgroup-title', '插件：', h('span', { 'data-no-tr': '' }, p.name)),
          h('div.srv-quick-list', p.commands.map((c) => {
            const usage = c.usage && c.usage.startsWith('/') ? c.usage.slice(1) : c.name;
            return item(`/${c.name}`, c.description ? `/${usage} · ${c.description}` : `/${usage}`, `/${usage}`, () => pluginCmd(c, usage, /[<[]/.test(usage)), true);
          }))))) : null));
  }

  function playersBox(st, on) {
    const ps = st.players || [];
    return h('section.card.srv-pl-online',
      cardHead('users', '在线玩家', { sub: on ? `${ps.length} 人在线` : '' }),
      ps.length ? h('div.srv-foot-note.srv-pl-hint', '左键或右键点玩家：设为管理员、踢出、封禁') : null,
      ps.length ? h('div.p2p-members', ps.map((p) => {
        const isOp = !!(admin.data && admin.data.ops.some((o) => o.name.toLowerCase() === p.toLowerCase()));
        const open = (e) => { e.preventDefault(); playerMenu(e.currentTarget, p, st); };
        return h('div.p2p-member.srv-player', { tabindex: 0, role: 'button', 'aria-haspopup': 'menu', 'aria-label': `${p} 的操作`, onclick: open, oncontextmenu: open, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') open(e); } },
          h('span.p2p-dot'), h('span.p2p-mname', { 'data-no-tr': '' }, p), isOp ? h('span.badge', '管理员') : null, icon('more', 14));
      }))
        : emptyNote('users', on ? '还没有人进来' : '开服后显示'));
  }

  // ── 插件服：装了哪些插件、它们的命令、说明、配置文件、更新与删除、百科链接、点了才翻译 ──
  let plugins = { key: '', data: null, loading: false };
  let pluginUpd = { id: '', map: new Map(), checking: false, updating: false };
  const translated = new Map(); // 插件名 → 翻译好的介绍
  const iconEnriched = new Set(); // 已尝试按 SHA-1 补图标的服务端 ID
  const pluginServer = () => !!(detail && types && types[detail.type] && types[detail.type].plugins);
  async function loadPlugins(key) {
    const targetId = current;
    plugins = { key, data: plugins.key.split('|')[0] === targetId ? plugins.data : null, loading: true };
    try {
      const d = await api('servers:plugins', targetId);
      if (plugins.key === key) {
        plugins = { key, data: d, loading: false };
        if (d && Array.isArray(d.plugins) && d.plugins.some((p) => !p.icon) && !iconEnriched.has(targetId)) {
          iconEnriched.add(targetId);
          api('servers:pluginIcons', targetId).then((r) => {
            if (r && r.updated > 0 && current === targetId) loadPlugins(key);
          }).catch(() => { /* pitfall-ok：补全插件图标失败不影响插件列表展示 */ });
        }
      }
    } catch (e) { if (plugins.key === key) plugins = { key, data: { supported: true, plugins: [], issues: [], error: e.message }, loading: false }; }
    draw();
  }
  async function checkPluginUpdates() {
    if (!current || pluginUpd.checking) return;
    const my = current;
    pluginUpd = { ...pluginUpd, id: my, checking: true };
    draw();
    A.toast({ level: 'info', text: '正在检查插件更新…', duration: 2500 });
    try {
      const r = await api('servers:pluginCheckUpdates', my);
      if (current !== my) return;
      pluginUpd = { id: my, map: new Map((r.updates || []).map((u) => [u.file, u])), checking: false, updating: false };
      if (r.updates && r.updates.length) A.toast({ level: 'info', text: `有 ${r.updates.length} 个插件可以更新` });
      else if (r.checked > 0) A.toast({ level: 'ok', text: `已检查 ${r.checked} 个插件，都是当前游戏版本的最新版` });
      else A.toast({ level: 'info', text: '没有识别到可在线检查更新的插件（自定义或未上传平台的插件请到官网查看）', duration: 4000 });
    } catch (e) {
      if (current === my) pluginUpd = { ...pluginUpd, checking: false };
      A.errorToast('检查插件更新失败', e);
    }
    draw();
  }
  async function updatePlugins(files, st) {
    if (isOn(st)) { A.toast({ level: 'warn', text: '服务端正在运行，请先停服再更新插件' }); return; }
    if (!files || !files.length || pluginUpd.updating) return;
    const my = current;
    pluginUpd = { ...pluginUpd, updating: true };
    draw();
    try {
      await api('servers:pluginUpdate', my, files);
      if (current === my) {
        const next = new Map(pluginUpd.map);
        for (const f of files) next.delete(f);
        pluginUpd = { ...pluginUpd, map: next, updating: false };
        await loadPlugins(stateKey(st));
        return;
      }
    } catch (e) {
      if (current === my) pluginUpd = { ...pluginUpd, updating: false };
      A.errorToast('插件更新失败', e);
    }
    draw();
  }
  async function removePlugin(p, st, permanent = false) {
    if (isOn(st)) { A.toast({ level: 'warn', text: '服务端正在运行，请先停服再删除插件' }); return; }
    const list = (plugins.data && plugins.data.plugins) || [];
    const dependents = list.filter((x) => x.enabled && x.file !== p.file && (x.depend || []).some((d) => String(d).toLowerCase() === String(p.name || '').toLowerCase())).map((x) => x.name);
    if (!permanent) {
      const items = [{ icon: 'file', label: A.nm(p.file), sub: p.size ? A.fmtBytes(p.size) : (p.version || '') }];
      if (p.config && p.config.exists) items.push({ icon: 'folder', label: `配置文件夹（${A.nm(p.config.dir)}）`, sub: '将保留，不会被删除', keep: true });
      const ok = await A.dangerConfirm({
        level: 3,
        title: '删除插件',
        text: `确定要删除插件「${A.nm(p.name)}」吗？`,
        confirmName: p.name,
        items,
        note: dependents.length ? `${dependents.join('、')} 依赖这个插件，删掉后那些插件将无法加载；${A.t('danger.trashNote')}` : A.t('danger.trashNote'),
        noteLevel: dependents.length ? 'warn' : 'info',
        okText: '删除',
      });
      if (!ok) return;
    }
    try {
      await api('servers:pluginRemove', current, p.file, { permanent });
      if (pluginUpd.map.has(p.file)) {
        const next = new Map(pluginUpd.map);
        next.delete(p.file);
        pluginUpd = { ...pluginUpd, map: next };
      }
      A.toast({ level: 'ok', text: permanent ? `已永久删除「${A.nm(p.name)}」` : `已将「${A.nm(p.name)}」移到回收站` });
      await loadPlugins(stateKey(st));
    } catch (e) {
      if (!permanent && e.reason && e.reason.code === 'TRASH_UNAVAILABLE') {
        const ok2 = await A.dangerConfirm({ level: 3, title: A.t('trash.unavailableTitle'), text: A.t('trash.unavailable', { name: A.nm(p.file) }), confirmName: p.file, note: A.t('danger.permanentNote'), noteLevel: 'crit', okText: A.t('trash.permanentDelete') });
        if (ok2) removePlugin(p, st, true);
        return;
      }
      A.errorToast('删除插件失败', e);
    }
  }
  function ensurePlugins(st) {
    if (!pluginServer()) return null;
    // 开服、停服后重读一次（第一次开服时插件服会生成 plugins 文件夹，装插件一般是停服时放进去）
    const key = stateKey(st);
    if (!key.endsWith('busy') && plugins.key !== key && !plugins.loading) setTimeout(() => loadPlugins(key), 0);
    return plugins.data;
  }

  async function pluginCmd(c, usage, needsArg) {
    if (!needsArg) { send(c.name); return; }
    const v = await A.prompt(`/${c.name}`, { label: '完整命令（不用写 /）', value: `${c.name} `, okText: '发送', hint: `用法：/${usage}${c.description ? `。${c.description}` : ''}` });
    if (v) send(String(v).trim());
  }

  async function openSystemConfig(rel, kind = 'file') {
    try {
      const target = await api('servers:pluginConfigPath', current, rel, kind);
      await api('shell:open', target);
    } catch (e) { A.errorToast(kind === 'dir' ? '打不开配置文件夹' : '用系统编辑器打开失败', e); }
  }

  function systemConfigMenu(anchor, cfg) {
    if (!cfg || !cfg.files.length) {
      if (cfg && cfg.exists) openSystemConfig(cfg.dir, 'dir');
      return;
    }
    if (cfg.files.length === 1) {
      openSystemConfig(cfg.files[0].rel, 'file');
      return;
    }
    A.menu(anchor, [
      { head: '用系统默认编辑器打开' },
      ...cfg.files.slice(0, 15).map((f) => ({ label: f.name, icon: 'edit', onClick: () => openSystemConfig(f.rel, 'file') })),
      '-',
      { label: '打开配置文件夹', icon: 'folder', onClick: () => openSystemConfig(cfg.dir, 'dir') },
    ]);
  }

  /** 启动器内直接编辑插件配置文件 */
  async function openPluginConfigEditor(p, st) {
    const cfg = p.config;
    if (!cfg || !cfg.files.length) return;
    let curRel = cfg.files[0].rel;
    let savedText = '';
    let draftText = '';
    let loadingFile = false;
    let loadErr = '';
    let saving = false;
    const isDirty = () => draftText !== savedText;

    const body = h('div.srv-cfg-modal');
    const modal = A.modal({
      title: `编辑配置：${p.name}`, size: 'xl', icon: 'edit', body,
      actions: [],
    });

    const renderModal = () => {
      const dirty = isDirty();
      const selEl = cfg.files.length > 1
        ? A.select({
          options: cfg.files.map((f) => ({ value: f.rel, label: f.name })),
          value: curRel, small: true, width: 280,
          onChange: async (nextRel) => {
            if (nextRel === curRel) return;
            if (isDirty() && !(await A.confirm('当前配置文件有未保存的改动，切换文件会丢失这些改动。确定切换吗？', { title: '未保存改动', okText: '放弃并切换' }))) {
              renderModal();
              return;
            }
            loadFile(nextRel);
          },
        })
        : h('code.srv-cfg-file', { 'data-no-tr': '' }, cfg.files[0].name);

      const editor = h('textarea.input.srv-cfg-editor', {
        value: draftText,
        disabled: loadingFile || !!loadErr || saving,
        spellcheck: 'false',
        'aria-label': '配置文件内容',
        'data-no-tr': '',
        oninput: (e) => {
          const was = isDirty();
          draftText = e.target.value;
          if (was !== isDirty()) {
            const stEl = body.querySelector('.srv-cfg-state');
            if (stEl) { stEl.textContent = isDirty() ? '未保存' : '已保存'; stEl.classList.toggle('dirty', isDirty()); }
            const saveBtn = modal.el.querySelector('.modal-foot .btn.primary');
            if (saveBtn) saveBtn.disabled = saving || loadingFile || !!loadErr || !isDirty();
          }
        },
        onkeydown: (e) => {
          if (e.key === 'Tab') {
            e.preventDefault();
            const t = e.target;
            const s = t.selectionStart;
            const en = t.selectionEnd;
            t.value = `${t.value.slice(0, s)}  ${t.value.slice(en)}`;
            t.selectionStart = t.selectionEnd = s + 2;
            t.dispatchEvent(new Event('input', { bubbles: true }));
          }
        },
      });

      A.mount(body,
        h('div.srv-cfg-bar',
          selEl,
          h('span', { class: `srv-cfg-state ${dirty ? 'dirty' : ''}` }, loadingFile ? '正在读取…' : dirty ? '未保存' : '已保存'),
          h('div.spacer'),
          h('button.btn.sm.ghost', { type: 'button', onclick: () => openSystemConfig(curRel, 'file'), 'data-tip': '用电脑默认文本编辑器打开当前文件' }, icon('external', 14), '系统编辑器打开'),
          cfg.exists ? h('button.btn.sm.ghost', { type: 'button', onclick: () => openSystemConfig(cfg.dir, 'dir'), 'data-tip': '打开这个插件的配置文件夹' }, icon('folder', 14), '配置文件夹') : null),
        (cfg.notice || cfg.hint) ? A.alert({ level: cfg.needsSetup ? 'warn' : 'info', compact: true, text: cfg.notice || cfg.hint }) : null,
        loadingFile ? h('div.srv-empty-note', h('span.spinner.xs'), h('span', '正在读取配置文件…'))
          : loadErr ? A.alert({ level: 'crit', compact: true, title: '读不了这个配置文件', text: loadErr })
            : editor,
        h('div.faint.p2p-small', '保存时会自动在同文件夹生成 .aurora.bak 备份；若服务端正在运行，需在控制台重载该插件或重开服务端后生效'));

      modal.setActions([
        { label: '关闭', value: null, left: true, onClick: async () => {
          if (isDirty() && !(await A.confirm('当前配置文件有未保存的改动，确定不保存直接关闭吗？', { title: '放弃改动', okText: '放弃并关闭' }))) return false;
          return true;
        } },
        { label: saving ? '保存中…' : '保存配置', kind: 'primary', icon: 'save', ref: (b) => { b.disabled = saving || loadingFile || !!loadErr || !dirty; }, onClick: async () => {
          saving = true;
          renderModal();
          try {
            const res = await api('servers:pluginConfigWrite', current, curRel, draftText);
            savedText = draftText;
            const running = isOn(statusOf(detail));
            const acts = running && cfg.reloadCmd
              ? [{ label: `发送 /${cfg.reloadCmd}`, onClick: () => send(cfg.reloadCmd) }]
              : undefined;
            A.toast({
              level: 'ok', title: '配置已保存',
              text: `${res.rel}${res.backedUp ? '（已保留 .aurora.bak 备份）' : ''}${running ? (cfg.reloadCmd ? '' : '；请重载插件或重开服务端生效') : '；下次开服生效'}`,
              actions: acts,
              duration: acts ? 8000 : 3500,
            });
            await loadPlugins(stateKey(st));
          } catch (e) { A.errorToast('保存配置失败', e); }
          saving = false;
          renderModal();
          return false;
        } },
      ]);
    };

    const loadFile = async (rel) => {
      curRel = rel;
      loadingFile = true;
      loadErr = '';
      renderModal();
      try {
        const r = await api('servers:pluginConfigRead', current, rel);
        savedText = r.content;
        draftText = r.content;
      } catch (e) {
        loadErr = A.errText(e);
        savedText = '';
        draftText = '';
      }
      loadingFile = false;
      renderModal();
    };

    await loadFile(curRel);
  }

  /** 插件页签：每个插件一张卡（说明、作者、更新、配置入口、命令、官网和百科、删除），卡片按窗口宽度排成几列 */
  function pluginsBox(st) {
    const d = plugins.data;
    const list = (d && d.plugins) || [];
    const issues = (d && d.issues) || [];
    const stopped = !isOn(st);
    const updMap = pluginUpd.id === current ? pluginUpd.map : new Map();
    const autoUpds = [...updMap.values()].filter((u) => !u.manual && list.some((p) => p.file === u.file));
    const isSponge = !!(detail && /^sponge/i.test(String(detail.type || '')));
    const openFolder = async () => { try { const dir = await api('servers:folder', current); await api('shell:open', `${dir}\\${isSponge ? 'mods' : 'plugins'}`).catch(() => api('shell:open', dir)); } catch (e) { A.errorToast('打不开文件夹', e); } };
    const openDownloadPlugins = () => {
      if (!A.serverPlugins || !A.serverPlugins.openModal) { A.go('download', { tab: 'plugin', serverId: current }); return; }
      A.serverPlugins.openModal({
        serverId: current,
        serverName: detail && detail.id,
        mc: detail && detail.mc,
        type: detail && detail.type,
        typeName: detail ? typeName(detail.type) : '插件服',
        offline: detail && detail.offline,
        installedNames: list.map((p) => p.name),
        onInstalled: () => { iconEnriched.delete(current); loadPlugins(stateKey(st)); },
      });
    };
    return h('div.srv-plugins',
      h('div.srv-plugins-bar',
        h('div.srv-plugins-count', h('span.p2p-title', `插件（${list.length}）`), h('span.srv-foot-note', '把插件的 .jar 放进插件文件夹，重开服务端就会加载')),
        autoUpds.length ? h('button.btn.sm.primary', { 'data-net': '', disabled: !stopped || pluginUpd.updating, onclick: () => updatePlugins(autoUpds.map((u) => u.file), st), 'data-tip': stopped ? '一键下载并替换全部可更新的插件' : '请先停止服务端再更新插件' }, icon('arrowDown', 14), `全部更新（${autoUpds.length}）`) : null,
        h('button.btn.sm', { 'data-net': '', disabled: plugins.loading || pluginUpd.checking || !list.length, onclick: checkPluginUpdates, 'data-tip': '检查已安装插件是否有适配当前版本的新版' }, pluginUpd.checking ? h('span.spinner.xs') : icon('refresh', 14), pluginUpd.checking ? '检查中…' : '检查更新'),
        h('button', { type: 'button', class: `btn sm${autoUpds.length ? '' : ' primary'}`, 'data-net': '', disabled: !stopped, onclick: openDownloadPlugins, 'data-tip': stopped ? '按功能推荐或浏览热门插件并下载安装' : '请先停止服务端再下载新插件' }, icon('download', 14), '下载插件'),
        h('button.btn.sm', { onclick: openFolder }, icon('folder', 14), '插件文件夹'),
        h('button.btn.sm.icon', { disabled: plugins.loading, onclick: () => loadPlugins(stateKey(st)), 'aria-label': '重新读插件列表', 'data-tip': '重新读一次（放了新插件以后）' }, icon('refresh', 14))),
      plugins.loading && !d ? h('div.card', h('div.srv-empty-note', h('span.spinner.xs'), h('span', '正在读…'))) : null,
      d && d.error ? h('div.card', emptyNote('alert', `没读出来：${d.error}`)) : null,
      issues.length ? A.alert({
        level: issues.some((i) => i.severity === 'crit') ? 'warn' : 'info',
        compact: true,
        title: `插件兼容检查发现 ${issues.length} 个问题`,
        text: issues.map((i) => i.title).join('；'),
        actions: [h('button.btn.sm', { onclick: () => troubleshoot() }, icon('wrench', 14), '一键排查')],
      }) : null,
      d && !list.length ? h('div.card', emptyNote('puzzle', '还没有插件：把插件的 .jar 放进「插件文件夹」，重开服务端就会加载。插件可以在 Hangar、Modrinth、SpigotMC 上找（要选和服务端一样的游戏版本）')) : null,
      list.length ? h('div.srv-plugin-grid', list.map((p) => {
        const tr = translated.get(p.name);
        const cfg = p.config;
        const issue = issues.find((i) => (i.plugins || []).includes(p.name));
        const up = updMap.get(p.file);
        const plugTip = [
          [p.name, p.version].filter(Boolean).join(' '),
          [p.file, p.authors ? `作者：${p.authors}` : ''].filter(Boolean).join(' · '),
          p.description || '',
          tr || '',
        ].filter(Boolean).join('\n');
        return h('article.card.srv-plugin',
          h('div.srv-plugin-head',
            p.icon
              ? h('img.srv-plugin-img', { src: p.icon, alt: '', loading: 'lazy', onerror: (e) => { e.target.replaceWith(h('span.srv-plugin-ico', icon('puzzle', 18))); } })
              : h('span.srv-plugin-ico', icon('puzzle', 18)),
            h('div.srv-plugin-id', { 'data-tip': plugTip || null }, h('div.srv-plugin-name', { 'data-no-tr': '' }, p.name),
              h('div.srv-plugin-meta', p.version ? h('span', { 'data-no-tr': '' }, p.version) : null, p.authors ? h('span', '作者：', h('span', { 'data-no-tr': '' }, p.authors)) : null)),
            cfg && cfg.needsSetup ? h('span.badge.warn', { 'data-tip': cfg.notice || cfg.hint }, cfg.badge || '需要配置') : null,
            issue ? h('span.badge.warn', { 'data-tip': issue.detail }, issue.type === 'plugin-conflict' ? '存在冲突' : '需检查') : null,
            p.enabled ? null : h('span.badge', '已停用'), p.unreadable ? h('span.badge.warn', '读不出插件信息') : null),
          up ? h('div.srv-plugin-upd',
            h('span.srv-plugin-upd-txt', { 'data-tip': `${up.current || '?'} → ${up.latest}` }, `有新版本：${up.latest}`),
            up.manual && up.page
              ? h('button.btn.sm', { 'data-net': '', onclick: () => api('shell:external', up.page).catch((e) => A.errorToast('打不开网址', e)) }, icon('external', 14), '前往下载页')
              : h('button.btn.sm.primary', { 'data-net': '', disabled: !stopped || pluginUpd.updating, onclick: () => updatePlugins([p.file], st), 'data-tip': stopped ? `更新到 ${up.latest}` : '请先停止服务端再更新插件' }, icon('arrowDown', 14), '更新')) : null,
          p.description ? h('div.srv-plugin-desc', { 'data-no-tr': '', 'data-tip': plugTip || null }, p.description) : h('div.srv-plugin-desc.faint', '这个插件没写介绍'),
          tr ? h('div.srv-plugin-desc.tr', { 'data-no-tr': '', 'data-tip': plugTip || null }, tr) : null,
          // 翻译的三个按钮紧跟在介绍下面；官网、百科和删除在卡片底部（同一行的卡片底部对齐）
          p.description ? h('div.srv-plugin-tr',
            tr ? null : h('button.btn.sm.ghost', { onclick: () => translatePlugin(p) }, icon('globe', 14), '翻译'),
            h('button.btn.sm.ghost', { onclick: () => { A.copy(p.description); }, 'data-tip': '复制英文原文，贴到任意翻译网站' }, icon('copy', 14), '复制原文'),
            h('button.btn.sm.ghost', { onclick: (e) => otherTranslate(e.currentTarget, p.description), 'data-tip': '复制原文并打开翻译网站' }, icon('external', 14), '其他翻译')) : null,
          cfg && (cfg.files.length || cfg.hint) ? h('div.srv-plugin-cfg',
            cfg.notice ? h('div.srv-plugin-cfg-notice', cfg.notice) : h('div.faint.p2p-small', cfg.hint),
            h('div.srv-plugin-cfg-acts',
              cfg.files.length ? h('button', { type: 'button', class: `btn sm${cfg.needsSetup ? ' primary' : ''}`, onclick: () => openPluginConfigEditor(p, st) }, icon('edit', 14), '编辑配置') : null,
              cfg.files.length ? h('button.btn.sm', { type: 'button', onclick: (e) => systemConfigMenu(e.currentTarget, cfg), 'data-tip': '用电脑自带的文本编辑器打开配置文件' }, icon('external', 14), '系统编辑器') : null,
              cfg.exists ? h('button.btn.sm.icon.ghost', { type: 'button', onclick: () => openSystemConfig(cfg.dir, 'dir'), 'aria-label': `打开 ${p.name} 的配置文件夹`, 'data-tip': '打开配置文件夹' }, icon('folder', 14)) : null)) : null,
          p.commands && p.commands.length ? h('div.srv-plugin-cmdline', h('span.srv-plugin-cmdlabel', '命令'), p.commands.map((c) => h('code', { 'data-no-tr': '', 'data-tip': c.description || null }, `/${c.name}`))) : null,
          h('div.srv-plugin-foot',
            p.website ? h('button.btn.sm', { onclick: () => api('shell:external', p.website).catch((e) => A.errorToast('打不开网址', e)), 'data-tip': p.website }, icon('external', 14), '官网') : null,
            h('button.btn.sm', { onclick: (e) => wikiMenu(e.currentTarget, p) }, icon('globe', 14), '百科'),
            h('div.spacer'),
            h('button.btn.sm.danger', { type: 'button', disabled: !stopped, onclick: () => removePlugin(p, st), 'data-tip': stopped ? '删除插件文件（保留配置文件夹）' : '请先停止服务端再删除插件' }, icon('trash', 14), '删除')));
      })) : null);
  }

  async function wikiMenu(anchor, p) {
    let links = [];
    try { links = await api('servers:pluginLinks', p.name); } catch { links = []; } // pitfall-ok：查不到就只给 MC 百科
    const mcmod = A.mcmodUi && A.mcmodUi.searchUrl ? A.mcmodUi.searchUrl(p.name) : '';
    const items = links.map((l) => ({ label: l.label, sub: l.exact ? '找到了这个插件的页面' : '搜索页（没找到同名的）', icon: 'external', onClick: () => api('shell:external', l.url).catch((e) => A.errorToast('打不开网址', e)) }));
    if (mcmod) items.push({ label: 'MC 百科', sub: '搜索页', icon: 'external', onClick: () => api('shell:external', mcmod).catch((e) => A.errorToast('打不开网址', e)) });
    if (!items.length) { A.toast({ level: 'warn', text: '没找到这个插件的百科页' }); return; }
    A.menu(anchor, [{ head: `「${p.name}」的百科` }, ...items]);
  }

  /** 其他翻译：复制原文，在浏览器里打开翻译网站（能带上文字的直接带上，不能的粘贴进去） */
  async function otherTranslate(anchor, text) {
    const lang = window.I18N ? window.I18N.getLang() : 'zh-CN';
    let list = [];
    try { list = await api('servers:translateSites', text, lang); } catch (e) { A.errorToast('打不开', e); return; }
    A.menu(anchor, [{ head: '复制原文，打开翻译网站' }, ...list.map((s) => ({
      label: s.name, icon: 'external', sub: /[?#]/.test(s.url) && s.url.includes(encodeURIComponent(String(text).slice(0, 20))) ? '会自动填上原文' : '打开后按 Ctrl+V 粘贴',
      onClick: async () => {
        A.copy(text);
        try { await api('shell:external', s.url); A.toast({ level: 'info', text: `原文已复制，在打开的${s.name}里粘贴（Ctrl+V）就行`, duration: 3500 }); } catch (e) { A.errorToast('打不开网址', e); }
      },
    }))]);
  }

  async function translatePlugin(p) {
    const tc = state.config.translate || {};
    const known = ['google', 'niutrans', 'volc', 'aliyun', 'xfyun', 'baidu', 'azure', 'deepl'];
    const engine = known.includes(tc.engine) ? tc.engine : 'google';
    const name = {
      google: '谷歌翻译（translate.googleapis.com，国内要开代理）',
      niutrans: '小牛翻译（用你填的 API Key）',
      volc: '火山翻译（用你填的 AccessKey）',
      aliyun: '阿里云机器翻译（用你填的 AccessKey）',
      xfyun: '讯飞翻译（用你填的密钥）',
      baidu: '百度翻译（用你填的 APP ID 和密钥）',
      azure: '微软 Azure 翻译（用你填的密钥）',
      deepl: 'DeepL（用你填的密钥）',
    }[engine];
    // 每换一家都说一次发到哪里
    if (tc.noticeSeen !== engine) {
      const ok = await A.confirm(`会把这个插件的介绍文字发给${name}翻译，不带你的任何个人信息；翻好的存在本地，同一段不会再发。换哪家翻译在设置 → 下载与联网服务 → 翻译服务里改；不想发出去的话，用「复制原文」自己去翻译网站翻。`, { title: '在线翻译', okText: '翻译' });
      if (!ok) return;
      await A.setConfig({ translate: { noticeSeen: engine } });
    }
    try {
      const r = await api('servers:translate', p.description, window.I18N ? window.I18N.getLang() : 'zh-CN');
      translated.set(p.name, r.text);
    } catch (e) { A.errorToast('翻译失败', e); }
    draw();
  }

  /** 点在线玩家弹出的菜单 */
  function playerMenu(anchor, p, st) {
    const isOp = !!(admin.data && admin.data.ops.some((o) => o.name.toLowerCase() === p.toLowerCase()));
    const ip = (st.ips || {})[p] || '';
    A.menu(anchor, [
      { head: p },
      isOp ? { label: '取消管理员', icon: 'user', onClick: () => adminDo('deop', p) } : { label: '设为管理员（OP）', icon: 'shield', onClick: () => adminDo('op', p) },
      { label: '踢出', icon: 'external', onClick: () => send(`kick ${p}`) },
      '-',
      { label: '封禁玩家', icon: 'lock', danger: true, onClick: () => adminDo('ban', p) },
      { label: ip ? `封禁 IP（${ip}）` : '封禁 IP', sub: ip ? '同一个 IP 的人都进不来' : '按这个玩家现在的 IP 封', icon: 'xCircle', danger: true, onClick: () => adminDo('banIp', ip || p) },
    ]);
  }

  // ── 管理员和封禁：每个服务端自己的列表（ops.json、banned-players.json、banned-ips.json） ──
  let admin = { key: '', data: null, loading: false, error: '' };
  const adminAdd = { name: '', act: 'op' }; // 下面那一行填了一半的，重画时不丢
  async function loadAdmin(key = admin.key) {
    admin = { ...admin, key, loading: true, error: '' };
    try { const d = await api('servers:admin', current); if (admin.key === key) admin = { key, data: d, loading: false, error: '' }; } catch (e) { if (admin.key === key) admin = { key, data: null, loading: false, error: e.message }; }
    draw();
  }
  const ACT_TEXT = { op: '设为管理员', deop: '取消管理员', ban: '封禁玩家', banIp: '封禁 IP', pardon: '解封玩家', pardonIp: '解封 IP' };
  async function adminDo(action, target) {
    let reason = '';
    if (action === 'ban' || action === 'banIp') {
      const what = action === 'ban' ? `封禁「${target}」：以后进不了这个服务端，直到解封` : `封禁 IP ${target}：用这个 IP 的人（同一个家里、同一个网吧）都进不来，直到解封`;
      const v = await A.prompt(ACT_TEXT[action], { label: '封禁原因（可以不填，被封的人会看到）', placeholder: '可以不填', okText: '封禁', hint: what });
      if (v === null || v === undefined) return;
      reason = String(v).trim();
    }
    try {
      admin.data = await api('servers:adminAct', current, action, target, reason);
      if (admin.data && admin.data.note) A.toast({ level: 'warn', text: admin.data.note, duration: 8000 });
      else A.toast({ level: 'ok', text: `${ACT_TEXT[action]}：${target}`, duration: 2200 });
      if (target === adminAdd.name) adminAdd.name = '';
    } catch (e) { A.errorToast(ACT_TEXT[action], e); }
    draw();
  }
  function ensureAdmin(st) {
    const key = `${current}|${st.state === 'running' ? 'run' : 'off'}`;
    if (st.state !== 'starting' && st.state !== 'stopping' && admin.key !== key && !admin.loading) setTimeout(() => loadAdmin(key), 0);
    return key;
  }

  function adminBox(st) {
    const key = ensureAdmin(st);
    const d = admin.data;
    const busy = st.state === 'starting' || st.state === 'stopping';
    const section = (title, items, empty) => h('div.srv-admin-sec', h('div.srv-qgroup-title', `${title}（${items.length}）`),
      items.length ? h('div.srv-admin-list', items) : h('div.srv-admin-none', empty));
    const item = (label, sub, btnText, fn) => h('div.srv-admin-item', h('div', { style: { flex: 1, minWidth: 0 } }, h('div', { 'data-no-tr': '' }, label), sub ? h('div.faint.p2p-small', { 'data-no-tr': '' }, sub) : null),
      h('button.btn.sm', { disabled: busy, onclick: fn }, btnText));
    return h('section.card.srv-admin.srv-pl-admin',
      cardHead('shield', '管理员和封禁', { sub: st.state === 'running' ? '' : '没开服时直接改列表文件，下次开服生效',
        tools: [h('button.btn.sm.icon.ghost', { disabled: admin.loading, onclick: () => loadAdmin(key), 'aria-label': '重新读管理员和封禁列表', 'data-tip': '重新读一次' }, icon('refresh', 14))] }),
      admin.error ? emptyNote('alert', `没读出来：${admin.error}`) : null,
      d ? [
        h('div.srv-admin-add',
          h('input.input.sm', { value: adminAdd.name, 'data-fk': 'admin-add', placeholder: '玩家名或 IP', oninput: (e) => { adminAdd.name = e.target.value.trim(); }, 'aria-label': '要操作的玩家名或 IP', spellcheck: 'false' }),
          A.select({ options: [{ value: 'op', label: '设为管理员' }, { value: 'ban', label: '封禁玩家' }, { value: 'banIp', label: '封禁 IP' }], value: adminAdd.act, onChange: (v) => { adminAdd.act = v; }, small: true }),
          h('button.btn.sm.primary', { disabled: busy, onclick: () => { if (!adminAdd.name) { A.toast({ level: 'warn', text: '先填玩家名或 IP' }); return; } adminDo(adminAdd.act, adminAdd.name); } }, '执行')),
        section('管理员', d.ops.map((o) => item(o.name, `权限等级 ${o.level}`, '取消', () => adminDo('deop', o.name))), '还没有管理员'),
        section('封禁的玩家', d.players.map((b) => item(b.name, [b.reason, b.created].filter(Boolean).join(' · '), '解封', () => adminDo('pardon', b.name))), '没有'),
        section('封禁的 IP', d.ips.map((b) => item(b.ip, [b.reason, b.created].filter(Boolean).join(' · '), '解封', () => adminDo('pardonIp', b.ip))), '没有'),
      ] : admin.loading ? h('div.srv-empty-note', h('span.spinner.xs'), h('span', '正在读…')) : null);
  }

  // ── 设置页签：分三组（连接和玩家、玩法、运行），底下一条保存栏；填了一半的放在 draft 里，重画不丢 ──
  let draft = { id: '', props: {}, meta: {} };
  let saveUi = null;
  let memPlan = { key: '', data: null };
  const draftDirty = () => Object.keys(draft.props).length + Object.keys(draft.meta).length > 0;
  function markDirty() {
    if (!saveUi) return;
    saveUi.btn.disabled = false;
    saveUi.discard.disabled = false;
    saveUi.clean.hidden = true;
    saveUi.dirty.hidden = false;
  }

  /** 最大内存：和新建时一样的「自动」+ 滑动条；改了记进 draft.meta.memory，点「保存设置」才存 */
  function memHolder() {
    const el = h('div.srv-set-mem');
    let value = 'memory' in draft.meta ? draft.meta.memory : detail.memory && detail.memory.auto ? 'auto' : (detail.memory && detail.memory.max) || 2048;
    const key = `${detail.type}|${detail.modCount || 0}`;
    const paint = () => A.mount(el, A.serverWizard.memoryField(memPlan.key === key ? memPlan.data : null, value, (x) => { value = x; draft.meta.memory = x; markDirty(); paint(); }));
    paint();
    if (memPlan.key !== key) api('servers:memoryPlan', detail.type, detail.modCount || 0).then((p) => { memPlan = { key, data: p }; if (el.isConnected) paint(); }).catch(() => {}); // pitfall-ok：拿不到就按默认上限画
    return el;
  }

  function settingsBox(on) {
    const p = detail.props || {};
    if (draft.id !== current) draft = { id: current, props: {}, meta: {} };
    const pv = (k) => (k in draft.props ? draft.props[k] : p[k]);
    const mv = (k, dflt) => (k in draft.meta ? draft.meta[k] : detail[k] || dflt);
    const setProp = (k, v) => { draft.props[k] = v; markDirty(); };
    const setMeta = (k, v) => { draft.meta[k] = v; markDirty(); };
    const row = (label, el, tip) => h('div.srv-set', h('div.srv-set-text', h('div.srv-set-label', label), tip ? h('div.srv-set-tip', tip) : null), h('div.srv-set-ctl', el));
    const num = (key, min, max) => h('input.input.srv-num', { type: 'number', min, max, value: pv(key) || '', 'data-fk': `set-${key}`, oninput: (e) => setProp(key, e.target.value), 'aria-label': key });
    const bool = (key, label) => tog(String(pv(key)) === 'true', (v) => setProp(key, v), { label });
    const text = (key, label, extra = {}) => h('input.input.srv-text', { value: pv(key) || '', 'data-fk': `set-${key}`, oninput: (e) => setProp(key, e.target.value), 'aria-label': label, ...extra });
    const sel = (key, opts, dflt) => A.select({ options: opts.map(([value, label]) => ({ value, label })), value: pv(key) || dflt, onChange: (v) => setProp(key, v), small: true });
    const group = (cls, ic, title, ...rows) => h('section', { class: `card srv-set-group ${cls}` }, cardHead(ic, title), h('div.srv-set-rows', rows));
    const save = async () => {
      try {
        if (Object.keys(draft.props).length) detail = await api('servers:setProps', current, draft.props);
        if (Object.keys(draft.meta).length) detail = await api('servers:setMeta', current, draft.meta);
        draft = { id: current, props: {}, meta: {} };
        A.toast({ level: 'ok', text: on ? '保存了，重开服务端后生效' : '保存了', duration: 2500 });
        await refresh();
      } catch (e) { A.errorToast('保存失败', e); }
    };
    const btn = h('button.btn.sm.primary', { disabled: !draftDirty(), onclick: save }, icon('save', 14), '保存设置');
    const clean = h('span', { hidden: draftDirty() }, on ? '服务端开着：改了要重开才生效' : '改好后点「保存设置」');
    const dirtyEl = h('span.srv-save-dirty', { hidden: !draftDirty() }, '有改动还没保存');
    const discard = h('button.btn.sm', { disabled: !draftDirty(), onclick: () => { draft = { id: current, props: {}, meta: {} }; draw(); } }, '放弃改动');
    saveUi = { btn, discard, clean, dirty: dirtyEl };
    return h('div.srv-settings',
      h('div.srv-set-grid',
        group('srv-set-net', 'globe', '连接和玩家',
          row('端口', num('server-port', 1, 65535), '朋友连进来用的端口，一般不用改'),
          row('最大人数', num('max-players', 1, 1000)),
          row('正版验证', bool('online-mode', '正版验证'), '关掉时离线账户的朋友也能进（冒用别人名字的风险同联机）'),
          row('白名单', bool('white-list', '白名单'), '打开后只有白名单里的玩家能进'),
          row('服务器介绍（MOTD）', text('motd', 'MOTD'))),
        group('srv-set-play', 'gamepad', '玩法',
          row('难度', sel('difficulty', [['peaceful', '和平'], ['easy', '简单'], ['normal', '普通'], ['hard', '困难']], 'easy')),
          row('默认游戏模式', sel('gamemode', [['survival', '生存'], ['creative', '创造'], ['adventure', '冒险'], ['spectator', '旁观']], 'survival')),
          row('PVP', bool('pvp', 'PVP'), '玩家之间能不能互相攻击'),
          row('视距', num('view-distance', 2, 32), '越大越吃内存和 CPU，人多时调小一点')),
        group('srv-set-run', 'cpu', '运行',
          memHolder(),
          row('Java', A.select({ options: [{ value: 'auto', label: '自动（按游戏版本挑）' }, ...(state.javas || []).map((j) => ({ value: j.path, label: `Java ${j.version}` }))], value: mv('java', 'auto'), onChange: (v) => setMeta('java', v), small: true, width: 220 }), '一般用自动；自己装了别的 Java 想用它时再选'),
          row('启动参数', h('input.input.srv-text', { value: mv('jvmArgs', ''), 'data-fk': 'set-jvm', placeholder: '比如 -XX:+UseG1GC', oninput: (e) => setMeta('jvmArgs', e.target.value), 'aria-label': 'JVM 参数', spellcheck: 'false' }), '加在 java 后面的参数，不懂的话留空'))),
      h('div.srv-save-bar',
        h('div.srv-save-note', icon('info', 14), clean, dirtyEl),
        h('button.btn.sm.ghost', { onclick: () => openServerDir(current) }, icon('folder', 14), '打开文件夹（改别的设置）'),
        discard,
        btn));
  }

  // ───────────────────────── 操作 ─────────────────────────

  async function start(id = current) {
    try { const st = await api('servers:start', id); logs.set(id, { lines: [], seq: 0 }); follow = true; if (id === current && detail) detail = { ...detail, status: st }; draw(); } catch (e) { A.errorToast('开服失败', e); }
  }

  async function stop(force) {
    if (force && !(await A.confirm('不等服务端存世界，直接结束进程？最近一段时间的进度可能会丢。', { title: '强制结束', okText: '强制结束', danger: true }))) return;
    try { await api('servers:stop', current, !!force); await refresh(); } catch (e) { A.errorToast('停服失败', e); }
  }

  async function send(text) {
    const c = String(text || '').trim();
    if (!c) return;
    try { await api('servers:command', current, c); cmdText = ''; follow = true; await pullLog(current); } catch (e) { A.errorToast('没发出去', e); }
  }

  /** 常用命令：要参数的先问 */
  // 游戏规则的命令按这个服务端认得的规则名写（新版本可能是下划线写法）
  function shownCmd(c) {
    if (!c.rule || !rules.data) return c.cmd;
    const r = rules.data.rules.find((x) => x.key === c.rule);
    return r && r.name ? `gamerule ${r.name} ${c.value}` : c.cmd;
  }

  async function quick(c) {
    if (c.rule) {
      try { rules.data = await api('servers:setGamerule', current, c.rule, c.value); A.toast({ level: 'ok', text: `已发送：${c.label}`, duration: 2000 }); } catch (e) { A.errorToast(c.label, e); }
      draw();
      return;
    }
    if (!c.arg) { send(c.cmd); return; }
    const v = await A.prompt(c.label, { label: c.arg, placeholder: c.arg, okText: '发送', hint: `会发送：/${c.cmd}` });
    if (!v) return;
    const parts = String(v).trim().split(/\s+/);
    let i = 0;
    const cmd = c.cmd.replace(/\{text\}/, String(v).trim()).replace(/\{(player|target)\}/g, () => parts[i++] || '');
    send(cmd);
  }

  /** 详情里的「检查 Mod」：按对应的游戏配置重新查，改的选择记在这个服务端上，之后同步按它来 */
  async function checkServerMods() {
    let res;
    try { res = await api('servers:checkServerMods', current); } catch (e) { A.errorToast('没能检查 Mod', e); return; }
    const r = await modCheckModal(res, `「${current}」`);
    if (!r) return;
    try { sync = await api('servers:setModChoices', current, Object.fromEntries(r.mods.map((m) => [m.key, !!m.include]))); draw(); A.toast({ level: 'ok', text: sync && sync.changed ? '记下了，点「同步到服务端」后生效' : '记下了', duration: 2500 }); } catch (e) { A.errorToast('没能保存', e); }
  }

  async function doSync() {
    if (!(await A.confirm('把对应游戏配置里的 Mod 同步到服务端？会先自动备份世界，换下来的 Mod 挪进 aurora-backups 文件夹。', { title: '同步 Mod', okText: '同步' }))) return;
    try { await api('servers:sync', current); A.toast({ level: 'info', text: '正在同步，进度在任务中心', duration: 3000 }); } catch (e) { A.errorToast('同步失败', e); }
  }

  async function hostRoom(st) {
    try {
      await api('p2p:host', { port: st.port, versionId: detail.fromProfile || '' });
      A.go('multiplayer');
    } catch (e) { A.errorToast('开房间失败', e); }
  }

  function moreMenu(e) {
    const on = isOn(statusOf(detail));
    // 菜单里变灰的项点了也会走 onClick：开着时这几项只提示先停服
    const busy = (fn) => (on ? () => A.toast({ level: 'warn', text: '服务端开着：先停服再做这个', duration: 2500 }) : fn);
    A.menu(e.currentTarget, [
      { label: '备份与恢复', icon: 'save', onClick: () => goTab('backups') },
      { label: '仅快速备份世界', icon: 'save', disabled: on, onClick: busy(async () => { try { await api('servers:backupWorld', current); A.toast({ level: 'info', text: '正在备份，进度在任务中心', duration: 3000 }); } catch (x) { A.errorToast('备份失败', x); } }) },
      { label: '打包服务端（上传到云服务器用）', icon: 'upload', disabled: on, onClick: busy(() => exportDialog()) },
      { label: '重新安装服务端程序', icon: 'refresh', disabled: on, onClick: busy(async () => { try { await api('servers:reinstall', current); A.toast({ level: 'info', text: '正在重新安装，世界和 Mod 不动', duration: 3000 }); } catch (x) { A.errorToast('重新安装失败', x); } }) },
      { label: '删除服务端', icon: 'trash', danger: true, disabled: on, onClick: busy(() => remove()) },
    ]);
  }

  /** 打包服务端：先告诉玩家包里有什么、多大，可以不带世界 */
  async function exportDialog() {
    let info;
    try { info = await api('servers:exportInfo', current); } catch (e) { A.errorToast('读不了服务端文件夹', e); return; }
    let withWorld = true;
    const size = (n) => A.fmtBytes(n);
    const ok = await new Promise((resolve) => A.modal({
      title: '打包服务端', size: 'md', icon: 'upload',
      body: h('div',
        h('div', `打成一个 zip，传到云服务器或者别的电脑上就能开（${info.type} ${info.mc}）。`),
        h('ul.srv-pack-list',
          h('li', `服务端程序、设置、start.bat${info.mods ? `、${info.mods} 个 Mod` : ''}`),
          h('li', `世界「${info.level}」：${size(info.world.bytes)}`),
          h('li', '一份「开服说明.txt」：要装哪个 Java、怎么开、EULA、防火墙'),
          h('li.faint', `不带启动器自己的备份（aurora-backups，${size(info.backups.bytes)}）`)),
        h('label.row', { style: { gap: '8px', marginTop: '10px' } }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { withWorld = e.target.checked; } }), '带上世界（不带的话到那边会新生成一个）'),
        h('div.faint.p2p-small', { style: { marginTop: '6px' } }, `全部大约 ${size(info.all.bytes - info.backups.bytes)}`)),
      actions: [{ label: '取消', value: null }, { label: '选位置并打包', kind: 'primary', value: 'ok' }],
      onClose: (r) => resolve(r === 'ok'),
    }));
    if (!ok) return;
    try { const t = await api('servers:export', current, { world: withWorld }); if (t) A.toast({ level: 'info', text: '正在打包，进度在任务中心', duration: 3000 }); } catch (e) { A.errorToast('打包失败', e); }
  }

  // ───────────────────────── 一键排查、二分排查 ─────────────────────────

  async function troubleshoot() {
    let res;
    try { res = await api('servers:diagnose', current); } catch (e) { A.errorToast('没能排查', e); return; }
    const body = h('div');
    const LV = { crit: 'crit', warn: 'warn', info: 'info' };
    const fixBtn = (i, close) => {
      const f = i.fix;
      if (!f) return null;
      const act = async (fn) => { try { await fn(); close(); await refresh(); } catch (e) { A.errorToast('没做成', e); } };
      if (f.kind === 'disable') return h('button.btn.sm', { onclick: () => act(async () => { await api('servers:setMods', current, Object.fromEntries(f.files.map((x) => [x, false]))); A.toast({ level: 'ok', text: `停用了 ${f.files.length} 个 Mod（改回来：打开文件夹把 .disabled 去掉）`, duration: 3500 }); }) }, f.label || '停用');
      if (f.kind === 'disable-plugin') return h('button.btn.sm', { onclick: () => act(async () => { await api('servers:setPlugins', current, Object.fromEntries(f.files.map((x) => [x, false]))); A.toast({ level: 'ok', text: `停用了 ${f.files.length} 个插件（改回来：把插件文件夹里的 .disabled 去掉）`, duration: 3500 }); await loadPlugins(stateKey(statusOf(detail))); }) }, f.label || '停用');
      if (f.kind === 'java-auto') return h('button.btn.sm', { onclick: () => act(() => api('servers:setMeta', current, { java: 'auto' })) }, 'Java 改成自动');
      if (f.kind === 'reinstall') return h('button.btn.sm', { onclick: () => act(() => api('servers:reinstall', current)) }, '重新安装服务端程序');
      if (f.kind === 'eula') return h('button.btn.sm', { onclick: async () => { close(); if (await eulaModal(current)) await refresh(); } }, '去同意');
      if (f.kind === 'memory') return h('button.btn.sm', { onclick: () => { close(); goTab('settings'); } }, '去设置里改内存');
      if (f.kind === 'bisect') return h('button.btn.sm', { onclick: () => { close(); startBisect(); } }, '二分排查');
      if (f.kind === 'downgrade-profile') return h('button.btn.sm.primary', { onclick: () => { close(); A.go('mods', { versionId: f.profileId, downgradeServer: current }); } }, icon('history', 14), '去配置降级冲突 Mod');
      if (f.kind === 'install-dep') return h('span.faint.p2p-small', `在对应的游戏配置里装上 ${f.modId}，再「同步到服务端」`);
      if (f.kind === 'choose') return h('button.btn.sm', { onclick: () => act(() => api('servers:setMods', current, { [f.files[0]]: false })) }, '停用前一个');
      return null;
    };
    let m = null;
    const close = () => { if (m) m.close(); };
    A.mount(body,
      res.issues.length ? h('div.srv-ts-list', res.issues.map((i) => h('div', { class: `alert ${LV[i.severity] || 'info'} p2p-alert srv-ts-item` }, icon(i.severity === 'crit' ? 'alertCircle' : i.severity === 'warn' ? 'alert' : 'info', 16),
        h('div', { style: { flex: 1, minWidth: 0 } }, h('div.p2p-title', i.title), i.detail ? h('div.faint.p2p-small', i.detail) : null), fixBtn(i, close))))
        : h('div.p2p-same', icon('checkCircle', 16), '没查出问题。还是开不起来的话，可以用「二分排查」一个个试'),
      res.count ? h('div.faint.p2p-small', { style: { marginTop: '10px' } }, `查了 ${res.count} 个启用的 Mod。二分排查会一轮轮停用一部分 Mod 开服，自动找出让服务端起不来的那个（要开好多次服，几分钟到半小时），结束后恢复原样。`) : null);
    m = A.modal({
      title: `一键排查：${current}`, size: 'lg', icon: 'wrench', body,
      actions: [
        res.count ? { label: '二分排查', left: true, onClick: () => { startBisect(); return true; } } : null,
        { label: '关闭', kind: 'primary', value: null },
      ].filter(Boolean),
    });
  }

  async function startBisect() {
    if (isOn(statusOf(detail))) { A.toast({ level: 'warn', text: '服务端开着：先停服再二分排查', duration: 3000 }); return; }
    if (!(await A.confirm('二分排查会一轮轮停用一部分 Mod 开服，自动找出让服务端起不来的那个。要开好多次服（几分钟到半小时），中途可以在任务中心取消；结束后 Mod 恢复原样。', { title: '二分排查', okText: '开始' }))) return;
    try { await api('servers:bisect', current); A.toast({ level: 'info', text: '开始二分排查，进度在任务中心', duration: 3000 }); } catch (e) { A.errorToast('没能开始', e); }
  }

  function bisectResult({ id, result: r }) {
    if (!r) return;
    const text = { 'no-crash': '现在的 Mod 能正常开服，没找到问题。', 'not-in-mods': r.note, found: '找到了让服务端起不来的 Mod：', inconclusive: r.note }[r.status] || '';
    A.modal({
      title: `二分排查结果：${id}`, size: 'md', icon: 'wrench',
      body: h('div', h('div', text),
        (r.culprits || []).length ? h('ul.srv-pack-list', r.culprits.map((c) => h('li', { 'data-no-tr': '' }, `${c.name}（${c.file}）`))) : null,
        h('div.faint.p2p-small', { style: { marginTop: '8px' } }, `一共开了 ${(r.rounds || []).length} 次服；Mod 已经恢复成排查前的样子。`)),
      actions: [
        (r.culprits || []).length && r.status === 'found' ? { label: '停用这些 Mod', kind: 'primary', onClick: async () => {
          const dir = await api('servers:folder', id);
          const map = Object.fromEntries(r.culprits.map((c) => [`${dir}\\mods\\${c.file}`, false]));
          try { await api('servers:setMods', id, map); A.toast({ level: 'ok', text: '停用了，再开服试试', duration: 3000 }); return true; } catch (e) { A.errorToast('没能停用', e); return false; }
        } } : null,
        { label: '关闭', value: null },
      ].filter(Boolean),
    });
  }

  async function remove() {
    const ok = await A.dangerConfirm({ level: 2, title: `删除服务端「${current}」`, text: '整个服务端文件夹会移到回收站，里面的世界、Mod、设置都在这个文件夹里。', items: [{ icon: 'folder', label: detail.dir }], okText: '删除' });
    if (!ok) return;
    try { await api('servers:remove', current); current = ''; detail = null; await refresh(); A.toast({ level: 'ok', text: '已移到回收站' }); } catch (e) { A.errorToast('删除失败', e); }
  }

  /** 取控制台新的行（full：从头取） */
  async function pullLog(id, full) {
    const L = logs.get(id) || { lines: [], seq: 0 };
    try { gotLines(id, await api('servers:lines', id, full ? 0 : L.seq), full); } catch { /* 下次事件再取 */ }
  }

  /** 取到的行（r：servers:lines 的结果）记下来；正在看的这个服务端：新的行只往控制台里加，不整页重画，不在控制台页签时不用画 */
  function gotLines(id, r, full) {
    const L = logs.get(id) || { lines: [], seq: 0 };
    L.lines = full ? r.lines : [...L.lines, ...r.lines].slice(-3000);
    L.seq = r.seq;
    logs.set(id, L);
    if (id !== current) return;
    if (!full && consoleEl && consoleEl.isConnected) appendLines(r.lines);
    else if (full || tab === 'console') draw();
  }

  const pullSoon = A.debounce((id) => pullLog(id), 150);

  function init() {
    A.listen('server:log', (e) => { if (e.id === current) pullSoon(e.id); });
    A.listen('server:state', () => refresh());
    A.listen('server:exit', (st) => {
      if (st.state === 'crashed') A.toast({ level: 'crit', title: '服务端崩溃了', text: `「${st.id}」${st.crash && st.crash.reasons[0] ? `：${st.crash.reasons[0].reason}` : ''}`, actions: [{ label: '去看看', onClick: () => { A.go('servers'); open(st.id); } }] });
      refresh();
    });
    A.listen('server:bisect', (e) => { refresh(); bisectResult(e); });
    A.listen('server:list', async () => {
      await refresh();
      // 一键开服：刚建好的那个接着开（先同意 EULA）
      if (pendingStart && (servers || []).some((x) => x.id === pendingStart)) {
        const id = pendingStart;
        pendingStart = '';
        A.go('servers');
        await open(id);
        await startFlow(id);
      }
    });
    A.on('task', (t) => { if (t.status !== 'running' && /服务端|同步 Mod|插件/.test(t.title || '')) { plugins.key = ''; srvBk.id = ''; pluginUpd.updating = false; refresh(); } });
  }

  // 界面测试用：打开某个服务端、往控制台塞几行
  // extra.status：假装服务端开着（量地址、TPS 那一块）；extra.addrs：地址列表
  const preview = async (id, lines, extra = {}) => {
    await open(id);
    if (lines) logs.set(id, { lines: lines.map((x, i) => ({ seq: i + 1, text: x, level: 'info' })), seq: lines.length });
    if (extra.status && detail) detail = { ...detail, status: extra.status };
    if (extra.addrs) { addrGen++; addrs = extra.addrs; }
    draw();
  };

  // 界面测试用：假装控制台收到了新的几行（走和真的一样的路）
  const testLines = (texts) => {
    const L = logs.get(current) || { lines: [], seq: 0 };
    gotLines(current, { lines: texts.map((t, i) => ({ seq: L.seq + i + 1, text: t, level: 'info' })), seq: L.seq + texts.length }, false);
  };

    // 向导建好后接着开服（先同意 EULA）
  const startWhenReady = (name) => { pendingStart = name; };

  A.serverUi = { render, init, refresh, preview, testLines, COMMANDS, quickStart, modCheckModal, eulaModal, startWhenReady, openServer: (id) => open(id), createWizard: (pre) => A.serverWizard.open(pre) };
})();
