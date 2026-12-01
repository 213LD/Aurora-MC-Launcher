'use strict';
/**
 * 和陶瓦联机（HMCL、PCL 社区版用的 Terracotta）真互通（要联网、要陶瓦的程序；不在 npm test 里，手动跑）：
 *   AURORA_TERRACOTTA=<terracotta-*.exe 的路径> electron scripts/regress/p2p-terracotta.js
 * A. 陶瓦开房间（它从局域网广播里认出一个假的「对局域网开放」），极光用它给的房间码加入：连上、成员里有陶瓦的房主、转发的端口连到房主的游戏
 * B. 极光开房间，陶瓦用房间码加入：陶瓦进到 guest-ok、给的地址连到极光房主的游戏、极光的成员里有陶瓦的玩家
 * 陶瓦的锁文件、日志写在 TEMP 里：运行时把 TEMP 指到测试目录，不碰这台电脑的临时文件夹。
 */
// run.js 按改动加跑时用 node 启动：自己换成 Electron 再跑一遍（这个测试要在主进程里跑）
if (!process.versions.electron) {
  const r = require('child_process').spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], { stdio: 'inherit', env: process.env, windowsHide: true });
  process.exit(r.status === null ? 1 : r.status);
}

const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const dgram = require('dgram');
const os = require('os');
const { spawn } = require('child_process');

const role = process.env.P2P_ROLE || '';
const TC = process.env.AURORA_TERRACOTTA || '';

