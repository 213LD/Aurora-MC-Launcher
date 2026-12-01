'use strict';
/**
 * 怀旧版本的服务端（真联网、真开服）：
 * - 下载：Poseidon（b1.7.3）、Crucible、Thermos（带库）、猫端 1.12.2、1.2.5 以前的原版（内部版从 BetaCraft 存档）都是能打开的 jar
 * - 版本列表：Poseidon 只有 b1.7.3、猫端三个版本、BuildTools 1.8 起、原版（内部版）有 b1.7.3
 * - 开服：Poseidon b1.7.3、原版 1.2.4 用 Java 8 开到「Done」，发 list，停服
 * - 自己给的 jar：复制成 server.jar，原文件不动；不是 jar、太小的不收
 * - 公开版：老原版不下，说清楚让玩家自己给 jar（这一项只在公开版里跑）
 *   electron scripts/regress/server-legacy-real.js（用 node 启动也行，会自己换成 Electron）
 */
if (!process.versions.electron) {
  const r = require('child_process').spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], { stdio: 'inherit', env: process.env, windowsHide: true });
  process.exit(r.status === null ? 1 : r.status);
}

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const H = require('./harness');

const { setup, check, finish, sleep } = H;
const { PUBLIC } = require('./editions');

app.whenReady().then(async () => {
  try {
    setup('server-legacy-real');
    H.core('config').load();
    const servers = H.core('server/servers');
    const create = H.core('server/create');
    const run = H.core('server/run');
    const gv = H.core('server/gameversions');
    const legacy = H.core('server/legacy');
    const task = { update() {}, signal: new AbortController().signal };
    const isJar = (f) => fs.existsSync(f) && fs.readFileSync(f).subarray(0, 2).toString() === 'PK' && fs.statSync(f).size > 100000;

    const made = {};
    for (const [type, mc, extra] of [['poseidon', 'b1.7.3'], ['crucible', '1.7.10'], ['thermos', '1.7.10'], ['catserver', '1.12.2'], ['forge', '1.6.4', { loader: '1.6.4-9.11.1.1345' }], ...(PUBLIC ? [] : [['vanilla', '1.2.4'], ['vanilla', 'b1.7.3']])]) {
      const name = `${type}-${mc}`;
      try {
        const r = await create.create({ name, type, mc, memory: 'auto', ...(extra || {}) }, task);
        made[name] = r.id;
      } catch (e) { made[name] = `ERR ${e.message}`; }
    }
    const jarOk = (n) => typeof made[n] === 'string' && !made[n].startsWith('ERR') && isJar(path.join(servers.dirOf(made[n]), 'server.jar'));
    const f164Dir = made['forge-1.6.4'] && !made['forge-1.6.4'].startsWith('ERR') ? servers.dirOf(made['forge-1.6.4']) : '';
    const f164Ok = !!f164Dir && fs.existsSync(path.join(f164Dir, 'minecraft_server.1.6.4.jar')) && isJar(path.join(f164Dir, 'minecraftforge-universal-1.6.4-9.11.1.1345.jar')) && fs.existsSync(path.join(f164Dir, 'libraries', 'net', 'minecraft', 'launchwrapper', '1.8', 'launchwrapper-1.8.jar'));
    check('怀旧服务端', '下载：Poseidon、Crucible、Thermos、猫端 1.12.2、Forge 1.6.4 都是能打开的 jar；Thermos 和 Forge 1.6.4 的库都准备好了', ['poseidon-b1.7.3', 'crucible-1.7.10', 'thermos-1.7.10', 'catserver-1.12.2'].every(jarOk) && fs.existsSync(path.join(servers.dirOf(made['thermos-1.7.10']), 'libraries')) && f164Ok, made);
    if (!PUBLIC) check('怀旧服务端', '内部版：1.2.4、Beta 1.7.3 的原版服务端从 BetaCraft 存档下下来了，服务端信息里记着来源', jarOk('vanilla-1.2.4') && jarOk('vanilla-b1.7.3') && (await servers.get(made['vanilla-1.2.4'])).build === 'BetaCraft 存档', made);

    const v = {};
    for (const t of ['poseidon', 'catserver', 'spigot', 'vanilla', 'forge']) v[t] = (await gv.supported(t)).versions;
    check('怀旧服务端', '版本列表：Poseidon 只有 b1.7.3；猫端 1.12.2 / 1.16.5 / 1.18.2；BuildTools 有 1.8 和 1.21.1；Forge 有 1.6.4；内部版的原版有 b1.7.3、公开版没有',
      v.poseidon.join() === 'b1.7.3' && v.catserver.length === 3 && v.spigot.includes('1.8') && v.spigot.includes('1.21.1') && v.forge.includes('1.6.4') && (PUBLIC ? !v.vanilla.includes('b1.7.3') : v.vanilla.includes('b1.7.3')), { poseidon: v.poseidon, cat: v.catserver, spigot: v.spigot.length, forge164: v.forge.includes('1.6.4'), oldVanilla: v.vanilla.includes('b1.7.3') });

    // 开服：Poseidon b1.7.3、Forge 1.6.4、Crucible 1.7.10、猫端 1.12.2、原版 1.2.4（Java 8）
    for (const name of ['poseidon-b1.7.3', 'forge-1.6.4', 'crucible-1.7.10', 'catserver-1.12.2', ...(PUBLIC ? [] : ['vanilla-1.2.4'])]) {
      const id = made[name];
      if (!jarOk(name) && !(name === 'forge-1.6.4' && f164Ok)) { check('怀旧服务端', `${name}：开服到 Done`, false, '没下载成'); continue; }
      await servers.writeProps(id, { 'server-ip': '127.0.0.1' }); // 只在本机连，防火墙不会每次都问
      await servers.acceptEula(id); // 测试里替「玩家勾了同意」走同一个接口（界面上要玩家自己勾）
      const t0 = Date.now();
      let st = null;
      try {
        await run.start(id, task);
        for (let i = 0; i < 240; i++) { await sleep(500); st = run.status(id); if (st.ready || st.state === 'crashed' || st.state === 'stopped') break; }
      } catch (e) { st = { error: e.message }; }
      const ok = st && st.ready;
      if (ok) run.command(id, 'list');
      // 等 list 的回答（老版本写 Connected players，新一点的写 players online）
      const answered = () => run.lines(id).lines.some((l) => /players|connected/i.test(l.text) && !/^>/.test(l.text));
      for (let i = 0; ok && i < 50 && !answered(); i++) await sleep(200);
      const lines = run.lines(id).lines.map((l) => l.text);
      check('怀旧服务端', `${name}：用 Java 8 开到 Done（${Math.round((Date.now() - t0) / 1000)} 秒），list 有回应`, ok && lines.some((l) => /players|在线|connected/i.test(l)), { state: st && (st.state || st.error), last: lines.slice(-4) });
      try { run.stop(id); await run.waitStopped(id, 60000); } catch { /* 已经停了 */ }
    }

    // BuildTools：给一个不存在的版本，应该是 BuildTools 自己报错退出（说明真的跑起来了），不是启动 Java 时就出错
    const btDir = path.join(H.BASE, 'server-legacy-real', 'bt-bad');
    fs.mkdirSync(btDir, { recursive: true });
    const javaInfo = await H.core('server/install').javaFor('1.8.8', task);
    const bt = await legacy.buildWithBuildTools({ mc: '0.0.0', dir: btDir, type: 'spigot', java: javaInfo }, task).then(() => 'ok', (e) => e.message);
    check('怀旧服务端', 'BuildTools 真的跑起来了：不存在的版本由它自己报错退出，不是启动 Java 就出错；工作目录不留', /BuildTools 没编出来（退出码 [1-9]/.test(bt) && !/argument|ERR_/.test(bt) && !fs.existsSync(path.join(btDir, '.buildtools')), bt);

    // 自己给的 jar
    const src = path.join(servers.dirOf(made['poseidon-b1.7.3']), 'server.jar');
    const r1 = await create.create({ name: '自己的jar', type: 'custom', mc: 'b1.7.3', jarPath: src, memory: 'auto' }, task).then((x) => x.id, (e) => `ERR ${e.message}`);
    const bad = await create.create({ name: '坏的jar', type: 'custom', mc: '1.21.1', jarPath: path.join(servers.dirOf(made['poseidon-b1.7.3']), 'server.properties') }, task).then(() => 'ok', (e) => e.message);
    check('怀旧服务端', '自己给的 jar：复制成 server.jar、原文件还在；不是 jar 的不收，也不留半个服务端', !String(r1).startsWith('ERR') && isJar(path.join(servers.dirOf(r1), 'server.jar')) && fs.existsSync(src) && bad !== 'ok' && !fs.existsSync(servers.dirOf('坏的jar')), { r1, bad });

    if (PUBLIC) {
      const e = await create.create({ name: '公开版老原版', type: 'vanilla', mc: '1.2.4' }, task).then(() => 'ok', (x) => x.message);
      check('怀旧服务端', '公开版：1.2.5 以前的原版不下，说清楚让玩家自己给 jar', e !== 'ok' && /自己的 jar|自己找/.test(e), e);
    }

    // LuckPerms Mod 版一键安装（2.3.4 遗留真联网验证）
    const lpSrv = await servers.createDir('lp-mod-test');
    await servers.writeMeta(lpSrv.id, { name: lpSrv.id, type: 'fabric', mc: '1.21.1', loader: '0.16.9', launch: { jar: 'fabric-server-launch.jar' }, memory: 'auto', java: 'auto', createdAt: Date.now() });
    const bus = H.ipc();
    const lpRes = await bus.call('servers:installLuckPerms', lpSrv.id);
    const lpDir = path.join(servers.dirOf(lpSrv.id), 'mods');
    const lpFiles = fs.existsSync(lpDir) ? fs.readdirSync(lpDir).filter((f) => /luckperms.*\.jar$/i.test(f)) : [];
    check('权限插件', 'Mod 服一键安装 LuckPerms（Modrinth Fabric 1.21.1）真的下到 mods 里且是有效的 jar',
      lpRes.ok && lpRes.data && Array.isArray(lpRes.data.ok) && lpRes.data.ok.includes('LuckPerms') && lpFiles.length === 1 && isJar(path.join(lpDir, lpFiles[0])),
      { lpRes, lpFiles });
  } catch (e) {
    check('怀旧服务端', '跑完没有出错', false, e.stack);
  }
  try { await H.core('server/run').stopAll(); } catch { /* 已经停了 */ }
  finish();
});
