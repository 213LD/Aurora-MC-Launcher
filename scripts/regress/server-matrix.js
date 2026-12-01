'use strict';
/**
 * 服务端版本矩阵（真联网、真开服，跑一遍要很久，不在 npm test 里）：各种游戏版本 × 服务端类型 × Java 都建一遍、开到「Done」、
 * 停服（退出代码 0）、删掉。Java 用「自动」：按游戏版本挑 8 / 17 / 21 / 25，没有就下载官方运行时（下载一次，后面的组合共用）。
 * 远古版本（没有官方服务端）要说清楚原因、不留下半个服务端。
 *   electron scripts/regress/server-matrix.js              全部
 *   AURORA_MATRIX=vanilla:1.12.2,forge:1.20.1 electron …   只跑这几个
 */
// run.js 用 node 启动时：自己换成 Electron 再跑一遍（这个测试要在主进程里跑）
if (!process.versions.electron) {
  const r = require('child_process').spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], { stdio: 'inherit', env: process.env, windowsHide: true });
  process.exit(r.status === null ? 1 : r.status);
}

const { app } = require('electron');
const H = require('./harness');

const { setup, ipc, check, finish, sleep } = H;

const ALL = [
  // 远古、怀旧：没有官方服务端的要说清楚
  'none:rd-132211', 'none:a1.0.4', 'none:b1.7.3', 'none:1.0',
  // 原版（Java 8 → 17 → 21 → 最新）
  'vanilla:1.2.5', 'vanilla:1.4.7', 'vanilla:1.6.4', 'vanilla:1.7.10', 'vanilla:1.8.9', 'vanilla:1.12.2', 'vanilla:1.16.5', 'vanilla:1.18.2', 'vanilla:1.20.1', 'vanilla:latest',
  // 加载器
  'forge:1.7.10', 'forge:1.12.2', 'forge:1.16.5', 'forge:1.20.1', 'neoforge:1.21.1', 'fabric:1.14.4', 'fabric:1.20.1', 'quilt:1.20.1',
  // 插件服、混合端
  'paper:1.20.1', 'purpur:1.21.1', 'mohist:1.20.1', 'arclight:1.20.1',
];
const pickList = (process.env.AURORA_MATRIX || '').split(',').map((x) => x.trim()).filter(Boolean);

app.whenReady().then(async () => {
  try {
    setup('server-matrix');
    H.core('config').load();
    const bus = ipc();
    const call = async (ch, ...a) => { const r = await bus.call(ch, ...a); if (!r.ok) throw Object.assign(new Error(r.error), { reason: r.reason }); return r.data; };
    const tasks = H.core('tasks');
    const waitTask = async (id, ms) => { const t0 = Date.now(); for (;;) { const t = tasks.get(id); if (t && t.status !== 'running') return t.toJSON(); if (Date.now() - t0 > ms) return { status: 'timeout' }; await sleep(1000); } }; // pitfall-ok：轮询间隔
    const versions = H.core('versions');
    let latest = '';
    try { latest = (await versions.getManifest()).latest.release; } catch { latest = ''; }
    const combos = (pickList.length ? pickList : ALL).map((c) => c.replace(':latest', `:${latest}`));
    for (const combo of combos) {
      const [type, mc] = combo.split(':');
      const name = `M-${type}-${mc}`.replace(/[^\w.-]/g, '_');
      const t0 = Date.now();
      try {
        if (type === 'none') {
          let err = '';
          try {
            const id = await call('servers:create', { name, type: 'vanilla', mc, memory: 1024 });
            const t = await waitTask(id, 600000);
            err = t.error || (t.status === 'done' ? '建好了' : t.status);
          } catch (e) { err = e.message; }
          const left = (await call('servers:list')).some((s) => s.id === name);
          check('矩阵', `${mc}：没有官方服务端，说清楚原因、不留下半个服务端`, /没有官方服务端|没有找到游戏版本/.test(err) && !left, { err, left });
          continue;
        }
        const opts = { name, type, mc, memory: 2048 };
        if (['fabric', 'quilt', 'forge', 'neoforge'].includes(type)) {
          const list = await H.core('loaders').list(type, mc);
          const best = list.find((x) => x.recommended) || list.find((x) => x.stable) || list[0];
          if (!best) { check('矩阵', `${combo}：找到加载器版本`, false, list.length); continue; }
          opts.loader = best.full || best.version;
        }
        const id = await call('servers:create', opts);
        const t = await waitTask(id, 1800000);
        if (t.status !== 'done') { check('矩阵', `${combo}：建好（${Math.round((Date.now() - t0) / 1000)} 秒）`, false, t.error || t.status); continue; }
        await H.core('server/servers').writeProps(name, { 'server-ip': '127.0.0.1' }); // 测试只在本机连：只监听 127.0.0.1，Windows 防火墙不会每个新 Java 都问一次
        await call('servers:acceptEula', name, true);
        await call('servers:start', name);
        const t1 = Date.now();
        let st = { state: 'starting' };
        while (st.state === 'starting' && Date.now() - t1 < 900000) { await sleep(2000); st = (await call('servers:list')).find((x) => x.id === name).status; } // pitfall-ok：轮询间隔
        const lines = (await call('servers:lines', name, 0)).lines.map((l) => l.text);
        const java = (lines.find((l) => /Java|java version/i.test(l)) || '').slice(0, 80);
        const ok = st.state === 'running' && st.ready;
        check('矩阵', `${combo}：开到 Done（建 ${Math.round((t1 - t0) / 1000)} 秒，开 ${Math.round((Date.now() - t1) / 1000)} 秒）`, ok, ok ? java : { state: st.state, crash: st.crash, tail: lines.slice(-12) });
        if (st.state === 'running' || st.state === 'starting') {
          await call('servers:stop', name, st.state === 'starting');
          const t2 = Date.now();
          while (!['stopped', 'crashed'].includes(st.state) && Date.now() - t2 < 120000) { await sleep(1000); st = (await call('servers:list')).find((x) => x.id === name).status; } // pitfall-ok：轮询间隔
          if (ok) check('矩阵', `${combo}：停服（存世界、退出代码 0）`, st.state === 'stopped' && st.exitCode === 0, { state: st.state, exitCode: st.exitCode });
        }
        await call('servers:remove', name).catch((e) => check('矩阵', `${combo}：删除`, false, e.message));
      } catch (e) {
        check('矩阵', `${combo}：测试本身出错`, false, e.stack);
      }
    }
  } catch (e) {
    check('矩阵', '测试本身出错', false, e.stack);
  }
  finish();
});
