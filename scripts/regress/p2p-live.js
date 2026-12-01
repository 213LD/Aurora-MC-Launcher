'use strict';
/**
 * 一键联机真联网测试（要能上网、公共节点要通）：两个独立的进程，一个开房间、一个用房间码加入，
 * 中间走真的 EasyTier 和社区节点。房主那边用一个假的「对局域网开放」端口（TCP 服务，回一句固定的话），
 * 检查：来加入的人能找到房主、握手、成员列表两边一致、游戏端口转发到本机能连上并拿到房主那边的数据、
 * 局域网列表的消息发到了本机、房主白名单外的端口连不上、房主关掉世界后来加入的人看到「等房主」、退出后进程都关了。
 * 用法：electron scripts/regress/p2p-live.js（自己会再开两个子进程）
 * 联机组件：AURORA_EASYTIER_DIR 指到已经解压好的目录就不下载；不设就真的下载（也测下载和校验）。
 */
// run.js 按改动加跑时用 node 启动：自己换成 Electron 再跑一遍（这个测试要在主进程里跑）
if (!process.versions.electron) {
  const r = require('child_process').spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], { stdio: 'inherit', env: process.env, windowsHide: true });
  process.exit(r.status === null ? 1 : r.status);
}

const fs = require('fs');
const path = require('path');
const net = require('net');
const dgram = require('dgram');
const { spawn } = require('child_process');

const role = process.env.P2P_ROLE || '';

