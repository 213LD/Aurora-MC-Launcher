'use strict';
/**
 * 一键检查 Mod + 按游戏配置生成 Fabric 服务端 + 一键排查和二分排查（真联网、真开服）：
 *   假的 Fabric 1.21.1 配置里放真的 Sodium（只装在客户端）和 Fabric API（两边都要），都从 Modrinth 下载；
 *   一键检查：Sodium 不放、Fabric API 放；按这个配置建 Fabric 服务端：mods 里只有 Fabric API；开服到 Done；停服。
 *   electron scripts/regress/modcheck-real.js（用 node 启动也行，会自己换成 Electron）
 */
// run.js 按改动加跑时用 node 启动：自己换成 Electron 再跑一遍（这个测试要在主进程里跑）
if (!process.versions.electron) {
  const r = require('child_process').spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], { stdio: 'inherit', env: process.env, windowsHide: true });
  process.exit(r.status === null ? 1 : r.status);
}

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const H = require('./harness');

const { setup, ipc, check, finish, sleep } = H;
const MC = '1.21.1';

app.whenReady().then(async () => {
  try {
    setup('modcheck-real');
    H.core('config').load();
    const bus = ipc();
    const call = async (ch, ...a) => { const r = await bus.call(ch, ...a); if (!r.ok) throw Object.assign(new Error(r.error), { reason: r.reason }); return r.data; };
    const tasks = H.core('tasks');
    const waitTask = async (id, ms) => { const t0 = Date.now(); for (;;) { const t = tasks.get(id); if (t && t.status !== 'running') return t.toJSON(); if (Date.now() - t0 > ms) return { status: 'timeout' }; await sleep(500); } }; // pitfall-ok：轮询间隔

    // 假的 Fabric 配置（继承一个假的 1.21.1）
    await H.fakeVersion(MC, { loader: false });
    await H.fakeVersion('FabMods', { extra: { inheritsFrom: MC, libraries: [{ name: 'net.fabricmc:fabric-loader:0.16.9' }] } });
    const mods = H.core('mods');
    const { dir } = await mods.targetDir('FabMods');
    fs.mkdirSync(dir, { recursive: true });
    const modrinth = H.core('modrinth');
    const { downloadFile } = H.core('downloader');
    for (const slug of ['sodium', 'fabric-api']) {
      const v = modrinth.bestVersion(await modrinth.projectVersions(slug, { loader: 'fabric', gameVersion: MC }));
      const f = v.files.find((x) => x.primary) || v.files[0];
      await downloadFile({ urls: [f.url], path: path.join(dir, f.filename), sha1: f.sha1, size: f.size });
    }
    check('检查 Mod', '从 Modrinth 下好了 Sodium 和 Fabric API', fs.readdirSync(dir).length === 2, fs.readdirSync(dir));

    const res = await call('servers:checkMods', 'FabMods');
    const by = (re) => res.mods.find((m) => re.test(m.file));
    const so = by(/sodium/i);
    const fa = by(/fabric-api/i);
    check('检查 Mod', `连上 Modrinth 查了（online）`, res.online === true, res.online);
    check('检查 Mod', 'Sodium：只装在客户端，不放', so && so.verdict === 'client' && so.include === false, so);
    check('检查 Mod', 'Fabric API：放进服务端', fa && fa.verdict === 'server' && fa.include === true, fa);

    // 按这个配置建 Fabric 服务端（带上检查的结果）
    const tid = await call('servers:create', { name: 'Fab服', type: 'fabric', mc: MC, loader: '0.16.9', fromProfile: 'FabMods', memory: 1536, modChoices: Object.fromEntries(res.mods.map((m) => [m.key, m.include])) });
    const t = await waitTask(tid, 900000);
    check('服务端', '按配置建 Fabric 服务端（真下载）', t.status === 'done', t);
    if (t.status !== 'done') { finish(); return; }
    await H.core('server/servers').writeProps('Fab服', { 'server-ip': '127.0.0.1' }); // 测试只在本机连：只监听 127.0.0.1，Windows 防火墙不会每个新 Java 都问一次
    const s = (await call('servers:list')).find((x) => x.id === 'Fab服');
    const smods = fs.readdirSync(path.join(s.dir, 'mods'));
    check('服务端', '服务端的 mods 里只有 Fabric API（Sodium 没放）', smods.length === 1 && /fabric-api/i.test(smods[0]), smods);
    const st0 = await call('servers:syncStatus', 'Fab服');
    check('服务端', '刚建好：不提示同步', st0 && st0.changed === 0, st0);

    await call('servers:acceptEula', 'Fab服', true);
    // Java 用「自动」（按游戏版本挑 Java 21，没有就下载）：这台电脑的 Java 25 太新，Fabric 0.16 认不了
    await call('servers:start', 'Fab服');
    const t0 = Date.now();
    let cur = { state: 'starting' };
    while (cur.state !== 'running' && cur.state !== 'crashed' && cur.state !== 'stopped' && Date.now() - t0 < 600000) { await sleep(1500); cur = (await call('servers:list')).find((x) => x.id === 'Fab服').status; } // pitfall-ok：轮询间隔
    check('服务端', `Fabric 服务端带着 Fabric API 开起来了（${Math.round((Date.now() - t0) / 1000)} 秒）`, cur.state === 'running' && cur.ready, cur.state === 'crashed' ? cur.crash : cur.state);
    if (cur.state === 'running') {
      let tps = null;
      try { tps = await call('servers:tps', 'Fab服'); } catch (e) { tps = { error: e.message }; }
      check('服务端', '查 TPS（tick query）有结果', tps && typeof tps.value === 'number' && tps.value > 0, tps);
      const addrs = await call('servers:addresses', 'Fab服');
      check('服务端', '地址里有本机', addrs[0].address === `127.0.0.1:${cur.port}`, addrs);
      await call('servers:stop', 'Fab服');
      const t2 = Date.now();
      while (cur.state !== 'stopped' && cur.state !== 'crashed' && Date.now() - t2 < 90000) { await sleep(1000); cur = (await call('servers:list')).find((x) => x.id === 'Fab服').status; } // pitfall-ok：轮询间隔
      check('服务端', '停服：退出代码 0', cur.state === 'stopped' && cur.exitCode === 0, cur);
    }
    // 客户端加了一个 Mod：提示同步；同步后服务端有了
    { const v = modrinth.bestVersion(await modrinth.projectVersions('lithium', { loader: 'fabric', gameVersion: MC })); const f = v.files.find((x) => x.primary) || v.files[0]; await downloadFile({ urls: [f.url], path: path.join(dir, 'extra-lithium.jar'), sha1: f.sha1, size: f.size }); }
    const st1 = await call('servers:syncStatus', 'Fab服');
    check('服务端', '客户端多了一个 Mod：提示同步（新增 1 个）', st1 && st1.add.length === 1, st1 && { add: st1.add.map((m) => m.file), update: st1.update.length, remove: st1.remove.length });
    const sid = await call('servers:sync', 'Fab服');
    const st = await waitTask(sid, 120000);
    const after = fs.readdirSync(path.join(s.dir, 'mods'));
    check('服务端', '同步：先备份世界，新 Mod 放进服务端', st.status === 'done' && after.includes('extra-lithium.jar') && fs.existsSync(path.join(s.dir, 'aurora-backups')) && fs.readdirSync(path.join(s.dir, 'aurora-backups')).some((f) => /world-sync-.*\.zip$/.test(f)), { status: st.status, after, backups: fs.existsSync(path.join(s.dir, 'aurora-backups')) ? fs.readdirSync(path.join(s.dir, 'aurora-backups')) : [] });

    // ── 一键排查 + 二分排查：故意放错 Mod ──
    const sdir = path.join(s.dir, 'mods');
    const { ZipWriter: ZW } = H.core('zip');
    const fakeMod = async (file, json, extra = {}) => { const z = await ZW.create(path.join(sdir, file)); await z.addBuffer(json ? 'fabric.mod.json' : 'META-INF/mods.toml', Buffer.from(json ? JSON.stringify(json) : extra.toml)); await z.close(); };
    // 1. 入口类不存在：服务端加载时崩溃（二分排查要找出它）
    await fakeMod('zz-broken-entry.jar', { schemaVersion: 1, id: 'brokenentry', version: '1.0.0', name: 'Broken Entry', environment: '*', entrypoints: { main: ['com.example.DoesNotExist'] }, depends: { fabricloader: '*' } });
    // 2. 只支持 1.20.1；3. 缺前置；4. Forge 的 Mod；5. Sodium（只装在客户端）
    await fakeMod('old-version.jar', { schemaVersion: 1, id: 'oldversion', version: '1.0.0', name: 'Old Version Mod', environment: '*', depends: { minecraft: '1.20.1' } });
    await fakeMod('needs-lib.jar', { schemaVersion: 1, id: 'needslib', version: '1.0.0', name: 'Needs Lib', environment: '*', depends: { nonexistent_lib: '*' } });
    await fakeMod('forge-only.jar', null, { toml: 'modLoader="javafml"\nloaderVersion="[47,)"\n[[mods]]\nmodId="forgeonly"\nversion="1.0"\ndisplayName="Forge Only"\n' });
    fs.copyFileSync(path.join(dir, fs.readdirSync(dir).find((f) => /sodium/i.test(f))), path.join(sdir, 'sodium-on-server.jar'));
    const dg = await call('servers:diagnose', 'Fab服');
    const types = dg.issues.map((i) => i.type);
    check('排查', '一键排查认出：缺前置、MC 版本不符、Forge 的 Mod、只装在客户端的 Sodium', ['missing-dep', 'mc-version', 'loader', 'client-mod'].every((x) => types.includes(x)), dg.issues.map((i) => `${i.type}:${i.title}`));
    // 先把排查认出来的这几个停用（入口类坏了的那个元数据看着正常，静态查不出来，留给二分排查）
    const toOff = {};
    for (const i of dg.issues) if (i.fix && i.fix.kind === 'disable') for (const f of i.fix.files) toOff[f] = false;
    const missingFile = path.join(sdir, 'needs-lib.jar');
    toOff[missingFile] = false;
    await call('servers:setMods', 'Fab服', toOff);
    const dg2 = await call('servers:diagnose', 'Fab服');
    check('排查', '停用以后再排查：这几个不再报', !dg2.issues.some((i) => ['missing-dep', 'mc-version', 'loader', 'client-mod'].includes(i.type)), dg2.issues.map((i) => i.type));
    // 开服：坏入口类让它起不来
    await call('servers:start', 'Fab服');
    const t3 = Date.now();
    cur = { state: 'starting' };
    while (cur.state === 'starting' && Date.now() - t3 < 300000) { await sleep(1500); cur = (await call('servers:list')).find((x) => x.id === 'Fab服').status; } // pitfall-ok：轮询间隔
    check('排查', '放了坏 Mod 的服务端开不起来（crashed）', cur.state === 'crashed', cur.state);
    const before = fs.readdirSync(sdir).sort();
    let br = null;
    let berr = '';
    try { br = await H.core('server/troubleshoot').bisect('Fab服', { update() {}, signal: new AbortController().signal }); } catch (e) { berr = e.message; }
    const bt = { status: br ? 'done' : berr };
    check('排查', `二分排查找到了坏 Mod（Broken Entry），开了 ${br && br.rounds ? br.rounds.length : '?'} 次服`, bt.status === 'done' && br && br.status === 'found' && br.culprits.some((c) => /broken/i.test(c.file)), { status: bt.status, result: br && { status: br.status, culprits: br.culprits, note: br.note } });
    check('排查', '二分排查结束后 Mod 恢复原样（启用、停用和排查前一样）', JSON.stringify(fs.readdirSync(sdir).sort()) === JSON.stringify(before), { before, after: fs.readdirSync(sdir).sort() });
  } catch (e) {
    check('检查 Mod', '测试本身出错', false, e.stack);
  }
  finish();
});