if (!role) {
  const { app } = require('electron');
  const H = require('./harness');
  app.whenReady().then(async () => {
    if (!TC || !fs.existsSync(TC)) { H.check('互通', '没有陶瓦的程序（AURORA_TERRACOTTA），这一项没跑', false, TC); H.finish(); return; }
    const base = H.setup('p2p-terracotta').root;
    const tcTemp = path.join(base, 'tc-temp');
    fs.mkdirSync(tcTemp, { recursive: true });
    const procs = [];
    try {
      // ── 陶瓦 ──
      const portFile = path.join(base, 'tc-port.json');
      const tc = spawn(TC, ['--hmcl', portFile], { env: { ...process.env, TEMP: tcTemp, TMP: tcTemp }, stdio: 'ignore', windowsHide: true });
      procs.push(tc);
      const t0 = Date.now();
      while (!fs.existsSync(portFile) && Date.now() - t0 < 20000) await H.sleep(200); // pitfall-ok：轮询间隔
      const tcPort = fs.existsSync(portFile) ? JSON.parse(fs.readFileSync(portFile, 'utf8')).port : 0;
      H.check('互通', '陶瓦启动、给出本机 HTTP 接口的端口', !!tcPort, tcPort);
      if (!tcPort) { H.finish(); return; }
      const api = (p) => new Promise((res) => { http.get(`http://127.0.0.1:${tcPort}${p}`, (r) => { let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => { try { res({ status: r.statusCode, json: JSON.parse(b) }); } catch { res({ status: r.statusCode, text: b }); } }); }).on('error', (e) => res({ status: 0, text: e.message })); });
      const meta = await api('/meta');
      H.check('互通', `陶瓦版本 ${meta.json && meta.json.version}（EasyTier ${meta.json && meta.json.easytier_version}）`, meta.status === 200, meta.json);
      const waitState = async (want, ms) => { const t = Date.now(); let s = null; while (Date.now() - t < ms) { s = (await api('/state')).json; if (s && (want.includes(s.state))) return s; await H.sleep(1000); } return s; }; // pitfall-ok：轮询间隔

      // 假的「对局域网开放」：一个 TCP 服务（回一个字节，陶瓦用 0xFE 探测）+ 局域网广播
      const game = net.createServer((c) => { c.on('error', () => {}); c.on('data', () => { c.write(Buffer.from([0xff])); }); c.write('HELLO-FROM-TC-HOST'); setTimeout(() => c.end(), 300); });
      await new Promise((r) => game.listen(0, '0.0.0.0', r));
      const gport = game.address().port;
      const bc = dgram.createSocket('udp4');
      await new Promise((r) => bc.bind(0, r));
      const lanIp = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal);
      try { if (lanIp) bc.setMulticastInterface(lanIp.address); } catch { /* 用默认网卡 */ }
      const timer = setInterval(() => bc.send(Buffer.from(`[MOTD]TC Test World[/MOTD][AD]${gport}[/AD]`), 4445, '224.0.2.60'), 1500);

      // ── A：陶瓦开房间，极光加入 ──
      await api('/state/scanning?player=TCHost');
      const hs = await waitState(['host-ok', 'exception'], 90000);
      H.check('互通 A', '陶瓦开好了房间（认出了假的局域网世界）', hs && hs.state === 'host-ok' && /^U\//.test(hs.room || ''), hs);
      if (hs && hs.state === 'host-ok') {
        const res = path.join(base, 'a-result.json');
        const g = spawn(process.execPath, [__filename], { env: { ...process.env, P2P_ROLE: 'guest', P2P_DIR: base, P2P_CODE: hs.room, P2P_OUT: res }, stdio: 'ignore' });
        procs.push(g);
        const t1 = Date.now();
        while (!fs.existsSync(res) && Date.now() - t1 < 240000) await H.sleep(1000); // pitfall-ok：轮询间隔
        const r = fs.existsSync(res) ? JSON.parse(fs.readFileSync(res, 'utf8')) : { checks: [{ name: '极光加入陶瓦的房间：4 分钟内有结果', ok: false }] };
        for (const c of r.checks) H.check('互通 A', c.name, c.ok, c.detail);
        const st = (await api('/state')).json;
        H.check('互通 A', '陶瓦房主的成员里有极光的玩家', !!(st && (st.profiles || []).some((p) => p.name === 'AuroraGuest')), st && st.profiles);
        await H.waitFor(() => g.exitCode !== null, 15000).catch(() => {}); // pitfall-ok：等不到就算了，下面统一关
      }
      await api('/state/ide');
      await waitState(['waiting'], 20000);

      // 前半段的局域网广播和假游戏先停掉：不然极光房主也会听到这条广播
      clearInterval(timer); bc.close(); game.close();

      // ── B：极光开房间，陶瓦加入 ──
      const hostRes = path.join(base, 'b-host.json');
      const hostDone = path.join(base, 'b-host-result.json');
      const hp = spawn(process.execPath, [__filename], { env: { ...process.env, P2P_ROLE: 'host', P2P_DIR: base, P2P_GPORT: String(gport), P2P_OUT: hostRes, P2P_DONE: hostDone }, stdio: 'ignore' });
      procs.push(hp);
      const t2 = Date.now();
      while (!fs.existsSync(hostRes) && Date.now() - t2 < 120000) await H.sleep(500); // pitfall-ok：轮询间隔
      const code = fs.existsSync(hostRes) ? JSON.parse(fs.readFileSync(hostRes, 'utf8')).code : '';
      H.check('互通 B', '极光开了房间', /^U\//.test(code), code);
      if (code) {
        const j = await api(`/state/guesting?room=${encodeURIComponent(code)}&player=TCGuest`);
        H.check('互通 B', '陶瓦接受极光的房间码（格式一致）', j.status === 200, j);
        const gs = await waitState(['guest-ok', 'exception'], 180000);
        H.check('互通 B', '陶瓦连上了极光的房间（guest-ok）', gs && gs.state === 'guest-ok', gs);
        if (gs && gs.state === 'guest-ok') {
          const [h, p] = String(gs.url).includes(':') ? gs.url.split(':') : [gs.url, '25565'];
          const got = await new Promise((res) => { let s = ''; const c = net.connect(Number(p), h); c.setTimeout(10000, () => { c.destroy(); res(`超时 ${s}`); }); c.on('data', (d) => { s += d; }); c.on('end', () => res(s)); c.on('error', (e) => res(e.message)); });
          H.check('互通 B', '陶瓦给的地址连到了极光房主的游戏', /HELLO-FROM-AURORA-HOST/.test(got), got);
          // 陶瓦连上以后的第一次心跳（5 秒一次）才交换成员：等一会儿再看
          let prof = gs.profiles || [];
          for (let i = 0; i < 25 && !prof.some((x) => x.kind === 'HOST'); i++) { await H.sleep(1000); prof = ((await api('/state')).json || {}).profiles || []; } // pitfall-ok：轮询间隔
          H.check('互通 B', '陶瓦那边的成员里有极光的房主', prof.some((x) => x.kind === 'HOST' && x.name === 'AuroraHost'), prof);
        }
        fs.writeFileSync(path.join(base, 'b-guest-done.json'), '{}');
        const t3 = Date.now();
        while (!fs.existsSync(hostDone) && Date.now() - t3 < 30000) await H.sleep(500); // pitfall-ok：轮询间隔
        const hr = fs.existsSync(hostDone) ? JSON.parse(fs.readFileSync(hostDone, 'utf8')) : { checks: [] };
        for (const c of hr.checks) H.check('互通 B', c.name, c.ok, c.detail);
      }
      await api('/state/ide');
      await api('/panic?peaceful=true');
    } catch (e) {
      H.check('互通', '测试本身出错', false, e.stack);
    } finally {
      for (const p of procs) if (p.exitCode === null) { try { p.kill(); } catch { /* 已退出 */ } }
    }
    H.finish();
  });
} else {
  const { app } = require('electron');
  const dir = path.join(process.env.P2P_DIR, role);
  fs.mkdirSync(dir, { recursive: true });
  process.env.AURORA_DATA_DIR = dir;
  process.env.AURORA_GAME_DIR = path.join(dir, 'game');
  app.setPath('userData', dir);
  const R = () => require('../../src/main/core/p2p/room');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 1));
  app.whenReady().then(async () => {
    const checks = [];
    try {
      if (role === 'guest') {
        const room = R();
        await room.join(process.env.P2P_CODE, { name: 'AuroraGuest' });
        const t0 = Date.now();
        while (!['ok', 'error'].includes(room.state().phase) && Date.now() - t0 < 200000) await sleep(1000); // pitfall-ok：轮询间隔
        const s = room.state();
        checks.push({ name: `极光加入陶瓦的房间（${Math.round((Date.now() - t0) / 1000)} 秒）`, ok: s.phase === 'ok', detail: { phase: s.phase, error: s.error, net: s.net } });
        checks.push({ name: '成员里有陶瓦的房主（名字、vendor 认得出）', ok: s.members.some((m) => m.kind === 'HOST' && m.name === 'TCHost' && /Terracotta/i.test(m.vendor)), detail: s.members });
        checks.push({ name: '陶瓦房主不支持 aurora:profile：协商时去掉了，不影响', ok: !s.protocols.includes('aurora:profile') && s.protocols.includes('c:server_port'), detail: s.protocols });
        if (s.phase === 'ok') {
          let got = '';
          for (let i = 0; i < 5 && !/HELLO-FROM-TC-HOST/.test(got); i++) {
            got = await new Promise((res) => { let b = ''; const c = net.connect(s.localPort, '127.0.0.1'); c.setTimeout(8000, () => { c.destroy(); res(b); }); c.on('data', (d) => { b += d; }); c.on('end', () => res(b)); c.on('error', (e) => res(e.message)); });
            if (!/HELLO-FROM-TC-HOST/.test(got)) await sleep(2000); // pitfall-ok：打洞刚好时第一次可能还没通
          }
          checks.push({ name: '转发到本机的端口连到了陶瓦房主的游戏', ok: /HELLO-FROM-TC-HOST/.test(got), detail: got.slice(0, 60) });
          await sleep(6000); // pitfall-ok：等一次心跳，陶瓦那边的成员列表才有我们
        }
        await room.leave();
        out(process.env.P2P_OUT, { checks });
      } else {
        const room = R();
        const game = net.createServer((c) => { c.on('error', () => {}); c.on('data', () => { c.write(Buffer.from([0xff])); }); c.write('HELLO-FROM-AURORA-HOST'); setTimeout(() => c.end(), 300); });
        // 同一台电脑上测：陶瓦加入时想在本机绑和房主一样的端口（0.0.0.0），房主的假游戏占着就绑不上、它当成组件崩溃。
        // 只听 127.0.0.1（EasyTier 转进来的连接照样到得了），陶瓦会换一个端口。两台电脑时不会撞
        await new Promise((r) => game.listen(0, '127.0.0.1', r));
        const st = await room.host({ name: 'AuroraHost', port: game.address().port });
        // 给了端口的房间（服务端开房间）：别的游戏开局域网（日志里的 Started serving on、局域网广播）不能把端口换掉
        room.onGameEvent('game:log', { id: 'other', lines: [{ text: '[Server thread/INFO]: Started serving on 40404' }] });
        const bc2 = dgram.createSocket('udp4');
        await new Promise((r) => bc2.bind(0, r));
        for (let i = 0; i < 3; i++) { bc2.send(Buffer.from('[MOTD]Other[/MOTD][AD]40405[/AD]'), 4445, '224.0.2.60'); await sleep(500); } // pitfall-ok：发几次广播的间隔
        bc2.close();
        checks.push({ name: '给了端口的房间：别的游戏开局域网（日志、广播）不会把端口换掉', ok: room.state().serverPort === game.address().port, detail: room.state().serverPort });
        out(process.env.P2P_OUT, { code: st.code });
        const t0 = Date.now();
        while (!fs.existsSync(path.join(process.env.P2P_DIR, 'b-guest-done.json')) && Date.now() - t0 < 240000) await sleep(1000); // pitfall-ok：轮询间隔
        let s = room.state();
        for (let i = 0; i < 15 && !s.members.some((m) => m.name === 'TCGuest'); i++) { await sleep(1000); s = room.state(); } // pitfall-ok：轮询间隔
        checks.push({ name: '极光房主的成员里有陶瓦的玩家（名字、vendor 认得出）', ok: s.members.some((m) => m.kind === 'GUEST' && m.name === 'TCGuest' && /Terracotta/i.test(m.vendor)), detail: s.members });
        await room.leave();
        game.close();
        out(process.env.P2P_DONE, { checks });
      }
    } catch (e) {
      checks.push({ name: `${role} 出错`, ok: false, detail: String(e.stack || e) });
      out(role === 'guest' ? process.env.P2P_OUT : process.env.P2P_DONE, { checks });
    }
    app.exit(0);
  });
}
