'use strict';
/**
 * 日志中心（rc4）：把客户端、服务端和启动器自身的日志与崩溃报告集中存放在数据目录里，按页签分开查看。
 * 左边是筛选和列表（正在运行、崩溃、意外退出、测试启动都标出来），右边看内容——分等级、搜索、复制、脱敏导出、一键反馈和删除。
 * 保存几天在「设置 → 数据 → 日志」里改（默认 30 天）
 */
(function () {
  const { h, icon, api, state, on, $ } = A;

  let root;
  let items = [];
  let appItems = [];
  let tab = 'client'; // client / server / launcher
  let sel = null; // 选中的日志 id
  let filter = 'all';
  let level = 'all'; // all / warn / error
  let query = '';
  let view = { lines: [], total: 0, start: 0, id: null, tab: 'client' };
  let loadSeq = 0;
  let els = null;
  let logCtrl = null;
  let fresh = false; // 页面刚重新建过，右边还是空的（render 里设，load 读完那一份后清掉）
  let loadingEarlier = false;
  let pendingTab = null;
  // 页面上最多留这么多行（和筛选后显示的上限一样）；正在玩的那一局新行一直进来，超出一截就把最早的收起来，
  // 要看用「显示更早的」。以前没有上限，开着日志中心玩几个小时，页面上几万行，越来越卡（rc9）
  const KEEP_LINES = 6000;
  const TRIM_SLACK = 1000;

  const LEVELS = { warn: ['WARN', 'ERROR', 'FATAL'], error: ['ERROR', 'FATAL'] };
  const visible = (l) => (level === 'all' || LEVELS[level].includes(l.level)) && (!query || l.text.toLowerCase().includes(query));
  const gameOf = (it) => [...state.games.values()].find((g) => g.logId === it.id);
  const isCrash = (it) => !!it.crash || (it.state === 'exited' && it.exitCode !== 0 && !it.killed && it.exitCode != null);

  function when(t) {
    const d = new Date(t);
    const p = (x) => String(x).padStart(2, '0');
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const day = d >= today ? '今天' : d >= today - 86400000 ? '昨天' : `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
    return `${day} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function sub(it) {
    if (tab === 'launcher') {
      const tag = it.kind === 'unexpected-exit' ? '意外退出' : '异常崩溃';
      const dur = it.uptimeMs != null ? it.uptimeMs : (it.endedAt && it.startedAt ? it.endedAt - it.startedAt : 0);
      const parts = [when(it.startedAt)];
      if (dur > 0) parts.push(`运行了 ${A.fmtDuration(dur)}`);
      parts.push(tag, A.fmtBytes(it.bytes || 0));
      return parts.join(' · ');
    }
    if (it.state === 'running') return `${when(it.startedAt)} · 正在运行`;
    const isSrv = it.kind === 'server';
    const parts = [when(it.startedAt)];
    if (it.endedAt) parts.push(`${isSrv ? '运行了' : '玩了'} ${A.fmtDuration(it.endedAt - it.startedAt)}`);
    if (it.state === 'unknown') parts.push(isSrv ? '启动器关掉时服务端还开着' : '启动器关掉时游戏还开着');
    else if (it.killed) parts.push('被强制结束');
    else if (it.exitCode != null) parts.push(it.exitCode === 0 ? '正常退出' : `退出代码 ${it.exitCode}`);
    parts.push(A.fmtBytes(it.bytes || 0));
    return parts.join(' · ');
  }

  function tabItems(t = tab) {
    if (t === 'launcher') return appItems;
    if (t === 'server') return items.filter((it) => it.kind === 'server');
    return items.filter((it) => it.kind !== 'server');
  }

  function filterOptions() {
    if (tab === 'launcher') return [{ value: 'all', label: '全部' }, { value: 'crash', label: '异常崩溃' }, { value: 'unexpected-exit', label: '意外退出' }];
    if (tab === 'server') return [{ value: 'all', label: '全部' }, { value: 'crash', label: '崩溃' }];
    return [{ value: 'all', label: '全部' }, { value: 'crash', label: '崩溃' }, { value: 'test', label: '测试启动' }];
  }

  function shown() {
    const base = tabItems(tab);
    if (tab === 'launcher') {
      return base.filter((it) => (filter === 'all' ? true : it.kind === filter));
    }
    return base.filter((it) => (filter === 'crash' ? isCrash(it) : filter === 'test' ? it.test : true));
  }

  function renderTabs() {
    if (!els || !els.tabs) return;
    const defs = [
      { id: 'client', label: '客户端', count: tabItems('client').length },
      { id: 'server', label: '服务端', count: tabItems('server').length },
      { id: 'launcher', label: '启动器', count: appItems.length, crit: appItems.length > 0 },
    ];
    A.mount(els.tabs, defs.map((d, i) => h('button', {
      type: 'button',
      class: `tab ${tab === d.id ? 'on' : ''}`,
      role: 'tab',
      'aria-selected': String(tab === d.id),
      'data-tab': d.id,
      onclick: () => switchTab(d.id),
      onkeydown: (e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? defs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : defs.length - 1)) % defs.length;
        switchTab(defs[next].id);
        const btn = els.tabs.querySelector(`[data-tab="${defs[next].id}"]`);
        if (btn) btn.focus();
      },
    }, d.label, d.count ? h('span', { class: `lc-tab-n ${d.crit ? 'crit' : ''}` }, String(d.count)) : null)));
  }

  function renderFilter() {
    if (!els || !els.filterWrap) return;
    const opts = filterOptions();
    if (!opts.some((o) => o.value === filter)) filter = 'all';
    A.mount(els.filterWrap, A.seg(opts, filter, (v) => {
      filter = v;
      renderList();
      if (!shown().some((x) => x.id === sel)) {
        const first = shown()[0];
        if (first) pick(first.id);
        else { sel = null; if (logCtrl) logCtrl.setMulti(false); A.clear(els.head); A.clear(els.selBar); A.clear(els.body); }
      }
    }));
  }

  function switchTab(next) {
    if (next === tab) return;
    tab = next;
    filter = 'all';
    sel = null;
    if (logCtrl) logCtrl.setMulti(false);
    view = { lines: [], total: 0, start: 0, id: null, tab };
    renderTabs();
    renderFilter();
    renderList();
    const list = shown();
    if (list.length) pick(list[0].id);
    else { A.clear(els.head); A.clear(els.selBar); A.clear(els.body); }
  }

  async function load() {
    const [g, a] = await Promise.all([
      api('logs:list').catch((e) => { A.errorToast('读不到日志列表', e); return []; }),
      api('logs:appList').catch(() => []),
    ]);
    items = g || [];
    appItems = a || [];
    if (pendingTab) {
      tab = pendingTab;
      pendingTab = null;
    } else if (sel) {
      if (appItems.some((x) => x.id === sel)) tab = 'launcher';
      else {
        const hit = items.find((x) => x.id === sel);
        if (hit) tab = hit.kind === 'server' ? 'server' : 'client';
      }
    }
    const opts = filterOptions();
    if (!opts.some((o) => o.value === filter)) filter = 'all';
    if (sel && !tabItems(tab).some((x) => x.id === sel)) sel = null;
    renderTabs();
    renderFilter();
    renderList();
    // 页面刚重新建过（离开再回来、从日志抽屉带着某一局过来）：选中的那一局也要重新读出来。
    // 以前只重画标题，右边是空白，要点一下别的再点回来（rc9）
    const reload = fresh || view.id !== sel || view.tab !== tab;
    fresh = false;
    if (!sel && shown().length) pick(shown()[0].id);
    else if (sel && reload) pick(sel);
    else if (sel) renderHead();
    else { A.clear(els.head); A.clear(els.body); }
  }

  function emptyCopy() {
    if (tabItems(tab).length) return { title: '没有符合条件的日志', text: '换个筛选看看' };
    if (tab === 'launcher') return { title: '还没有启动器崩溃记录', text: '主进程与界面的异常崩溃记录会保存在这里' };
    if (tab === 'server') return { title: '还没有保存的服务端日志', text: '启动一次服务端，控制台日志就会自动存到这里' };
    return { title: '还没有保存的日志', text: '启动一次游戏，日志就会自动存到这里' };
  }

  function renderList() {
    if (!els) return;
    const list = shown();
    const emp = emptyCopy();
    A.mount(els.list, list.length ? list.map((it) => {
      const bad = tab === 'launcher' || isCrash(it);
      const running = tab !== 'launcher' && it.state === 'running';
      const titleText = tab === 'launcher' ? (it.title || '启动器异常') : A.noTr(A.nm(it.versionId));
      const badgeEl = tab === 'launcher'
        ? h('span', { class: it.kind === 'unexpected-exit' ? 'badge' : 'badge crit' }, it.kind === 'unexpected-exit' ? '意外退出' : '崩溃')
        : (it.test ? h('span.badge', '测试启动') : null);
      const crashBadge = tab !== 'launcher' && isCrash(it) ? h('span.badge.crit', '崩溃') : null;
      return h('div', {
        class: `lc-item ${it.id === sel ? 'on' : ''} ${bad ? 'crash' : ''}`, tabindex: 0, role: 'button', 'data-log': it.id,
        onclick: () => pick(it.id), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(it.id); } },
      },
      h('span', { class: `lc-dot ${running ? 'run' : bad ? 'bad' : 'ok'}` }),
      h('div.lc-body',
        h('div.lc-title', h('span.ellipsis', titleText), badgeEl, crashBadge),
        h('div.lc-sub', sub(it))));
    }) : A.emptyState({ iconName: 'scroll', title: emp.title, text: emp.text }));
  }

  async function pick(id) {
    sel = id;
    if (logCtrl) logCtrl.setMulti(false);
    renderSelBar();
    renderList();
    const seq = ++loadSeq;
    const curTab = tab;
    A.mount(els.body, h('div.log-empty', h('span.spinner'), ' 正在读取…'));
    try {
      const r = await api(curTab === 'launcher' ? 'logs:appRead' : 'logs:read', id, { tail: 3000 });
      if (seq !== loadSeq || tab !== curTab) return;
      view = { lines: r.lines, total: r.total, start: r.start, id, tab: curTab };
    } catch (e) {
      if (seq !== loadSeq || tab !== curTab) return;
      view = { lines: [], total: 0, start: 0, id, tab: curTab };
      A.mount(els.body, h('div.log-empty', `读不到这份日志：${(e && e.message) || e}`));
      renderHead();
      return;
    }
    renderHead();
    renderBody(true);
  }

  async function earlier() {
    if (loadingEarlier) return; // 连点两下，同一段会加两遍
    loadingEarlier = true;
    const id = view.id;
    const curTab = view.tab;
    const r = await api(curTab === 'launcher' ? 'logs:appRead' : 'logs:read', id, { tail: 5000, before: view.total - view.start }).catch(() => null);
    loadingEarlier = false;
    if (!r || view.id !== id || view.tab !== curTab) return;
    const h0 = els.body.scrollHeight;
    view.lines = [...r.lines, ...view.lines];
    view.start = r.start;
    renderBody(false);
    els.body.scrollTop = els.body.scrollHeight - h0; // 留在原来看的地方
  }

  function openIssue(kind) {
    api('logs:openIssue', kind || 'choose').catch((e) => A.errorToast('打不开反馈页面', e));
  }

  async function analyzeItem(it) {
    try {
      const r = await api('logs:analyze', it.id);
      const ver = state.installed.find((x) => x.id === it.versionId);
      const codeText = it.exitCode == null ? '未记录退出代码' : it.exitCode === 0 ? '退出代码 0' : `退出代码 ${it.exitCode}`;
      const body = h('div',
        h('p.muted', { style: { marginTop: 0 } }, `${A.nm(it.versionId)} · ${codeText} · 日志里共 ${r.errorCount} 条错误、${r.warnCount} 条警告。`),
        r.reasons && r.reasons.length
          ? h('div', r.reasons.map((x) => A.alert({ level: 'crit', compact: true, text: x })))
          : A.alert({ level: 'info', compact: true, text: '没有匹配到明确的崩溃特征' }),
        r.hints && r.hints.length
          ? h('div', { style: { marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' } },
            r.hints.map((x) => A.alert({ level: x.level === 'warn' ? 'warn' : 'info', compact: true, title: x.title, text: x.detail })))
          : null,
        r.zeroExitNote ? h('div', { style: { marginTop: '10px' } }, A.alert({ level: 'info', compact: true, text: r.zeroExitNote })) : null);
      A.modal({
        title: '日志分析',
        subtitle: A.nm(it.versionId),
        size: 'lg',
        icon: 'search',
        body,
        actions: [
          { label: '反馈问题', kind: 'ghost', left: true, icon: 'external', onClick: () => { openIssue('crash'); return false; } },
          it.kind !== 'server' && ver && ver.loader ? { label: A.t('term.debug'), kind: '', icon: 'wrench', onClick: () => { A.debugDialog(ver); } } : null,
          { label: '知道了', kind: 'primary' },
        ].filter(Boolean),
      });
    } catch (e) { A.errorToast('分析日志失败', e); }
  }

  function renderSelBar() {
    if (!els || !els.selBar) return;
    const it = tabItems(tab).find((x) => x.id === sel);
    A.mount(els.selBar, it && logCtrl ? A.logBlocks.selectionBar(logCtrl, {
      getExportName: () => `${String(it.versionId || it.title || 'log').replace(/[\\/:*?"<>|]/g, '_')}-selected.log`,
      onExit: () => { renderHead(); renderSelBar(); },
    }) : null);
  }

  function renderHead() {
    const it = tabItems(tab).find((x) => x.id === sel);
    if (!it) { A.clear(els.head); A.clear(els.selBar); return; }
    const multi = !!(logCtrl && logCtrl.isMulti());
    const multiBtn = () => h('button', {
      type: 'button',
      class: `btn sm${multi ? ' primary' : ''}`,
      'aria-pressed': String(multi),
      'data-tip': '勾选多条日志块后批量复制、翻译或导出',
      onclick: () => {
        if (!logCtrl) return;
        logCtrl.setMulti(!logCtrl.isMulti());
        renderHead();
        renderSelBar();
      },
    }, icon('check', 14), '多选');
    const trBtn = () => A.logBlocks.translateButton(logCtrl, {
      title: '日志翻译',
      onMultiOpen: () => { renderHead(); renderSelBar(); },
    });
    if (tab === 'launcher') {
      A.mount(els.head,
        h('div.lc-head-title', h('b', it.title || '启动器异常'), h('span.faint', sub(it))),
        h('div.lc-tools',
          A.seg([{ value: 'all', label: '全部' }, { value: 'warn', label: '警告' }, { value: 'error', label: '错误' }], level, (v) => { level = v; renderBody(true); }),
          h('input.input.sm.lc-search', { placeholder: '搜索日志…', value: query, 'aria-label': '搜索日志', oninput: A.debounce((e) => { query = e.target.value.trim().toLowerCase(); renderBody(true); }, 200) }),
          h('button.btn.sm', { 'data-tip': '导出崩溃报告', onclick: exportAppCrash }, icon('upload', 15), '导出报告'),
          h('button.btn.sm', { onclick: () => openIssue('crash') }, icon('external', 14), '反馈问题'),
          h('button.btn.sm.ghost.icon', { 'data-tip': '复制看得到的这些行', onclick: () => A.copy(view.lines.filter(visible).map((l) => l.text).join('\n')) }, icon('copy', 15)),
          multiBtn(),
          trBtn(),
          h('button.btn.sm.ghost.icon', { 'data-tip': '打开崩溃报告所在的文件夹', onclick: openDir }, icon('folder', 15)),
          h('button.btn.sm.ghost.icon', { 'data-tip': '删除这份崩溃报告', onclick: () => remove(it) }, icon('trash', 15))));
      return;
    }
    const g = gameOf(it);
    A.mount(els.head,
      h('div.lc-head-title', h('b', A.noTr(A.nm(it.versionId))), h('span.faint', sub(it))),
      h('div.lc-tools',
        A.seg([{ value: 'all', label: '全部' }, { value: 'warn', label: '警告' }, { value: 'error', label: '错误' }], level, (v) => { level = v; renderBody(true); }),
        h('input.input.sm.lc-search', { placeholder: '搜索日志…', value: query, 'aria-label': '搜索日志', oninput: A.debounce((e) => { query = e.target.value.trim().toLowerCase(); renderBody(true); }, 200) }),
        isCrash(it) && it.crash ? h('button.btn.sm', { onclick: () => A.logs.showCrash({ id: (g && g.id) || it.id, versionId: it.versionId, exitCode: it.exitCode, startedAt: it.startedAt, endedAt: it.endedAt || it.startedAt, crash: it.crash }) }, icon('alert', 14), '崩溃分析')
          : it.state !== 'running' ? h('button.btn.sm', { onclick: () => analyzeItem(it), 'data-tip': '扫描这份日志里的报错、光影/Mod 警告与可能原因' }, icon('search', 14), '分析日志') : null,
        isCrash(it) ? h('button.btn.sm', { onclick: () => openIssue('crash') }, icon('external', 14), '反馈问题') : null,
        h('button.btn.sm.ghost.icon', { 'data-tip': '复制看得到的这些行', onclick: () => A.copy(view.lines.filter(visible).map((l) => l.text).join('\n')) }, icon('copy', 15)),
        multiBtn(),
        trBtn(),
        h('button.btn.sm.ghost.icon', { 'data-tip': '导出整份日志', onclick: exportLog }, icon('upload', 15)),
        h('button.btn.sm.ghost.icon', { 'data-tip': '打开日志所在的文件夹', onclick: openDir }, icon('folder', 15)),
        it.state === 'running' ? null : h('button.btn.sm.ghost.icon', { 'data-tip': '删除这份日志', onclick: () => remove(it) }, icon('trash', 15))));
  }

  function renderBody(toBottom) {
    if (!els || !logCtrl) return;
    const list = view.lines.filter(visible).slice(-6000);
    const headerNode = view.start > 0 ? h('div.lc-more', h('button.btn.sm.ghost', { onclick: earlier }, icon('chevronUp', 14), `显示更早的（前面还有 ${view.start} 行）`)) : null;
    const emptyNode = !list.length ? h('div.log-empty', view.lines.length ? '没有匹配的日志' : '这份日志是空的') : null;
    logCtrl.setLines(list, { headerNode, emptyNode });
    if (toBottom) els.body.scrollTop = els.body.scrollHeight;
  }

  /** 正在玩的这一局：新行实时加到下面 */
  function onLive({ id, lines }) {
    if (!els || !logCtrl || state.page !== 'logs' || tab === 'launcher' || !view.id) return;
    const g = state.games.get(id);
    if (!g || g.logId !== view.id) return;
    const atBottom = els.body.scrollHeight - els.body.scrollTop - els.body.clientHeight < 40;
    view.lines.push(...lines);
    view.total += lines.length;
    logCtrl.append(lines.filter(visible), KEEP_LINES);
    if (view.lines.length > KEEP_LINES + TRIM_SLACK) {
      const fromBottom = els.body.scrollHeight - els.body.scrollTop;
      const drop = view.lines.length - KEEP_LINES;
      view.lines.splice(0, drop);
      view.start += drop;
      renderBody(atBottom);
      if (!atBottom) els.body.scrollTop = Math.max(0, els.body.scrollHeight - fromBottom);
      return;
    }
    if (atBottom) els.body.scrollTop = els.body.scrollHeight;
  }

  /** 导出整份游戏/服务端日志：主进程自动脱敏后写到目标文件 */
  async function exportLog() {
    const it = items.find((x) => x.id === sel);
    if (!it) return;
    const p = await api('logs:export', it.id).catch((e) => { A.errorToast('导出失败', e); return null; });
    if (p) A.toast({ level: 'ok', text: '日志已导出（已自动隐藏登录令牌）' });
  }

  async function exportAppCrash() {
    const it = appItems.find((x) => x.id === sel);
    if (!it) return;
    const p = await api('logs:appExport', it.id).catch((e) => { A.errorToast('导出失败', e); return null; });
    if (p) A.toast({ level: 'ok', text: '崩溃报告已导出（已自动隐藏登录令牌）' });
  }

  async function openDir() {
    try { await api('shell:open', await api(tab === 'launcher' ? 'logs:appDir' : 'logs:dir')); } catch (e) { A.errorToast('打不开文件夹', e); }
  }

  async function remove(it) {
    const isApp = tab === 'launcher';
    const msg = isApp
      ? `删除「${it.title || '启动器异常'}」(${when(it.startedAt)}) 的崩溃报告？删除后不能恢复。`
      : `删除「${A.nm(it.versionId)}」${when(it.startedAt)} 的这份日志？删除后不能恢复。`;
    if (!(await A.confirm(msg, { title: isApp ? '删除崩溃报告' : '删除日志', okText: '删除', danger: true }))) return;
    try { await api(isApp ? 'logs:appDelete' : 'logs:delete', it.id); } catch (e) { A.errorToast('删除失败', e); return; }
    sel = null;
    load();
  }

  function render(params) {
    pendingTab = params && ['client', 'server', 'launcher'].includes(params.tab) ? params.tab : null;
    if (params && params.open) sel = params.open;
    const days = Number((state.config.logs || {}).keepDays ?? 30);
    els = {
      tabs: h('div.tabs.lc-tabs', { role: 'tablist', 'aria-label': '日志分类' }),
      filterWrap: h('div.lc-filter'),
      list: h('div.lc-list'),
      head: h('div.lc-head'),
      selBar: h('div.lc-selbar'),
      body: h('div.log-body.lc-log', { 'data-no-tr': '' }),
    };
    logCtrl = A.logBlocks.create({
      container: els.body,
      renderLine: (l) => A.logs.lineEl(l, query),
      onChange: renderSelBar,
    });
    fresh = true;
    A.mount(root, h('div.page-inner.lc-page',
      h('div.page-head',
        h('div', h('h1', '日志中心'), h('p', `客户端、服务端日志和启动器崩溃报告都存在这里，${days ? `保存 ${days} 天` : '一直保存'}；导出时自动隐藏登录令牌`)),
        h('div.actions',
          h('button.btn', { onclick: openDir }, icon('folder', 16), '打开文件夹'),
          h('button.btn', { onclick: () => openIssue(tab === 'launcher' ? 'crash' : 'choose') }, icon('external', 16), '反馈问题'),
          h('button.btn', { onclick: () => A.go('settings', { focus: 'logs' }) }, icon('settings', 16), '日志设置'))),
      els.tabs,
      h('div.lc-layout',
        h('div.lc-side', els.filterWrap, els.list),
        h('div.lc-main', els.head, els.selBar, els.body))));
    load();
  }

  function init() {
    root = $('#page-logs');
    A.listen('game:log', onLive);
    A.listen('app:crash', () => { if (state.page === 'logs') load(); });
    // 开始 / 结束一局：列表跟着变（日志中心开着时）
    const refresh = A.debounce(() => { if (state.page === 'logs') load(); }, 600);
    on('games', refresh);
  }

  A.pages.logs = { init, show: (p) => render(p), title: '日志中心' };
})();
