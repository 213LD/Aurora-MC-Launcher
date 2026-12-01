'use strict';
/**
 * Mod 配置器「只建服务端」的后台（真联网）：
 * - 用配置器的 resolve 算 Fabric 1.21.1 的清单（Fabric API 两边都要，Sodium 只装在客户端）；
 * - 按清单建 Fabric 服务端（真的下载）：mods 里只有 Fabric API，Sodium 记在服务端信息里（「没放进服务端的客户端 Mod」）；
 * - 新建游戏配置「同时建一个服务端」能选哪些类型：纯净版只有原版 / Paper / Purpur；Fabric 有 Mod 服和 Arclight；Forge 还有 Mohist；Quilt 没有混合端
 *   electron scripts/regress/planner-server-real.js（用 node 启动也行，会自己换成 Electron）
 */
if (!process.versions.electron) {
  const r = require('child_process').spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], { stdio: 'inherit', env: process.env, windowsHide: true });
  process.exit(r.status === null ? 1 : r.status);
}

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const H = require('./harness');

const { setup, check, finish } = H;

app.whenReady().then(async () => {
  try {
    setup('planner-server-real');
    H.core('config').load();
    const planner = H.core('planner');
    const fromplan = H.core('server/fromplan');
    const resolved = await planner.resolve({ mc: '1.21.1', loader: 'fabric', items: [{ slug: 'fabric-api', selected: true, source: 'custom' }, { slug: 'sodium', selected: true, source: 'custom' }] });
    const sp = fromplan.split(resolved);
    check('配置器服务端', '清单分开：Fabric API 放进服务端，Sodium 只装在客户端', sp.server.some((i) => i.slug === 'fabric-api') && sp.client.some((i) => i.slug === 'sodium') && !sp.server.some((i) => i.slug === 'sodium'), { server: sp.server.map((i) => i.slug), client: sp.client.map((i) => i.slug) });

    const servers = H.core('server/servers');
    const made = await fromplan.createFromPlan({ name: '配置器服', plan: { mc: '1.21.1', loader: 'fabric' }, resolved, memory: 'auto' }, { update() {} });
    const mods = fs.readdirSync(path.join(servers.dirOf(made.id), 'mods')).filter((f) => f.endsWith('.jar'));
    const meta = await servers.get(made.id);
    check('配置器服务端', '按清单建 Fabric 服务端：mods 里只有 Fabric API，Sodium 记在服务端信息里', mods.length === 1 && /fabric-api/i.test(mods[0]) && meta.type === 'fabric' && meta.mc === '1.21.1' && (meta.clientOnlyMods || []).some((x) => /sodium/i.test(x)), { mods, type: meta.type, clientOnly: meta.clientOnlyMods });
    const bad = await fromplan.createFromPlan({ name: '坏的', plan: { mc: '1.21.1', loader: 'paper' }, resolved }, { update() {} }).then(() => 'ok', (e) => e.message);
    check('配置器服务端', '加载器不是 Mod 加载器（坏数据）就不建', bad !== 'ok' && !fs.existsSync(servers.dirOf('坏的')), bad);

    const { allowed } = require(path.join(H.REPO, 'src', 'main', 'ipc', 'serverafter.js'));
    const v = allowed('vanilla'); const f = allowed('fabric'); const fo = allowed('forge'); const q = allowed('quilt');
    check('配置器服务端', '同时建服务端能选的类型：纯净版没有 Mod 服；Fabric 有 Mod 服和 Arclight；Forge 还有 Mohist；Quilt 没有混合端',
      JSON.stringify(v) === JSON.stringify(['vanilla', 'paper', 'purpur']) && f[0] === 'fabric' && f.includes('arclight') && !f.includes('mohist') && fo.includes('mohist') && q[0] === 'quilt' && !q.includes('arclight'), { v, f, fo, q });
  } catch (e) {
    check('配置器服务端', '跑完没有出错', false, e.stack);
  }
  finish();
});
