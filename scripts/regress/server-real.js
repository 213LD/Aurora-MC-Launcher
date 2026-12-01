'use strict';
/**
 * 服务端真机测试（要联网、要 Java 21+）：真的下载原版服务端，经 IPC 走一遍玩家会做的事。
 *   新建（下载、校验、server.properties、start.bat）→ 没同意 EULA 开不了 → 同意 → 开服到「Done」→ 发命令 list →
 *   常用命令的回显 → 停服（存世界、退出代码 0）→ 日志中心里有这一局（标成服务端）→ 端口被占自动换 →
 *   备份世界 → 导出 zip（不带启动器自己的备份）→ 把服务端程序弄坏再开：认出「文件不完整」→ 重新安装后又能开。
 * Java：AURORA_TEST_JAVA 指定，不指定就用这台电脑 PATH 里的 java（只读用）。
 *   electron scripts/regress/server-real.js
 */
// run.js 按改动加跑时用 node 启动：自己换成 Electron 再跑一遍（这个测试要在主进程里跑）
if (!process.versions.electron) {
  const r = require('child_process').spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], { stdio: 'inherit', env: process.env, windowsHide: true });
  process.exit(r.status === null ? 1 : r.status);
}

const fs = require('fs');
const path = require('path');
const net = require('net');
const { execFileSync } = require('child_process');
const { app } = require('electron');
const H = require('./harness');

const { setup, ipc, check, finish, sleep } = H;
const MC = process.env.AURORA_TEST_SERVER_MC || '1.21.1';
// 别的类型：AURORA_TEST_SERVER_TYPE=fabric / paper / purpur / forge / neoforge / quilt（Fabric、Quilt、Forge、NeoForge 还要 AURORA_TEST_SERVER_LOADER）
const TYPE = process.env.AURORA_TEST_SERVER_TYPE || 'vanilla';
const LOADER = process.env.AURORA_TEST_SERVER_LOADER || '';