if (!role) {
  // ── 统筹：开两个子进程，汇总结果 ──
  const { app } = require('electron');
  const H = require('./harness');
  app.whenReady().then(async () => {
    const base = H.setup('p2p-live').root;
    const exe = process.execPath;
    const file = (n) => path.join(base, n);
    const child = (r, extra = {}) => {
      const p = spawn(exe, [__filename], { env: { ...process.env, P2P_ROLE: r, P2P_DIR: base, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
      p.stdout.on('data', (d) => fs.appendFileSync(file(`${r}.out`), d));
      p.stderr.on('data', (d) => fs.appendFileSync(file(`${r}.out`), d));
      return p;
    };
    const waitFile = async (n, ms, unless) => { const t = Date.now(); while (!fs.existsSync(file(n))) { if (Date.now() - t > ms || (unless && fs.existsSync(file(unless)))) return null; await H.sleep(300); /* pitfall-ok：轮询间隔 */ } return JSON.parse(fs.readFileSync(file(n), 'utf8')); };
    const host = child('host');
    const hostReady = await waitFile('host-ready.json', 180000, 'host-result.json');
    H.check('P2P', '房主开了房间、拿到房间码', !!(hostReady && /^U\/[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/.test(hostReady.code)), hostReady);
    if (!hostReady) { const r = fs.existsSync(file('host-result.json')) ? JSON.parse(fs.readFileSync(file('host-result.json'), 'utf8')) : null; if (r) for (const c of r.checks) H.check('P2P', c.name, c.ok, c.detail); host.kill(); H.finish(); return; }
    const guest = child('guest', { P2P_CODE: hostReady.code });
    const g = await waitFile('guest-result.json', 300000);
    const h = await waitFile('host-result.json', 60000);
    if (!g) H.check('P2P', '来加入的人在 4 分钟内有结果', false, fs.existsSync(file('guest.out')) ? fs.readFileSync(file('guest.out'), 'utf8').slice(-3000) : '');
    else for (const c of g.checks) H.check('P2P', c.name, c.ok, c.detail);
    if (h) for (const c of h.checks) H.check('P2P', c.name, c.ok, c.detail);
    const gone = (p) => p.exitCode !== null || p.signalCode !== null;
    await H.waitFor(() => gone(host) && gone(guest), 10000).catch(() => {}); // pitfall-ok：等不到下面就直接关
    if (!gone(host)) host.kill();
    if (!gone(guest)) guest.kill();
    H.finish();
  });
} else {
  // ── 房主 / 来加入的人：各自的数据目录 ──
  const { app } = require('electron');
  const dir = path.join(process.env.P2P_DIR, role);
  fs.mkdirSync(dir, { recursive: true });
  process.env.AURORA_DATA_DIR = dir;
  process.env.AURORA_GAME_DIR = path.join(dir, 'game');
  app.setPath('userData', dir);
  app.whenReady().then(() => (role === 'host' ? hostRole() : guestRole()).catch((e) => { out(`${role}-result.json`, { checks: [{ name: `${role} 出错`, ok: false, detail: String(e && e.stack || e) }] }); app.exit(1); }));
}

const out = (n, v) => fs.writeFileSync(path.join(process.env.P2P_DIR, n), JSON.stringify(v, null, 1));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const room = () => require('../../src/main/core/p2p/room');

function fakeLan(text) {
  return new Promise((resolve) => {
    const s = net.createServer((c) => { c.on('error', () => {}); c.end(text); });
    s.listen(0, '0.0.0.0', () => resolve(s));
  });
}

async function hostRole() {
  const checks = [];
  const R = room();
  const states = [];
  R.setEmitter((ch, st) => states.push(st.phase));
  const game = await fakeLan('HELLO-FROM-HOST');
  const other = await fakeLan('SHOULD-NOT-REACH');
  const st = await R.host({ name: 'TestHost' });
  // 模拟游戏日志里的「Started serving on」
  R.onGameEvent('game:log', { id: 'g1', lines: [{ text: `[Server thread/INFO]: Started serving on ${game.address().port}` }] });
  for (let i = 0; i < 50 && R.state().serverPort !== game.address().port; i++) await sleep(100); // pitfall-ok：轮询间隔
  checks.push({ name: '房主：游戏日志里认出了局域网端口', ok: R.state().serverPort === game.address().port, detail: R.state() });
  out('host-ready.json', { code: st.code, other: other.address().port, game: game.address().port });
  // 等来加入的人出现在成员里
  const t = Date.now();
  while (!R.state().members.some((m) => m.kind === 'GUEST') && Date.now() - t < 200000) await sleep(1000);
  const s1 = R.state();
  checks.push({ name: '房主：成员列表里出现了来加入的人（名字对）', ok: s1.members.some((m) => m.kind === 'GUEST' && m.name === 'TestGuest'), detail: s1.members });
  // 等来加入的人测完端口，再「关掉世界」
  const t2 = Date.now();
  while (!fs.existsSync(path.join(process.env.P2P_DIR, 'guest-linked.json')) && Date.now() - t2 < 120000) await sleep(500);
  game.close();
  const t3 = Date.now();
  while (R.state().phase !== 'waiting-game' && Date.now() - t3 < 40000) await sleep(500);
  checks.push({ name: '房主：游戏端口没了以后回到「等游戏开局域网」', ok: R.state().phase === 'waiting-game', detail: R.state().phase });
  out('host-closed-world.json', {});
  const t4 = Date.now();
  while (!fs.existsSync(path.join(process.env.P2P_DIR, 'guest-done.json')) && Date.now() - t4 < 60000) await sleep(500);
  await R.leave();
  for (let i = 0; i < 30 && (await stillRunning()); i++) await sleep(200); // pitfall-ok：轮询间隔
  checks.push({ name: '房主：退出房间后状态回到 idle', ok: R.state().role === 'idle', detail: R.state() });
  checks.push({ name: '房主：退出后没有留下 easytier-core', ok: !(await stillRunning()), detail: '' });
  checks.push({ name: '房主：状态经过 preparing → waiting/ok', ok: states.includes('preparing') && states.includes('ok'), detail: states.join(',') });
  out('host-result.json', { checks });
  require('electron').app.exit(0);
}

async function guestRole() {
  const checks = [];
  const R = room();
  const ready = JSON.parse(fs.readFileSync(path.join(process.env.P2P_DIR, 'host-ready.json'), 'utf8'));
  // 听本机 4445：看局域网消息有没有发到（用 reuseAddr，游戏也是这么听的）
  const heard = [];
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  sock.on('message', (m, r) => heard.push({ text: m.toString(), from: r.address }));
  await new Promise((r) => sock.bind(4445, r));
  // 同一台电脑上房主也在听 4445，发到 127.0.0.1 的消息只会被其中一个收到：这里记下发了什么（真的能不能收到另外单独测）
  const lan = require('../../src/main/core/p2p/lan');
  const announced = [];
  const orig = lan.announce;
  lan.announce = (motd, port, o) => { announced.push({ motd, port }); return orig(motd, port, o); };
  const t0 = Date.now();
  await R.join(process.env.P2P_CODE.toLowerCase().replace(/-/g, ' '), { name: 'TestGuest' });
  while (!['ok', 'error'].includes(R.state().phase) && Date.now() - t0 < 200000) await sleep(1000);
  const s = R.state();
  checks.push({ name: `来加入的人：连上房主（${Math.round((Date.now() - t0) / 1000)} 秒）`, ok: s.phase === 'ok', detail: { phase: s.phase, error: s.error, net: s.net } });
  if (s.phase !== 'ok') { out('guest-result.json', { checks }); require('electron').app.exit(0); return; }
  checks.push({ name: '来加入的人：拿到的游戏端口和房主的一样', ok: s.serverPort === ready.game, detail: s.serverPort });
  checks.push({ name: '来加入的人：协商出了 aurora:profile（两边都是极光）', ok: s.protocols.includes('aurora:profile'), detail: s.protocols });
  let got = '';
  for (let i = 0; i < 6 && got !== 'HELLO-FROM-HOST'; i++) { got = await readFrom(s.localPort); if (got !== 'HELLO-FROM-HOST') await sleep(2000); }
  checks.push({ name: '来加入的人：本机转发的端口连到了房主的游戏', ok: got === 'HELLO-FROM-HOST', detail: got });
  checks.push({ name: '来加入的人：转发只绑 127.0.0.1', ok: !(await reachable(lanIp(), s.localPort)), detail: lanIp() });
  checks.push({ name: '来加入的人：往游戏的局域网列表里放了这个房间（本机转发的端口）', ok: announced.some((a) => a.port === s.localPort && /TestHost/.test(a.motd)), detail: announced });
  // 白名单：房主别的端口连不上（直接经 EasyTier 转一个试试）
  const et = require('../../src/main/core/p2p/easytier');
  const probe = await et.freePort();
  await et.addForward(R._current().et, `127.0.0.1:${probe}`, `${R.HOST_IP}:${ready.other}`);
  const leak = await readFrom(probe);
  checks.push({ name: '来加入的人：房主白名单外的端口连不上', ok: !leak.includes('SHOULD-NOT-REACH'), detail: leak });
  const st2 = R.state();
  checks.push({ name: '来加入的人：成员列表有房主和自己', ok: st2.members.some((m) => m.kind === 'HOST' && m.name === 'TestHost') && st2.members.some((m) => m.name === 'TestGuest'), detail: st2.members });
  out('guest-linked.json', {});
  const t1 = Date.now();
  while (R.state().phase !== 'waiting-host' && Date.now() - t1 < 60000) await sleep(500);
  checks.push({ name: '来加入的人：房主关掉世界后显示「等房主」', ok: R.state().phase === 'waiting-host', detail: R.state().phase });
  await R.leave();
  sock.close();
  checks.push({ name: '来加入的人：退出后状态回到 idle', ok: R.state().role === 'idle', detail: R.state().role });
  out('guest-done.json', {});
  out('guest-result.json', { checks });
  require('electron').app.exit(0);
}

function readFrom(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    let s = '';
    const c = net.connect({ host, port });
    c.setTimeout(10000, () => { c.destroy(); resolve(`超时：${s}`); });
    c.on('data', (d) => { s += d; });
    c.on('end', () => resolve(s));
    c.on('error', (e) => resolve(`出错：${e.message}`));
  });
}
function reachable(host, port) {
  return new Promise((resolve) => {
    if (!host) { resolve(false); return; }
    const c = net.connect({ host, port });
    c.setTimeout(3000, () => { c.destroy(); resolve(false); });
    c.on('connect', () => { c.destroy(); resolve(true); });
    c.on('error', () => resolve(false));
  });
}
function lanIp() {
  for (const l of Object.values(require('os').networkInterfaces())) for (const a of l || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  return '';
}
async function stillRunning() {
  const { execFileSync } = require('child_process');
  const pids = JSON.parse(fs.readFileSync(path.join(process.env.AURORA_DATA_DIR, 'runtime', 'easytier', 'running.json'), 'utf8') || '[]');
  for (const p of pids) {
    const o = execFileSync('tasklist', ['/FI', `PID eq ${p.pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
    if (/easytier-core/i.test(o)) return true;
  }
  return false;
}
