'use strict';
/*
 * 服务端的管理员和权限组（界面）：
 * - A.serverPerms.firstCard(d, redraw)：第一次开服成功后的卡片——设管理员（OP）、一键设好权限组、以后再说
 * - A.serverPerms.panel(id, redraw)：「权限」页签——左边权限组，右边这一组的人和能用的命令（按插件分组、中文名和用法、建议给哪一级）
 * - A.serverPerms.wizard(id, owner)：一键设好权限组（选模板 → 把人放进各组 → 应用）
 * 命令的中文说明跟启动器一起装（core/server/cmdlib.js），断网也有。服务端开着时马上生效，关着时下次开服生效。
 */
(function () {
  const { h, icon, api } = A;
  const S = { id: '', loading: false, info: null, error: '', draft: null, sel: '', q: '', filter: 'all', open: new Set(), saving: false };
  const OP_LEVELS = [
    ['1', '能在出生点保护范围里放方块、拆方块'],
    ['2', '能用作弊命令：/tp、/gamemode、/give、/time、/weather……'],
    ['3', '能管人：踢出、封禁、设管理员'],
    ['4', '所有命令，包括关服（/stop）。直接用 /op 设的管理员默认是 4 级'],
  ];
  const meName = () => ((A.currentAccount && A.currentAccount()) || {}).name || '';
  const clone = (x) => JSON.parse(JSON.stringify(x || []));
  // 开关：A.toggle 加上不能点、读屏名字；继承 / 全部权限（*）带锁定提示与点击说明
  const sw = (on, fn, { disabled, locked, tip, onLockedClick, label } = {}) => {
    const t = A.toggle(on, fn);
    const inp = t.querySelector('input');
    inp.disabled = !!disabled;
    if (label) inp.setAttribute('aria-label', label);
    if (locked) {
      t.classList.add('pp-sw-locked');
      if (tip) t.setAttribute('data-tip', tip);
      t.addEventListener('click', (e) => {
        e.preventDefault();
        if (onLockedClick) onLockedClick();
      });
    }
    return t;
  };

  async function load(id, force) {
    if (S.id === id && (S.info || S.loading) && !force) return;
    Object.assign(S, { id, loading: true, error: '', info: S.id === id ? S.info : null });
    try {
      const info = await api('servers:perms', id);
      if (S.id !== id) return;
      S.info = info;
      if (!S.draft || force) { S.draft = clone(info.groups); S.sel = (S.draft.find((g) => g.id === S.sel) || S.draft[S.draft.length - 1] || {}).id || ''; }
    } catch (e) { S.error = A.errText(e); }
    S.loading = false;
  }
  const dirtyCount = () => {
    if (!S.info || !S.draft) return 0;
    const a = JSON.stringify(S.info.groups); const b = JSON.stringify(S.draft);
    if (a === b) return 0;
    let n = 0;
    for (const g of S.draft) { const o = S.info.groups.find((x) => x.id === g.id) || { nodes: [], members: [] }; n += g.nodes.filter((x) => !o.nodes.includes(x)).length + o.nodes.filter((x) => !g.nodes.includes(x)).length + g.members.filter((x) => !o.members.includes(x)).length + o.members.filter((x) => !g.members.includes(x)).length; }
    return Math.max(1, n);
  };

  // 一键装 LuckPerms（插件服装插件，Mod 服装 Mod 版），装好要重开服务端
  async function installLp(id, redraw) {
    try {
      const r = await api('servers:installLuckPerms', id);
      if (r.failed && r.failed.length) throw new Error(r.failed[0].error);
      A.toast({ level: 'ok', title: '装好了 LuckPerms', text: '重开一次服务端就能用权限组了' });
      await load(id, true); redraw();
    } catch (e) { A.errorToast('没能装 LuckPerms', e); }
  }

  const opHelp = () => h('div.pp-ops', h('div.p2p-title', '管理员（OP）的 4 个等级'), OP_LEVELS.map(([n, t]) => h('div.pp-op', h('span.pp-op-n', n), h('span', t))));

  // ── 第一次开服成功后的卡片 ──
  function firstCard(d, redraw) {
    if (!d || !d.everReady || d.firstSetupDone) return null;
    if (S.id !== d.id || (!S.info && !S.loading && !S.error)) load(d.id).then(redraw); // 只在还没读的时候读（读完会重画，重画不能再读）
    const i = S.id === d.id ? S.info : null;
    const nameIn = h('input.input.pp-first-name', { value: d.owner || meName(), placeholder: '玩家名', 'aria-label': '要设成管理员的玩家名', 'data-fk': 'pp-first-name', spellcheck: 'false' });
    const done = async () => { try { await api('servers:firstSetup', d.id); A.serverUi.refresh(); } catch (e) { A.errorToast('没能保存', e); } };
    return h('div.card.pp-first',
      h('div.pp-first-head', h('span.pp-first-ico', icon('check', 18)), h('div', { style: { flex: 1, minWidth: 0 } }, h('div.p2p-title', '服务端第一次开起来了'), h('div.faint.p2p-small', '新服最容易忘的两件事，现在一键做好（以后也能在「玩家」「权限」页签里改）'))),
      h('div.pp-first-steps',
        h('div.pp-first-step',
          h('div.pp-step-t', h('b', '①'), ' 设管理员（OP）'),
          d.ownerOpped ? h('div.pp-ok', icon('check', 14), `已经把「${d.owner}」设成管理员`)
            : h('div.row.pp-first-row', nameIn, h('button.btn.sm.primary', { onclick: async (e) => {
              const n = nameIn.value.trim();
              if (!/^[A-Za-z0-9_]{1,16}$/.test(n)) { A.toast({ level: 'warn', text: '玩家名只能是 1~16 个字母、数字、下划线' }); return; }
              e.currentTarget.disabled = true;
              try {
                const res = await api('servers:adminAct', d.id, 'op', n);
                if (res && res.note) A.toast({ level: 'warn', text: res.note, duration: 8000 });
                else A.toast({ level: 'ok', text: `「${n}」现在是管理员了` });
                A.serverUi.refresh();
              } catch (err) { A.errorToast('没能设管理员', err); }
              e.currentTarget.disabled = false;
            } }, icon('shield', 14), '设为管理员')),
          h('div.faint.p2p-small', '默认填你现在登录的账户；服务端开着时马上生效')),
        h('div.pp-first-step',
          h('div.pp-step-t', h('b', '②'), ' 设权限组'),
          !i ? h('div.faint.p2p-small', h('span.spinner.xs'), ' 正在看装了哪些插件…')
            : i.plugin ? h('div.row.pp-first-row', h('button.btn.sm.primary', { onclick: () => wizard(d.id, d.owner || meName()) }, icon('users', 14), '一键设好权限组'))
              : i.kind === 'vanilla' ? h('div.faint.p2p-small', '原版服务端没有权限组，只有管理员（OP）的 4 个等级')
                : h('div.row.pp-first-row', h('button.btn.sm', { 'data-net': '', onclick: () => installLp(d.id, redraw) }, icon('download', 14), '一键装 LuckPerms'), h('span.faint.p2p-small', '权限插件，装好重开一次就能设')),
          h('div.faint.p2p-small', '玩家、协管、管理员分开：谁能 /home、谁能踢人、谁能回档'))),
      h('div.pp-first-foot', h('button.btn.sm.ghost', { onclick: done }, '以后再说'), h('button.btn.sm', { onclick: done }, '都做好了')));
  }

  // ── 一键设好权限组 ──
  async function wizard(id, owner) {
    const body = h('div');
    const m = A.modal({ title: '一键设好权限组', icon: 'users', size: 'xl', steps: { items: ['选模板', '把人放进各组'], current: 0 }, body, actions: [] });
    const TPL = [
      ['friends', '朋友一起玩', '两组：玩家、管理员。人少、互相信任', true],
      ['survival', '生存服', '四组：玩家、协管、管理员、服主。协管能踢人、查回档，不能改世界', false],
      ['blank', '从空白开始', '只有玩家组，自己在「权限」页签里加', false],
    ];
    let tpl = 'friends';
    let groups = null;
    const step1 = () => {
      m.setSteps({ items: ['选模板', '把人放进各组'], current: 0 });
      A.mount(body, h('div',
        h('div.srv-wz-lead', h('div.srv-wz-title', '选一个模板'), h('div.srv-wz-sub', '每组能用哪些命令按「建议」先放好，之后在「权限」页签里还能改')),
        h('div.choices.srv-wz-2', TPL.map(([k, t, d2, rec]) => A.choice({ title: t, desc: d2, on: tpl === k, badge: rec ? h('span.badge.accent', '推荐') : null, onClick: () => { tpl = k; step1(); } })))));
      m.setActions([{ label: '取消', value: null, left: true }, { label: '下一步', kind: 'primary', onClick: async () => {
        try { groups = await api('servers:permsTemplate', id, tpl, owner); step2(); } catch (e) { A.errorToast('没能生成权限组', e); }
        return false;
      } }]);
    };
    const step2 = () => {
      m.setSteps({ items: ['选模板', '把人放进各组'], current: 1 });
      const libs = (S.id === id && S.info ? S.info.libs : []);
      const zhOf = (node) => { for (const l of libs) { const c = l.cmds.find((x) => x.node === node); if (c) return c.zh; } return ''; };
      A.mount(body, h('div',
        h('div.srv-wz-lead', h('div.srv-wz-title', '把人放进各组'), h('div.srv-wz-sub', '填玩家名，回车加进去；玩家不在线也能先填。上面一组有下面一组的全部权限')),
        h('div.pp-cols', groups.map((g) => {
          const inp = h('input.input.sm', { placeholder: '玩家名，回车', 'aria-label': `加进${g.name}`, onkeydown: (e) => { if (e.key !== 'Enter') return; const n = inp.value.trim(); if (/^[A-Za-z0-9_]{1,16}$/.test(n) && !g.members.includes(n)) { groups.forEach((x) => { x.members = x.members.filter((y) => y !== n); }); g.members.push(n); step2(); } } });
          const can = [...new Set(g.nodes.map(zhOf).filter(Boolean))];
          return h('div.pp-col',
            h('div.pp-col-t', h('b', g.name), g.level === 'player' ? h('span.faint.p2p-small', '新来的人自动在这一组') : null),
            h('div.pp-chips', g.level === 'player' ? h('span.pp-chip.all', '所有人') : null, g.members.map((n) => h('span.pp-chip', h('span', { 'data-no-tr': '' }, n), h('button', { type: 'button', 'aria-label': `把 ${n} 移出`, onclick: () => { g.members = g.members.filter((x) => x !== n); step2(); } }, icon('x', 12))))),
            g.level === 'player' ? null : inp,
            h('div.pp-can', g.nodes.includes('*') ? '所有命令' : can.length ? `能用：${can.slice(0, 6).join('、')}${can.length > 6 ? ` 等 ${can.length} 个` : ''}` : '和下面一组一样'));
        }))));
      const people = groups.reduce((a, g) => a + g.members.length, 0);
      m.setActions([{ label: '取消', value: null, left: true }, { label: '上一步', kind: 'ghost', onClick: () => { step1(); return false; } },
        { label: `应用（建 ${groups.length} 个组、分 ${people} 个人）`, kind: 'primary', onClick: async () => {
          try {
            const r = await api('servers:setPerms', id, groups);
            A.toast({ level: 'ok', title: '权限组设好了', text: r.applied ? `服务端开着，${r.applied} 条已经生效` : '服务端关着：下次开服开好后自动设好' });
            await api('servers:firstSetup', id).catch(() => {}); // pitfall-ok：第一次开服的卡片收不起来也不影响
            await load(id, true); A.serverUi.refresh();
            return true;
          } catch (e) { A.errorToast('没能设权限组', e); return false; }
        } }]);
    };
    await load(id);
    step1();
  }

  // ── 「权限」页签 ──
  function panel(id, redraw) {
    if (S.id !== id || (!S.info && !S.loading && !S.error)) { load(id).then(redraw); }
    if (!S.info) return h('div.card', S.error ? A.errInline('权限组读不出来', { message: S.error }) : h('div.row', h('span.spinner.sm'), h('span.muted', '正在读权限组…')));
    const i = S.info;
    if (!i.plugin) return noPlugin(id, i, redraw);
    if (!S.draft.length) {
      return h('div.card.pp-empty', h('span.pp-empty-ico', icon('users', 22)),
        h('div.p2p-title', `装了 ${i.plugin === 'luckperms' ? 'LuckPerms' : i.plugin === 'pex' ? 'PermissionsEx' : 'GroupManager'}，还没用启动器设过权限组`),
        h('div.faint', '一键按模板建好玩家、协管、管理员这些组，每组能用的命令先按建议放好'),
        h('button.btn.primary', { onclick: () => wizard(id, i.owner || meName()) }, icon('users', 16), '一键设好权限组'));
    }
    const g = S.draft.find((x) => x.id === S.sel) || S.draft[0];
    const order = ['player', 'helper', 'admin', 'owner'];
    const below = S.draft.filter((x) => order.indexOf(x.level) < order.indexOf(g.level));
    const inherited = new Set(below.flatMap((x) => x.nodes));
    const n = dirtyCount();
    const dirtyChanged = () => redraw();
    const groupBtn = (x) => h('button', { type: 'button', class: `pp-group ${x.id === g.id ? 'on' : ''}`, onclick: () => { S.sel = x.id; redraw(); } },
      h('div.pp-group-t', h('b', x.name), x.nodes.includes('*') ? h('span.badge.warn', '全部') : null),
      h('div.faint.p2p-small', x.level === 'player' ? '新来的人自动在这一组' : `${x.members.length} 个人`));
    const addIn = h('input.input.sm', { placeholder: '加玩家，回车', 'aria-label': `把玩家加进${g.name}`, 'data-fk': 'pp-add', onkeydown: (e) => {
      if (e.key !== 'Enter') return;
      const v = e.target.value.trim();
      if (!/^[A-Za-z0-9_]{1,16}$/.test(v)) { A.toast({ level: 'warn', text: '玩家名只能是 1~16 个字母、数字、下划线' }); return; }
      S.draft.forEach((x) => { x.members = x.members.filter((y) => y !== v); });
      g.members.push(v); dirtyChanged();
    } });
    const q = S.q.toLowerCase();
    const match = (c) => !q || `${c.cmd} ${c.zh} ${c.desc}`.toLowerCase().includes(q);
    const row = (c) => {
      const inh = inherited.has(c.node);
      const srcGroup = inh ? below.find((x) => x.nodes.includes(c.node)) : null;
      const isWild = !inh && g.nodes.includes('*');
      const locked = inh || isWild;
      const on = inh || g.nodes.includes(c.node) || isWild;
      if (S.filter === 'on' && !on) return null;
      if (S.filter === 'off' && on) return null;
      const lvl = (i.levels.find((l) => l.id === c.level) || {}).name;
      const open = S.open.has(c.node + c.cmd);
      const tip = inh && srcGroup
        ? `从「${srcGroup.name}」继承，不能在这里单独关闭；请切到「${srcGroup.name}」组修改`
        : isWild ? `「${g.name}」拥有全部权限（*），所有命令默认开启且不能单独关闭` : '';
      const onLockedClick = () => {
        if (inh && srcGroup) {
          A.toast({
            level: 'info', duration: 5000,
            text: `「${c.zh}」是从「${srcGroup.name}」继承的，当前组不能单独关闭`,
            actions: [{ label: `去「${srcGroup.name}」组`, onClick: () => { S.sel = srcGroup.id; redraw(); } }],
          });
        } else if (isWild) {
          A.toast({ level: 'info', duration: 4000, text: `「${g.name}」拥有全部权限（*），所有命令默认开启且不能在这里单独关闭某一条` });
        }
      };
      return h('div', { class: `pp-row ${on ? 'on' : ''} ${locked ? 'locked' : ''}` },
        sw(on, (v) => { if (locked) return; g.nodes = v ? [...g.nodes, c.node] : g.nodes.filter((x) => x !== c.node); dirtyChanged(); }, { disabled: locked, locked, tip, onLockedClick, label: `${c.zh}：${g.name}能不能用` }),
        h('code.pp-cmd', c.cmd),
        h('div.pp-row-body',
          h('div.pp-row-title', h('b', c.zh),
            inh && srcGroup ? h('button', { type: 'button', class: 'pp-inh-link', 'data-tip': `点此切换到「${srcGroup.name}」组修改这项权限`, onclick: () => { S.sel = srcGroup.id; redraw(); } }, `从「${srcGroup.name}」继承`) : null,
            isWild ? h('span.faint.p2p-small', '（全部权限 *）') : null),
          h('div.faint.p2p-small', c.desc)),
        h('span', { class: `badge pp-lvl ${c.level}`, 'data-tip': '建议给哪一级' }, `建议：${lvl}`),
        h('button.btn.sm.icon.ghost', { type: 'button', 'aria-label': open ? '收起用法' : '看用法', 'aria-expanded': String(open), onclick: () => { if (open) S.open.delete(c.node + c.cmd); else S.open.add(c.node + c.cmd); redraw(); } }, icon(open ? 'chevronUp' : 'chevronDown', 14)),
        open ? h('div.pp-more', h('div', h('span.faint', '用法：'), h('code', c.cmd)), c.ex ? h('div', h('span.faint', '例子：'), h('code', c.ex)) : null, h('div', h('span.faint', '权限节点：'), h('code', { 'data-no-tr': '' }, c.node)), h('div.faint.p2p-small', '说明来自启动器自带的中文命令库')) : null);
    };
    const headSub = g.level === 'player'
      ? '所有玩家都在这一组'
      : g.nodes.includes('*')
        ? '拥有全部权限（*），所有命令默认开启且无法单独关闭'
        : `自动继承「${below.map((x) => x.name).join(' / ')}」的全部权限；带锁的开关需到对应的低级组里关闭`;
    const suggest = () => { const lv = order.indexOf(g.level); g.nodes = [...new Set([...g.nodes.filter((x) => x === '*'), ...i.libs.flatMap((l) => l.cmds.filter((c) => order.indexOf(c.level) === lv || (lv === order.indexOf(S.draft[S.draft.length - 1].level) && order.indexOf(c.level) > lv)).map((c) => c.node))])]; dirtyChanged(); };
    return h('div.pp-wrap',
      h('div.pp-layout',
        h('div.card.pp-side', h('div.section-title', '权限组'), S.draft.map(groupBtn),
          h('button.btn.sm.ghost', { onclick: () => wizard(id, i.owner || meName()) }, icon('sparkles', 14), '按模板重新设')),
        h('div.card.pp-main',
          h('div.pp-head', h('div', { style: { flex: 1, minWidth: 0 } }, h('div.p2p-title', g.name), h('div.faint.p2p-small', headSub)),
            h('button.btn.sm', { onclick: suggest }, icon('sparkles', 14), '按建议设')),
          g.level === 'player' ? null : h('div.pp-members', h('div.pp-chips', g.members.map((x) => h('span.pp-chip', h('span', { 'data-no-tr': '' }, x), h('button', { type: 'button', 'aria-label': `把 ${x} 移出`, onclick: () => { g.members = g.members.filter((y) => y !== x); dirtyChanged(); } }, icon('x', 12))))), addIn),
          h('div.pp-tools', h('input.input.sm.pp-q', { type: 'search', value: S.q, placeholder: '搜命令（中文、英文都行）', 'aria-label': '搜命令', 'data-fk': 'pp-q', oninput: (e) => { S.q = e.target.value; redraw(); } }),
            A.seg([{ value: 'all', label: '全部' }, { value: 'on', label: '能用' }, { value: 'off', label: '不能用' }], S.filter, (v) => { S.filter = v; redraw(); })),
          i.libs.map((l) => {
            const rows = l.cmds.filter(match).map(row).filter(Boolean);
            return rows.length ? h('div.pp-sec', h('div.pp-sec-t', icon(l.key === 'minecraft' ? 'gamepad' : 'puzzle', 14), h('b', l.zh)), rows) : null;
          }),
          i.extra.length ? h('details.pp-extra', h('summary', `其他插件的命令（插件自己写的说明，${i.extra.reduce((a, x) => a + x.cmds.length, 0)} 条）`),
            i.extra.map((x) => h('div.pp-sec', h('div.pp-sec-t', h('b', { 'data-no-tr': '' }, x.plugin)), x.cmds.slice(0, 40).map((c) => h('div.pp-row.ro', h('code.pp-cmd', c.cmd), h('div.faint.p2p-small', { 'data-no-tr': '' }, c.desc || c.usage || '')))))) : null)),
      h('div.srv-save-bar',
        h('div.srv-save-note', icon('info', 14), n ? h('span.srv-save-dirty', `改了 ${n} 处 · ${i.running ? '服务端开着，保存后马上生效' : '服务端关着：保存后下次开服生效'}`) : h('span', i.pending ? `有 ${i.pending} 条等下次开服时设好` : '改好后点「保存」')),
        h('button.btn.sm', { disabled: !n || S.saving, onclick: () => { S.draft = clone(S.info.groups); redraw(); } }, '放弃改动'),
        h('button.btn.sm.primary', { disabled: !n || S.saving, onclick: async () => {
          S.saving = true; redraw();
          try { const r = await api('servers:setPerms', id, S.draft); A.toast({ level: 'ok', text: r.applied ? `${r.applied} 条已经生效` : '记下了，下次开服开好后自动设好' }); await load(id, true); } catch (e) { A.errorToast('没能保存', e); }
          S.saving = false; redraw();
        } }, icon('save', 14), '保存')));
  }

  function noPlugin(id, i, redraw) {
    const vanilla = i.kind === 'vanilla';
    return h('div.pp-wrap',
      h('div.card.pp-empty',
        h('span.pp-empty-ico', icon('shield', 22)),
        h('div.p2p-title', vanilla ? '原版服务端只有管理员（OP）' : '还没装权限插件'),
        h('div.faint', vanilla ? '想分玩家、协管、管理员，要用插件服（Paper、Purpur）或者 Mod 服装 LuckPerms' : `权限组要靠权限插件。推荐 LuckPerms：用的人最多，${i.kind === 'mod' ? '有 Fabric / Forge / NeoForge 的 Mod 版' : '插件服都能用'}；装好重开一次服务端就能设`),
        vanilla ? null : h('button.btn.primary', { 'data-net': '', onclick: () => installLp(id, redraw) }, icon('download', 16), '一键装 LuckPerms'),
        opHelp()),
      h('div.card', h('div.section-title', '原版命令'), i.libs.filter((l) => l.key === 'minecraft').flatMap((l) => l.cmds.map((c) => h('div.pp-row.ro', h('code.pp-cmd', c.cmd), h('div.pp-row-body', h('b', c.zh), h('div.faint.p2p-small', c.desc)), h('span', { class: `badge pp-lvl ${c.level}` }, `建议：${(i.levels.find((x) => x.id === c.level) || {}).name}`))))));
  }

  // 换了服务端、页面重画时用
  const reset = (id) => { if (S.id !== id) Object.assign(S, { id: '', info: null, draft: null, sel: '', q: '', filter: 'all', open: new Set() }); };
  A.serverPerms = { firstCard, panel, wizard, reset, dirty: () => dirtyCount() > 0, _state: S };
})();
