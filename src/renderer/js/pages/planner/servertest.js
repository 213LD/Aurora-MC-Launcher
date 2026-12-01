'use strict';
/* Mod 配置器：只建服务端时的第 4 步：试开一次服务端（开到「Done」就关），开不起来时说原因、去服务端页面一键排查 */
(function () {
  const { h, icon, api } = A;
  const K = A.plannerKit;
  const { P, save } = K;
  const LIMIT = 6 * 60 * 1000; // 大的 Mod 服第一次开要生成世界，最多等 6 分钟

  async function runServerTest() {
    const id = P.plan.serverId;
    if (!id || P.serverTesting) return;
    let d;
    try { d = await api('servers:get', id); } catch (e) { P.serverTest = { ok: false, error: A.errText(e) }; renderServerTest(); return; }
    // 第一次开服前要玩家自己同意 EULA（启动器不替玩家同意）
    if (!d.eula && !(await A.serverUi.eulaModal(id))) { P.serverTest = { ok: false, cancelled: true }; renderServerTest(); return; }
    P.serverTesting = true; P.serverTest = null;
    renderServerTest();
    const t0 = Date.now();
    try {
      await api('servers:start', id);
      for (;;) {
        await new Promise((r) => setTimeout(r, 1000));
        const st = (await api('servers:get', id)).status || {};
        if (st.state === 'running' && st.ready) { P.serverTest = { ok: true, secs: Math.round((Date.now() - t0) / 1000) }; await api('servers:stop', id).catch(() => {}); break; } // pitfall-ok：试开成功后关服，关不掉也不影响结果
        if (st.state === 'crashed' || st.state === 'stopped') { P.serverTest = { ok: false, crash: st.crash || null }; break; }
        if (Date.now() - t0 > LIMIT) { P.serverTest = { ok: false, timeout: true }; await api('servers:stop', id).catch(() => {}); break; } // pitfall-ok：超时了先关掉，结果照样报
        if (P.step !== 4) { P.serverTest = null; break; } // 离开了这一步：服务端照样开着，去服务端页面看
      }
    } catch (e) { P.serverTest = { ok: false, error: A.errText(e) }; }
    P.serverTesting = false;
    P.plan.serverTested = !!(P.serverTest && P.serverTest.ok);
    save();
    renderServerTest();
  }

  const goServer = () => { A.go('servers'); A.serverUi.openServer(P.plan.serverId); };

  function renderServerTest() {
    if (P.step !== 4) return;
    const id = P.plan.serverId;
    const t = P.serverTest;
    const client = P.plan.clientOnly || [];
    A.mount(K.body,
      h('div.card.install-card',
        h('div.row', { style: { gap: '16px' } },
          h('div.srv-hero-ico', icon('server', 22)),
          h('div', { style: { flex: 1 } },
            h('div', { style: { fontSize: '18px', fontWeight: 750 }, 'data-no-tr': '' }, id),
            h('div.muted', `Minecraft ${P.plan.mc} · ${A.LOADERS[P.plan.loader].name} 服务端`)),
          t && t.ok ? h('span.badge.ok', icon('check', 12), '能开起来') : null),
        client.length ? A.alert({ level: 'info', compact: true, className: 'srv-wz-gap', title: `${client.length} 个只装在客户端的 Mod 没放进服务端`, text: `${A.nmJoin(client.slice(0, 8))}${client.length > 8 ? ' 等' : ''}：朋友的游戏里可以装，服务端不用` }) : null),
      P.serverTesting ? h('div.card.testing', h('div.row', h('span.spinner'), h('b', '正在试开服务端…')), h('div.faint', '第一次开要生成世界，Mod 多的话要一两分钟；开到「Done」就自动关掉'))
        : t && t.ok ? A.alert({ level: 'ok', title: `服务端能开起来（${t.secs} 秒）`, text: '已经关掉了。去服务端页面开服，把地址发给朋友就能一起玩', actions: [h('button.btn.sm.primary', { onclick: goServer }, icon('server', 14), '去服务端')] })
          : t && !t.cancelled ? A.alert({ level: 'crit', title: t.timeout ? '等了 6 分钟还没开起来' : '服务端没开起来',
            text: (t.crash && t.crash.reasons && t.crash.reasons.length ? t.crash.reasons.map((r) => r.reason).join('；') : t.error) || '看服务端页面的控制台，或者用一键排查找出问题 Mod',
            actions: [h('button.btn.sm', { onclick: goServer }, icon('search', 14), '去服务端一键排查'), h('button.btn.sm.ghost', { onclick: () => runServerTest() }, '再试一次')] }) : null,
      h('div.pl-foot',
        h('div.spacer'),
        h('button.btn', { onclick: goServer }, icon('server', 16), '去服务端'),
        h('button.btn.primary.lg', { disabled: P.serverTesting, onclick: () => runServerTest() }, icon('play', 18), t ? '再试开一次' : '试开一次服务端')));
  }

  Object.assign(K, { renderServerTest, runServerTest });
})();
