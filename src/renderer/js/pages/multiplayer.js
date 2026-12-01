'use strict';
/* 一键联机：开房间（房主）/ 用房间码加入。服务端在单独的「服务端」页（js/pages/servers.js） */
(function () {
  const { h, icon, api, state, on, $ } = A;

  let root;
  let body;
  let st = null; // 主进程的房间状态（p2p:state）
  let hostVersion = '';
  let joinVersion = '';
  let codeInput = '';
  let busy = false;
  let compared = { key: '', diff: null };
  let component = null;
  let pendingCopy = ''; // 「复制一份配置再补装」建好后自动选上

  const PHASE = {
    preparing: '正在准备联机组件…',
    'waiting-game': '等你在游戏里打开世界',
    ok: '',
    finding: '正在找这个房间…',
    connecting: '找到房主了，正在和房主建立直连（打洞）…',
    'waiting-host': '连上房主了，但房主现在没有打开世界',
    linking: '连上了，正在准备游戏端口…',
  };

  const versionsList = () => state.installed.filter((v) => !(v.usedAsParent && !v.hasMeta && !v.loader));
  const versionOptions = () => versionsList().map((v) => ({ value: v.id, label: A.nm(v.id) }));
  const pickDefault = () => {
    const cur = A.currentVersion();
    return cur ? cur.id : (versionsList()[0] || {}).id || '';
  };
  const runningGame = () => [...state.games.values()].find((g) => g.state !== 'exited' && !g.test);

  function build() {
    root = $('#page-multiplayer');
    body = h('div');
    A.mount(root, h('div.page-inner',
      h('div.page-head',
        h('div', h('h1', '一键联机'), h('p', '和朋友一起玩：不用公网 IP，也不用设置路由器。房主开房间，把房间码发给朋友就行')),
        h('div.actions', h('button.btn', { onclick: () => A.go('servers'), 'data-tip': '想一直开着、不用自己在游戏里：开一个服务端' }, A.icon('server', 16), '服务端'))),
      body));
  }

  function render() {
    if (!body) return;
    if (!st || st.role === 'idle') A.mount(body, idleView());
    else if (st.role === 'host') A.mount(body, hostView());
    else A.mount(body, guestView());
  }

  // ───────────────────────── 还没进房间 ─────────────────────────

  function idleView() {
    if (!hostVersion) hostVersion = pickDefault();
    if (!joinVersion) joinVersion = pickDefault();
    const err = st && st.phase === 'error' ? errorCard() : null;
    const noVersions = !versionsList().length;
    const allow = (state.config.p2p || {}).allowOffline !== false;
    const game = runningGame();
    const codeHint = h('div.faint.p2p-hint', { 'aria-live': 'polite' });
    const checkCode = A.debounce(async () => {
      if (!codeInput.trim()) { codeHint.textContent = ''; return; }
      try {
        const r = await api('p2p:checkCode', codeInput);
        codeHint.textContent = r.ok ? '房间码格式没问题' : codeProblem(r.problem);
        codeHint.classList.toggle('bad', !r.ok);
      } catch { codeHint.textContent = ''; }
    }, 250);
    const input = h('input.input.p2p-code-input', {
      type: 'text', value: codeInput, placeholder: 'U/XXXX-XXXX-XXXX-XXXX', 'aria-label': '房间码', spellcheck: 'false', autocomplete: 'off',
      oninput: (e) => { codeInput = e.target.value; checkCode(); },
      onkeydown: (e) => { if (e.key === 'Enter') join(); },
    });
    return h('div',
      err,
      h('div.grid.cols-2.p2p-cards',
        h('div.card.p2p-card',
          h('div.p2p-card-head', h('span.p2p-ico', icon('users', 20)), h('div', h('div.p2p-title', '我当房主'), h('div.faint', '开一个房间，把房间码发给朋友'))),
          h('ol.p2p-steps',
            h('li', '选一个游戏配置，点「开房间并启动游戏」'),
            h('li', '进游戏打开一个世界，按 Esc →「对局域网开放」→「创建局域网世界」'),
            h('li', '房间码会出现在这里，复制给朋友')),
          noVersions ? h('div.muted', '还没有游戏配置，先去下载一个版本') : h('div.p2p-field', h('label.faint', '游戏配置'), A.select({ options: versionOptions(), value: hostVersion, onChange: (v) => { hostVersion = v; }, block: true })),
          h('div.row.p2p-toggle', h('div', { style: { flex: 1 } }, h('div', '允许离线玩家进入'), h('div.faint.p2p-small', allow ? '朋友用离线账户也能进。注意：离线的人可以冒用别人的正版名字，只在和熟人玩时打开' : '只有正版账户能进（房主是正版时）')),
            A.toggle(allow, (v) => A.setConfig({ p2p: { allowOffline: v } }))),
          h('div.row.wrap.p2p-actions',
            h('button.btn.primary', { disabled: busy || noVersions, 'data-net': '', onclick: () => hostAndLaunch() }, icon('play', 16), '开房间并启动游戏'),
            game ? h('button.btn', { disabled: busy, 'data-net': '', onclick: () => hostOnly(game), 'data-tip': '游戏已经开着：只开房间。离线账户的朋友可能进不来（游戏不是从这里启动的）' }, '游戏已经开着，只开房间') : null)),
        h('div.card.p2p-card',
          h('div.p2p-card-head', h('span.p2p-ico', icon('link', 20)), h('div', h('div.p2p-title', '加入朋友的房间'), h('div.faint', '填房主发给你的房间码'))),
          h('div.p2p-field', h('label.faint', '房间码'), input, codeHint),
          noVersions ? null : h('div.p2p-field', h('label.faint', '用哪个游戏配置进'), A.select({ options: versionOptions(), value: joinVersion, onChange: (v) => { joinVersion = v; }, block: true }),
            h('div.faint.p2p-small', '要和房主的游戏版本、Mod 一样；两边都用极光启动器时，进房间前会帮你对比')),
          h('div.row.wrap.p2p-actions', h('button.btn.primary', { disabled: busy, 'data-net': '', onclick: () => join() }, icon('link', 16), '加入')))),
      aboutCard());
  }

  function aboutCard() {
    const installed = component && component.installed;
    return h('div.card.p2p-about',
      h('div.row', icon('info', 16), h('div.p2p-about-text',
        h('div', `联机用的是 EasyTier（开源的组网工具，LGPL-3.0）。${installed ? '已经下载好了。' : '第一次用时会自动下载（约 31 MB）。'}不建虚拟网卡、不用管理员权限，只把游戏端口开放给同一个房间里的人。`),
        h('div.faint', '第一次开房间或加入时，Windows 可能会问要不要允许它访问网络：点「允许」，打洞更容易成功。连接两边找到对方要经过社区提供的公共节点（个人运营的服务器），游戏数据走两边的直连。节点可以在「设置 → 下载与联网服务 → 一键联机」里换。'))));
  }

  function codeProblem(p) {
    return { empty: '', io: '房间码里没有字母 I 和 O，多半是数字 1 和 0', chars: '房间码只有数字和大写字母', length: '房间码是 16 个字符（不算 U/ 和横线）', checksum: '有一个字抄错了，对着房主发的再核对一下' }[p] || '房间码不对';
  }

  function errorCard() {
    const e = st.error || {};
    const hints = {
      'no-host': '让房主看看房间还开着没有，再核对一遍房间码。',
      'no-node': '公共节点都连不上：检查网络；用了代理的话试试关掉代理或换节点。',
      unreachable: '两边的网络都比较严格（比如都在公司、学校的网络里）。让其中一边换个网络（手机热点）通常就行。',
      'host-lost': '房主可能关了房间、退出了启动器，或者断网了。',
      'easytier-crash': '联机组件意外退出了。可以再试一次；一直这样的话把下面的日志发给我们。',
      'easytier-start': '联机组件启动不了：可能被杀毒软件拦了，把启动器的数据文件夹加进信任再试。',
      unsupported: '一键联机目前只支持 64 位的 Windows 10 / 11。',
    };
    const logs = Array.isArray(e.logs) && e.logs.length ? h('details.p2p-logs', h('summary', '联机组件的日志（最后 40 行）'), h('pre', { 'data-no-tr': '' }, e.logs.join('\n'))) : null;
    return h('div.card.p2p-error', { role: 'alert' },
      h('div.row', icon('alertCircle', 18), h('div', { style: { flex: 1 } }, h('div.p2p-title', st.role === 'host' ? '房间没开成' : '没能加入房间'), h('div', e.message || '出错了'), hints[e.kind] ? h('div.faint', hints[e.kind]) : null),
        h('button.btn', { onclick: () => leave(true) }, '知道了')),
      logs);
  }

  // ───────────────────────── 房主 ─────────────────────────

  function hostView() {
    if (st.phase === 'error') return h('div', errorCard(), idleView());
    const ready = st.phase === 'ok';
    const game = runningGame();
    const offlineWarn = (state.config.p2p || {}).allowOffline !== false && game && !game.p2pOffline
      ? h('div.alert.warn.p2p-alert', icon('alert', 16), h('div', '这局游戏不是从联机页启动的，离线账户的朋友可能进不来。要让他们进来：关掉游戏，在这里点「开房间并启动游戏」重新启动。')) : null;
    const manual = st.phase === 'waiting-game' ? manualPort() : null;
    return h('div',
      h('div.card.p2p-room',
        h('div.p2p-room-top',
          h('div', h('div.faint', '房间码'), h('div.p2p-code', { 'data-no-tr': '' }, st.code || '…')),
          h('div.row', h('button.btn.primary', { disabled: !st.code, onclick: () => A.copy(st.code) }, icon('copy', 16), '复制房间码'),
            h('button.btn', { onclick: () => leave() }, icon('x', 16), '关闭房间'))),
        h('div', { class: `p2p-status ${ready ? 'ok' : ''}`, role: 'status' },
          ready ? h('span', icon('checkCircle', 16), `房间开好了（游戏端口 ${st.serverPort}）。把房间码发给朋友，他们在「加入朋友的房间」里填进去就行`)
            : h('span', h('span.spinner.sm'), PHASE[st.phase] || st.phase),
          st.phase === 'waiting-game' ? h('div.faint', '进游戏打开一个世界，按 Esc →「对局域网开放」→「创建局域网世界」。认出端口后这里会变成「房间开好了」') : null),
        manual, offlineWarn, warningsBox()),
      membersCard(),
      aboutCard());
  }

  function manualPort() {
    let v = '';
    return h('details.p2p-manual', h('summary', '游戏已经开了局域网，这里还没反应？手动填端口'),
      h('div.row', h('input.input', { type: 'number', min: 1, max: 65535, placeholder: '游戏聊天栏里显示的端口号', 'aria-label': '游戏端口', oninput: (e) => { v = e.target.value; }, style: { width: '220px' } }),
        h('button.btn', { onclick: async () => { try { st = await api('p2p:setPort', Number(v)); render(); } catch (e) { A.errorToast('没能用这个端口', e); } } }, '用这个端口')));
  }

  function warningsBox() {
    const w = (st.warnings || []);
    if (!w.length) return null;
    return h('div.alert.warn.p2p-alert', icon('alert', 16), h('div', w.map((x) => h('div', x))));
  }

  function membersCard() {
    const list = st.members || [];
    const guests = (st.net && st.net.guests) || [];
    const conn = (m) => {
      if (m.kind === 'HOST') return st.role === 'host' ? '房主（你）' : '房主';
      return '';
    };
    const netLine = st.net ? h('div.faint.p2p-small', st.net.nodes ? `已连上 ${st.net.nodes} 个公共节点` : '还没连上公共节点',
      st.role === 'guest' && st.net.direct != null ? ` · 和房主：${st.net.direct ? `直连${st.net.latency != null ? `，延迟 ${st.net.latency} ms` : ''}` : '还在打洞'}` : '',
      st.role === 'host' && guests.length ? ` · 直连的朋友 ${guests.filter((g) => g.direct).length} / ${guests.length}` : '') : null;
    // 打洞一直不通：多半是 Windows 防火墙拦了组网程序（第一次会弹窗问）
    const stuck = st.net && ((st.role === 'guest' && st.net.direct === false) || (st.role === 'host' && guests.some((g) => !g.direct)));
    const fwHint = stuck ? h('div.faint.p2p-small', 'Windows 问过「是否允许 easytier-core 访问网络」的话要选「允许」；之前点了取消，可以在 Windows 安全中心 → 防火墙 →「允许应用通过防火墙」里勾上') : null;
    return h('div.card.p2p-mcard',
      h('div.section-title', `房间里的人（${list.length}）`, netLine),
      fwHint,
      list.length ? h('div.p2p-members', list.map((m) => h('div.p2p-member',
        h('span', { class: `p2p-dot ${m.kind === 'HOST' ? 'host' : ''}` }),
        h('span.p2p-mname', { 'data-no-tr': '' }, m.name || '（没有名字）'),
        h('span.faint.p2p-small', conn(m) || (m.machine_id === (st.me || '') ? '你' : '')),
        h('span.faint.p2p-small.p2p-vendor', { 'data-no-tr': '' }, m.vendor || '')))) : h('div.faint', '还没有人'));
  }

  async function hostAndLaunch() {
    if (!hostVersion) return;
    if (!A.currentAccount()) { A.toast({ level: 'warn', text: '请先添加一个账户' }); A.go('accounts', { add: true }); return; }
    busy = true; render();
    try {
      st = await api('p2p:host', { versionId: hostVersion });
      render();
      A.launch(hostVersion, { p2pHost: true });
    } catch (e) { A.errorToast('开房间失败', e); } finally { busy = false; render(); }
  }

  async function hostOnly(game) {
    busy = true; render();
    try { st = await api('p2p:host', { versionId: game.versionId }); } catch (e) { A.errorToast('开房间失败', e); } finally { busy = false; render(); }
  }

  async function leave(quiet) {
    if (!quiet && st && st.role === 'host' && (st.members || []).some((m) => m.kind === 'GUEST')) {
      if (!(await A.confirm('房间里还有人，关闭房间后他们会断开。确定要关吗？', { title: '关闭房间', okText: '关闭房间', danger: true }))) return;
    }
    try { st = await api('p2p:leave'); } catch (e) { A.errorToast('退出失败', e); }
    compared = { key: '', diff: null };
    render();
  }

  // ───────────────────────── 来加入的人 ─────────────────────────

  async function join() {
    if (busy) return;
    const code = codeInput.trim();
    if (!code) { A.toast({ level: 'warn', text: '先填房主发给你的房间码' }); return; }
    busy = true; render();
    try { st = await api('p2p:join', code); } catch (e) { A.errorToast('加入失败', e); } finally { busy = false; render(); }
  }

  function guestView() {
    if (st.phase === 'error') return h('div', errorCard(), idleView());
    const ok = st.phase === 'ok';
    const game = runningGame();
    return h('div',
      h('div.card.p2p-room',
        h('div.p2p-room-top',
          h('div', h('div.faint', '房间'), h('div.p2p-code', { 'data-no-tr': '' }, st.code)),
          h('button.btn', { onclick: () => leave() }, icon('x', 16), '退出房间')),
        h('div', { class: `p2p-status ${ok ? 'ok' : ''}`, role: 'status' },
          ok ? h('span', icon('checkCircle', 16), '连上了！') : h('span', h('span.spinner.sm'), PHASE[st.phase] || st.phase),
          st.phase === 'connecting' ? h('div.faint', '一般十几秒；网络比较严格时要久一点，最多等一分半') : null,
          st.phase === 'waiting-host' ? h('div.faint', '让房主在游戏里打开世界，按 Esc →「对局域网开放」。开好后这里会自动变成「连上了」') : null),
        ok ? h('div.p2p-join',
          h('div.row.wrap',
            h('button.btn.primary', { onclick: () => launchJoin() }, icon('play', 16), game ? '再启动一个游戏并进入房间' : '启动游戏并进入房间'),
            h('span.faint', '用'), A.select({ options: versionOptions(), value: joinVersion, onChange: (v) => { joinVersion = v; compared.key = ''; render(); }, width: 240 })),
          h('div.faint.p2p-small', '游戏已经开着：多人游戏 → 局域网里会出现「', h('span', { 'data-no-tr': '' }, st.motd || '房间'), '」；也可以直接添加服务器 ',
            h('code', { 'data-no-tr': '' }, st.address), ' ', h('button.btn.sm', { onclick: () => A.copy(st.address) }, icon('copy', 14), '复制地址')),
          compareBox()) : null,
        warningsBox()),
      membersCard());
  }

  /** 两边都用极光：对比游戏配置，不一样就提醒（三选一在点「启动」时弹） */
  function compareBox() {
    if (!st.hostProfile) return h('div.faint.p2p-small', '房主用的不是极光启动器（或者没发配置信息）：进不去的话，对一下和房主的游戏版本、Mod 是不是一样');
    if (compared.key !== `${joinVersion}`) {
      compared = { key: `${joinVersion}`, diff: null, loading: true };
      api('p2p:compare', joinVersion).then((d) => { compared = { key: `${joinVersion}`, diff: d }; render(); }).catch((e) => { compared = { key: `${joinVersion}`, diff: null, error: e.message }; render(); });
    }
    if (compared.error) return h('div.faint.p2p-small', `没能对比配置：${compared.error}`);
    if (!compared.diff) return h('div.faint.p2p-small', '正在对比你和房主的游戏配置…');
    const d = compared.diff;
    if (d.ok) return h('div.p2p-same.p2p-small', icon('checkCircle', 14), `和房主的配置一样（${d.host.mc}${d.host.loader ? ` · ${loaderName(d.host.loader)}` : ''}，${d.host.mods} 个 Mod）`);
    return h('div.alert.warn.p2p-alert', icon('alert', 16), h('div', diffSummary(d)));
  }

  const loaderName = (l) => `${(A.LOADERS && A.LOADERS[l.type] && A.LOADERS[l.type].name) || l.type} ${l.version || ''}`.trim();

  function diffSummary(d) {
    const out = [];
    if (d.mcDiff) out.push(h('div', `游戏版本不一样：房主 ${d.host.mc}，你 ${d.mine.mc}`));
    if (d.loaderDiff) out.push(h('div', `加载器不一样：房主 ${d.host.loader ? loaderName(d.host.loader) : '原版'}，你 ${d.mine.loader ? loaderName(d.mine.loader) : '原版'}`));
    const blocking = d.missing.filter((m) => m.env !== 'client');
    if (blocking.length) out.push(h('div', `缺 ${blocking.length} 个房主装了的 Mod：`, h('span', { 'data-no-tr': '' }, blocking.slice(0, 6).map((m) => m.name || m.file).join('、')), blocking.length > 6 ? ' 等' : ''));
    if (d.different.length) out.push(h('div', `${d.different.length} 个 Mod 的版本和房主的不一样：`, h('span', { 'data-no-tr': '' }, d.different.slice(0, 6).map((x) => x.host.name || x.host.file).join('、'))));
    const extra = d.extra.filter((m) => !m.clientOnly);
    if (extra.length) out.push(h('div.faint', `你多装了 ${extra.length} 个房主没有的 Mod（只装在客户端的不要紧）`));
    return out;
  }

  async function launchJoin() {
    if (!joinVersion) return;
    let d = compared.diff;
    if (st.hostProfile && !d) { try { d = await api('p2p:compare', joinVersion); } catch { d = null; } }
    if (d && !d.ok) {
      const pick = await mismatchChoice(d);
      if (!pick) return;
      if (pick === 'apply') { await applyHere(joinVersion); return; }
      if (pick === 'copy') { await copyAndApply(d); return; }
    }
    A.launch(joinVersion, { join: st.address, again: true });
  }

  /** 配置和房主不一样：三选一 */
  function mismatchChoice(d) {
    return new Promise((resolve) => {
      let picked = null;
      const opts = [
        { value: 'force', title: '强制进入', desc: '不改配置，直接启动游戏进房间。版本或 Mod 不一样时多半进不去，或者进去就崩' },
        { value: 'apply', title: '在当前配置里补装', desc: d.sameGame ? `不新建配置，在「${A.nm(joinVersion)}」里补上缺的 Mod；版本不同的会把你那份停用（改回来很容易）` : '游戏版本或加载器和房主的不一样，没法在当前配置里补装', disabled: !d.sameGame },
        { value: 'copy', title: '复制一份配置再补装', desc: d.sameGame ? `把「${A.nm(joinVersion)}」复制一份，在新的那份里补上缺的 Mod，原来的配置不动` : `按房主的版本（${d.host.mc}${d.host.loader ? ` · ${loaderName(d.host.loader)}` : ''}）新建一份配置，装上房主的 Mod，复制你的游戏设置` },
      ];
      const list = h('div.p2p-choices');
      const draw = () => A.mount(list, opts.map((o) => A.choice({ title: o.title, desc: o.desc, on: picked === o.value, disabled: o.disabled, onClick: () => { picked = o.value; draw(); } })));
      const m = A.modal({
        title: '你的配置和房主的不一样', size: 'lg', icon: 'alert', level: 'warn',
        body: h('div', h('div.p2p-diff', diffSummary(d)), h('div.section-title', '怎么办？'), list),
        actions: [{ label: '取消', value: null }, { label: '继续', kind: 'primary', onClick: () => { if (!picked) { A.toast({ level: 'warn', text: '先选一个办法' }); return false; } return picked; } }],
        onClose: (r) => resolve(r || null),
      });
      draw();
    });
  }

  async function applyHere(versionId) {
    try {
      await api('p2p:apply', versionId);
      A.toast({ level: 'info', text: '正在补装房主的 Mod，进度在任务中心。装好后再点「启动游戏并进入房间」', duration: 5000 });
      compared.key = '';
    } catch (e) { A.errorToast('补装失败', e); }
  }

  async function copyAndApply(d) {
    const base = `${joinVersion}-联机`;
    let name = base;
    for (let i = 2; state.installed.some((v) => v.id === name); i++) name = `${base}-${i}`;
    try {
      await api('p2p:copyProfile', joinVersion, name);
      A.toast({ level: 'info', text: `正在按房主的配置新建「${A.nm(name)}」，进度在任务中心。建好后这里会自动选上它，再点「启动游戏并进入房间」`, duration: 6000 });
      pendingCopy = name;
    } catch (e) { A.errorToast('新建配置失败', e); }
  }

  function init() {
    build();
    const refresh = A.pageRefresher('multiplayer', render);
    A.listen('p2p:state', (s) => {
      const was = st;
      st = s;
      // 房主刚拿到第一个来加入的人、来加入的人刚连上：不在这一页时提醒一下
      if (state.page !== 'multiplayer' && was && s.role === 'guest' && was.phase !== 'ok' && s.phase === 'ok') A.toast({ level: 'ok', text: '连上房间了，去「一键联机」启动游戏', actions: [{ label: '去看看', onClick: () => A.go('multiplayer') }] });
      if (was && s.role === 'host' && (s.members || []).length > (was.members || []).length && (was.members || []).length) A.toast({ level: 'info', text: `${s.members[s.members.length - 1].name || '有人'} 进了你的房间`, noLog: true });
      A.emit('p2p', s);
      refresh();
    });
    on('installed', () => { if (pendingCopy && state.installed.some((v) => v.id === pendingCopy)) { joinVersion = pendingCopy; pendingCopy = ''; compared.key = ''; } refresh(); });
    on('games', refresh);
    on('config', (c, changed) => { if (A.configMatters(changed) || (changed && changed.p2p)) refresh(); });
    api('p2p:state').then((s) => { st = s; refresh(); }).catch(() => {}); // pitfall-ok：拿不到就当没开房间
  }

  async function show() {
    try { component = await api('p2p:component'); } catch { component = null; }
    try { st = await api('p2p:state'); } catch { /* 用上次的 */ }
    render();
  }

  // 界面测试用（scripts/regress/mp-ui.js）：直接画某个房间状态、打开「配置不一样」的三选一。不碰主进程
  const preview = (s, extra = {}) => {
    st = s;
    if (extra.joinVersion) joinVersion = extra.joinVersion;
    if (extra.diff !== undefined) compared = { key: `${joinVersion}`, diff: extra.diff };
    build();
    render();
  };

  A.pages.multiplayer = { init, show, title: '一键联机', preview, mismatch: (d) => mismatchChoice(d) };
})();