function systemJava() {
  if (process.env.AURORA_TEST_JAVA) return process.env.AURORA_TEST_JAVA;
  try { return execFileSync('where', ['java'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/)[0].trim(); } catch { return ''; }
}

app.whenReady().then(async () => {
  try {
    setup('server-real');
    H.core('config').load();
    const bus = ipc();
    const call = async (ch, ...a) => { const r = await bus.call(ch, ...a); if (!r.ok) throw Object.assign(new Error(r.error), { reason: r.reason }); return r.data; };
    const tasks = H.core('tasks');
    const waitTask = async (id, ms) => { const t0 = Date.now(); for (;;) { const t = tasks.get(id); if (t && t.status !== 'running') return t.toJSON(); if (Date.now() - t0 > ms) return { status: 'timeout' }; await sleep(500); } }; // pitfall-ok：轮询间隔

    // ── 新建 ──
    const tid = await call('servers:create', { name: '真机测试服', type: TYPE, mc: MC, loader: LOADER, memory: 1536 });
    const t = await waitTask(tid, 600000);
    check('服务端', `新建 ${TYPE} ${MC} 服务端（真下载、校验）`, t.status === 'done', t);
    if (t.status !== 'done') { finish(); return; }
    await H.core('server/servers').writeProps('真机测试服', { 'server-ip': '127.0.0.1' }); // 测试只在本机连：只监听 127.0.0.1，Windows 防火墙不会每个新 Java 都问一次
    const list = await call('servers:list');
    const s = list.find((x) => x.id === '真机测试服');
    const dir = s && s.dir;
    check('服务端', '列表里有它；服务端程序、start.bat、server.properties 都在', !!s && ['start.bat', 'server.properties'].every((f) => fs.existsSync(path.join(dir, f))) && (!s.launch.jar || fs.existsSync(path.join(dir, s.launch.jar))), s);
    const props = fs.readFileSync(path.join(dir, 'server.properties'), 'utf8');
    check('服务端', 'server.properties：端口、正版验证按「允许离线玩家」默认关掉、MOTD', /server-port=\d+/.test(props) && /online-mode=false/.test(props) && /motd=/.test(props), props);
    check('服务端', '没有替玩家写 eula.txt', !fs.existsSync(path.join(dir, 'eula.txt')));

    // ── EULA ──
    let err = null;
    try { await call('servers:start', '真机测试服'); } catch (e) { err = e; }
    check('服务端', '没同意 EULA：开不了，原因说清楚', !!err && /EULA/.test(err.message), err && err.message);
    let err2 = null;
    try { await call('servers:acceptEula', '真机测试服'); } catch (e) { err2 = e; }
    check('服务端', '接口没带「玩家勾了」也不写 EULA', !!err2 && !fs.existsSync(path.join(dir, 'eula.txt')));
    await call('servers:acceptEula', '真机测试服', true);
    check('服务端', '玩家勾了以后写进 eula.txt', /eula=true/.test(fs.readFileSync(path.join(dir, 'eula.txt'), 'utf8')));

    const java = systemJava();
    if (java) await call('servers:setMeta', '真机测试服', { java, memory: 1536 });
    check('服务端', `用这台电脑的 Java：${java || '（没有，自动挑）'}`, true);

    // ── 开服 ──
    const port = Number(/server-port=(\d+)/.exec(props)[1]);
    const st = await call('servers:start', '真机测试服');
    check('服务端', '开服：状态变成 starting', st.state === 'starting' || st.state === 'running', st);
    const t0 = Date.now();
    let cur = st;
    while (cur.state !== 'running' && cur.state !== 'crashed' && cur.state !== 'stopped' && Date.now() - t0 < 300000) { await sleep(1000); cur = (await call('servers:list')).find((x) => x.id === '真机测试服').status; } // pitfall-ok：轮询间隔
    check('服务端', `服务端开好了（${Math.round((Date.now() - t0) / 1000)} 秒，看到 Done）`, cur.state === 'running' && cur.ready, cur);
    const reachable = await new Promise((res) => { const c = net.connect(port, '127.0.0.1'); c.on('connect', () => { c.destroy(); res(true); }); c.on('error', () => res(false)); });
    check('服务端', `端口 ${port} 能连上`, reachable);

    // ── 命令 ──
    const before = (await call('servers:lines', '真机测试服', 0)).seq;
    await call('servers:command', '真机测试服', '/list');
    let out = [];
    const t1 = Date.now();
    while (!out.some((l) => /There are 0 of a max/.test(l.text)) && Date.now() - t1 < 15000) { await sleep(300); out = (await call('servers:lines', '真机测试服', before)).lines; } // pitfall-ok：轮询间隔
    check('服务端', '发命令 /list（开头的 / 去掉）：控制台回「There are 0 of a max」', out.some((l) => /There are 0 of a max/.test(l.text)) && out.some((l) => l.level === 'cmd' && l.text === '> list'), out.slice(0, 4));
    check('服务端', '控制台的行末尾没有多出来的 \\r', !out.some((l) => /\r$/.test(l.text)), out.filter((l) => /\r$/.test(l.text)).slice(0, 2));
    const b2 = (await call('servers:lines', '真机测试服', 0)).seq;
    await call('servers:command', '真机测试服', 'say 极光联机测试');
    let out2 = [];
    const t1b = Date.now();
    while (!out2.some((l) => /\[Server\] 极光联机测试/.test(l.text)) && Date.now() - t1b < 10000) { await sleep(300); out2 = (await call('servers:lines', '真机测试服', b2)).lines; } // pitfall-ok：轮询间隔
    check('服务端', '中文命令和回显不乱码（控制台按 UTF-8）', out2.some((l) => /\[Server\] 极光联机测试/.test(l.text)), out2.slice(0, 3));
    let multi = null;
    try { await call('servers:command', '真机测试服', 'say a\nstop'); } catch (e) { multi = e; }
    await sleep(1500); // pitfall-ok：发了带换行的命令，给服务端时间（如果真被拆成 stop 会在这段时间里退出）
    cur = (await call('servers:list')).find((x) => x.id === '真机测试服').status;
    check('服务端', '命令里夹换行不会变成两条（不会被塞进一条 stop）', !multi && cur.state === 'running', cur.state);

    // ── 停服 ──
    await call('servers:stop', '真机测试服');
    const t2 = Date.now();
    while (cur.state !== 'stopped' && cur.state !== 'crashed' && Date.now() - t2 < 90000) { await sleep(500); cur = (await call('servers:list')).find((x) => x.id === '真机测试服').status; } // pitfall-ok：轮询间隔
    check('服务端', '停服：存世界后退出（退出代码 0、状态 stopped）', cur.state === 'stopped' && cur.exitCode === 0, cur);
    check('服务端', '世界存下来了（world/level.dat）', fs.existsSync(path.join(dir, 'world', 'level.dat')));
    const logs = await call('logs:list').catch(() => null);
    const it = Array.isArray(logs) ? logs.find((x) => x.kind === 'server' && x.server === '真机测试服') : null;
    check('服务端', '日志中心里有这一局，标成服务端', !!it && it.state === 'exited' && it.exitCode === 0, it || (logs && logs.slice(0, 2)));

    // ── 端口被占：自动换 ──
    const blocker = net.createServer();
    await new Promise((r) => blocker.listen(port, '0.0.0.0', r));
    const st3 = await call('servers:start', '真机测试服');
    blocker.close();
    const newPort = Number(/server-port=(\d+)/.exec(fs.readFileSync(path.join(dir, 'server.properties'), 'utf8'))[1]);
    check('服务端', '端口被占：自动换一个，告诉玩家', newPort !== port && st3.port === newPort && st3.notes.some((n) => /被别的程序占着/.test(n)), { newPort, notes: st3.notes });
    const t3 = Date.now();
    cur = st3;
    while (cur.state !== 'running' && cur.state !== 'crashed' && Date.now() - t3 < 300000) { await sleep(1000); cur = (await call('servers:list')).find((x) => x.id === '真机测试服').status; } // pitfall-ok：轮询间隔
    let delErr = null;
    try { await call('servers:remove', '真机测试服'); } catch (e) { delErr = e; }
    check('服务端', '开着的服务端删不了', !!delErr && fs.existsSync(dir));
    await call('servers:stop', '真机测试服');
    const t4 = Date.now();
    while (cur.state !== 'stopped' && cur.state !== 'crashed' && Date.now() - t4 < 90000) { await sleep(500); cur = (await call('servers:list')).find((x) => x.id === '真机测试服').status; } // pitfall-ok：轮询间隔

    // ── 备份、导出 ──
    const bt = await call('servers:backupWorld', '真机测试服');
    const b = await waitTask(bt, 120000);
    const backups = fs.existsSync(path.join(dir, 'aurora-backups')) ? fs.readdirSync(path.join(dir, 'aurora-backups')) : [];
    check('服务端', '备份世界：aurora-backups 里有 zip', b.status === 'done' && backups.some((f) => /^world-manual-.*\.zip$/.test(f)), backups);
    const zip = H.core('zip');
    const zr = await zip.ZipReader.open(b.result || path.join(dir, 'aurora-backups', backups.find((f) => f.endsWith('.zip'))));
    const names = zr.entries.map((e) => e.name);
    await zr.close();
    check('服务端', '备份里有 world/level.dat，只有世界的文件夹', names.includes('world/level.dat') && names.every((n) => /^world(_nether|_the_end)?\//.test(n)), names.slice(0, 5));
    if (TYPE === 'paper' || TYPE === 'purpur') check('服务端', 'Paper 系：下界和末地（world_nether、world_the_end）也备份了', names.some((n) => n.startsWith('world_nether/')) && names.some((n) => n.startsWith('world_the_end/')), [...new Set(names.map((n) => n.split('/')[0]))]);

    // ── 弄坏服务端程序再开 ──
    const jarName = (await call('servers:get', '真机测试服')).launch.jar || 'server.jar';
    fs.writeFileSync(path.join(dir, jarName), 'not a jar');
    await call('servers:start', '真机测试服');
    const t5 = Date.now();
    cur = { state: 'starting' };
    while (cur.state !== 'crashed' && cur.state !== 'stopped' && Date.now() - t5 < 60000) { await sleep(500); cur = (await call('servers:list')).find((x) => x.id === '真机测试服').status; } // pitfall-ok：轮询间隔
    check('服务端', '服务端程序坏了：状态 crashed，认出「文件不完整」并给办法', cur.state === 'crashed' && cur.crash && cur.crash.reasons.some((r) => r.code === 'jar' && /重新安装/.test(r.fix)), cur.crash);
    const rt = await call('servers:reinstall', '真机测试服');
    const r2 = await waitTask(rt, 300000);
    check('服务端', '重新安装服务端程序：世界还在', r2.status === 'done' && fs.existsSync(path.join(dir, 'world', 'level.dat')) && fs.statSync(path.join(dir, jarName)).size > 1000, r2);

    // ── 删除（进回收站，测试环境里被拦下记录） ──
    await call('servers:remove', '真机测试服').catch((e) => check('服务端', '删除', false, e.message));
    check('服务端', '删除以后列表里没有了', !(await call('servers:list')).some((x) => x.id === '真机测试服'));
  } catch (e) {
    check('服务端', '测试本身出错', false, e.stack);
  }
  finish();
});
