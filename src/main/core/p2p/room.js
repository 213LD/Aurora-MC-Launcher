'use strict';
/**
 * 一键联机的房间：一次只开一个（要么当房主，要么加入别人）。
 * 房主：开联机中心 → 启动 EasyTier（主机名带联机中心的端口）→ 给出房间码；游戏「对局域网开放」后把端口放进白名单。
 * 来加入的人：按房间码进 EasyTier 网络 → 找联机中心 → 转发到本机 → 握手、拿游戏端口 → 再转发游戏端口 →
 *   放进游戏的局域网列表；之后每 5 秒心跳。
 * 状态通过 setEmitter 发给界面（p2p:state），每次变化 index 加一。
 */
const crypto = require('crypto');
const net = require('net');

const config = require('../../engine/config');
const BRAND = require('../../../shared/brand');
const roomcode = require('./roomcode');
const scaffold = require('./scaffold');
const easytier = require('./easytier');
const lan = require('./lan');
const nodes = require('./nodes');

const HOST_IP = '10.144.144.1'; // 房主固定用这个虚拟地址（和陶瓦一样），来加入的人自动分配
const FIND_CENTER_MS = 45000; // 找房主最多等这么久
const CONNECT_CENTER_MS = 90000; // 找到后打洞、连上联机中心最多等这么久
const PING_FINGERPRINT = Buffer.from([0x41, 0x57, 0x48, 0x44, 0x86, 0x37, 0x40, 0x59, 0x57, 0x44, 0x92, 0x43, 0x96, 0x99, 0x85, 0x01]);

let emit = () => {};
function setEmitter(fn) { emit = fn; }

let state = blank();
let cur = null; // 现在这个房间的运行时：{ et, host, conn, timers, closers, ... }
let gen = 0; // 每开一个房间加一；旧房间的回调发现 gen 变了就不再动状态

function blank() {
  return { role: 'idle', phase: 'idle', index: 0, code: '', members: [], serverPort: 0, localPort: 0, address: '', error: null, net: null, motd: '', versionId: '', hostProfile: null, protocols: [], warnings: [] };
}

function publicState() { return JSON.parse(JSON.stringify(state)); }
function set(patch) {
  state = { ...state, ...patch, index: state.index + 1 };
  emit('p2p:state', publicState());
}

function machineId() {
  let id = (config.get().p2p || {}).machineId;
  if (!/^[0-9a-f]{32}$/.test(id || '')) {
    id = crypto.randomBytes(16).toString('hex');
    config.set({ p2p: { ...(config.get().p2p || {}), machineId: id } });
  }
  return id;
}

function vendor() {
  let v = '';
  try { v = require('electron').app.getVersion(); } catch { /* 测试里没有 electron */ }
  return `${BRAND.name} ${v}, EasyTier v${easytier.VERSION}`.replace(/\s+,/, ',');
}

const randName = () => crypto.randomBytes(3).toString('hex');

/** 出错：保留房间码，给界面一个能看懂的原因；运行时都关掉 */
async function fail(kind, message, detail) {
  const logs = cur && cur.et ? cur.et.logs().slice(-40) : [];
  await teardown();
  set({ phase: 'error', error: { kind, message, detail: detail || '', logs } });
}

async function teardown() {
  const c = cur;
  cur = null;
  if (!c) return;
  for (const t of c.timers) clearInterval(t);
  for (const f of c.closers) { try { await f(); } catch { /* 关的时候出错不管 */ } }
  if (c.conn) c.conn.close();
  if (c.host) await c.host.close().catch(() => {}); // pitfall-ok：关房间时的收尾，出错也要接着关别的
  if (c.et) await c.et.stop().catch(() => {}); // pitfall-ok：同上
}

function runtime() {
  return { gen: ++gen, et: null, host: null, conn: null, timers: [], closers: [], ownPorts: new Set() };
}
const alive = (c) => cur === c && c.gen === gen;

/** 不挡联机、但玩家该知道的问题：记在状态里（界面显示），同一句只记一次 */
function warn(c, msg) {
  console.warn('[p2p]', msg);
  if (!alive(c) || (state.warnings || []).includes(msg)) return;
  set({ warnings: [...(state.warnings || []), msg].slice(-5) });
}

function tcpOk(port, host = '127.0.0.1', timeout = 3000) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok) => { s.destroy(); resolve(ok); };
    s.setTimeout(timeout, () => done(false));
    s.on('connect', () => done(true));
    s.on('error', () => done(false));
  });
}

/** 本机这个端口能不能绑（来加入的人想用和房主一样的端口，有的 Mod 要求） */
function portFree(port) {
  // 两个地址都试：别的程序绑了 0.0.0.0 时 Windows 还允许再绑 127.0.0.1，连接会被分到哪边说不准
  const one = (host) => new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, host, () => s.close(() => resolve(true)));
  });
  return one('0.0.0.0').then((ok) => ok && one('127.0.0.1'));
}

/** EasyTier 的节点表里自己和对方的连接情况，给界面显示「直连 / 还在打洞」 */
async function netInfo(c, peerHostname) {
  try {
    const list = await easytier.peers(c.et);
    const servers = list.filter((p) => /^PublicServer_/i.test(p.hostname));
    const peer = peerHostname ? list.find((p) => p.hostname === peerHostname) : null;
    return {
      nodes: servers.length,
      direct: peer ? /^p2p/i.test(peer.cost) : null,
      latency: peer && /^p2p/i.test(peer.cost) ? Math.round(peer.latency) : null,
      proto: peer ? peer.proto : '',
      guests: list.filter((p) => p.cost !== 'Local' && !/^PublicServer_/i.test(p.hostname)).map((p) => ({ hostname: p.hostname, direct: /^p2p/i.test(p.cost), latency: Math.round(p.latency) })),
    };
  } catch { return state.net; }
}

// ───────────────────────── 房主 ─────────────────────────

/**
 * 开房间。opts：name（房主显示的名字）、versionId（房主在玩的配置，给 aurora:profile 用）、port（已知的游戏端口）、
 *   getProfile()（返回房主的配置信息）、task（下载联机组件的进度）
 */
async function host(opts = {}) {
  if (state.role !== 'idle' && state.phase !== 'error') throw new Error('已经在一个房间里了，先退出现在的房间');
  await teardown();
  const c = runtime();
  cur = c;
  const code = roomcode.generate();
  const parsed = roomcode.parse(code);
  state = { ...blank(), index: state.index };
  set({ role: 'host', phase: 'preparing', code, versionId: opts.versionId || '' });
  const me = { name: String(opts.name || 'Aurora Host').slice(0, 64), machine_id: machineId(), vendor: vendor() };
  let mcPort = Number(opts.port) || 0;
  try {
    await easytier.ensure(opts.task);
    if (!alive(c)) return publicState();
    c.host = scaffold.createHost({
      host: me,
      getServerPort: () => mcPort,
      getProfile: opts.getProfile,
      onMembers: (list) => { if (alive(c)) set({ members: list }); },
    });
    const sigPort = await c.host.listen(0);
    const cfg = config.get().p2p || {};
    c.et = await easytier.start({
      networkName: parsed.networkName, secret: parsed.secret, hostname: roomcode.centerName(sigPort), ipv4: HOST_IP,
      peers: nodes.effective(cfg), tcpWhitelist: mcPort ? [sigPort, mcPort] : [sigPort], udpWhitelist: mcPort ? [mcPort] : ['0'],
      upnp: cfg.upnp !== false, machineId: me.machine_id, instance: `aurora-host-${randName()}`,
    });
    if (!alive(c)) { await c.et.stop(); return publicState(); }
    set({ phase: mcPort ? 'ok' : 'waiting-game', members: c.host.members(), serverPort: mcPort });

    const usePort = async (p) => {
      if (!alive(c) || !p || p === mcPort || c.ownPorts.has(p)) return;
      mcPort = p;
      // 白名单没改成功，来加入的人就连不上游戏：要说出来
      await easytier.setTcpWhitelist(c.et, [sigPort, p]).catch((e) => warn(c, `没能放行游戏端口 ${p}：${e.message}`));
      await easytier.setUdpWhitelist(c.et, [p]).catch((e) => warn(c, `没能放行游戏端口 ${p}（UDP）：${e.message}`));
      if (alive(c)) set({ phase: 'ok', serverPort: p });
    };
    c.usePort = usePort;
    // 开房间时给了端口（服务端开房间）：就用它，不再按局域网广播、游戏日志换（这台电脑上别的游戏开局域网会把房间抢走）
    c.fixedPort = !!opts.port;
    if (!c.fixedPort) c.closers.push(lan.watchAnnounce((a) => usePort(a.port)));
    if (opts.port) await usePort(Number(opts.port));

    let missed = 0;
    c.timers.push(setInterval(async () => {
      if (!alive(c)) return;
      if (!c.et.running) { fail('easytier-crash', '联机组件意外退出了'); return; }
      // 游戏里关掉世界或退出游戏，端口就没了：房间留着，等房主再开一次（来加入的人会看到「房主还没打开世界」）
      if (mcPort) {
        if (await tcpOk(mcPort)) missed = 0;
        else if (++missed >= 3 && alive(c)) {
          missed = 0; mcPort = 0;
          await easytier.setTcpWhitelist(c.et, [sigPort]).catch((e) => warn(c, `没能收回游戏端口：${e.message}`));
          await easytier.setUdpWhitelist(c.et, ['0']).catch((e) => warn(c, `没能收回游戏端口（UDP）：${e.message}`));
          set({ phase: 'waiting-game', serverPort: 0 });
        }
      }
      const info = await netInfo(c);
      if (alive(c)) set({ net: info });
    }, 5000));
    for (const t of c.timers) t.unref && t.unref();
  } catch (e) {
    if (alive(c)) await fail(e.reason && e.reason.code === 'P2P_UNSUPPORTED' ? 'unsupported' : (e.logs ? 'easytier-start' : 'prepare'), e.message, '');
    throw e;
  }
  return publicState();
}

/** 房主手动填端口（认不出游戏端口时） */
async function setHostPort(port) {
  const p = Number(port);
  if (!(p > 0 && p <= 65535)) throw new Error('端口要在 1 ~ 65535 之间');
  if (state.role !== 'host' || !cur || !cur.usePort) throw new Error('现在没有开房间');
  if (!(await tcpOk(p))) throw new Error(`这台电脑的 ${p} 端口上没有游戏在等人加入。先在游戏里按 Esc →「对局域网开放」`);
  await cur.usePort(p);
  return publicState();
}

// ───────────────────────── 来加入的人 ─────────────────────────

/** 加入房间。opts：name、task */
async function join(input, opts = {}) {
  if (state.role !== 'idle' && state.phase !== 'error') throw new Error('已经在一个房间里了，先退出现在的房间');
  const parsed = roomcode.parse(input);
  if (!parsed) throw Object.assign(new Error('房间码不对'), { problem: roomcode.problem(input) });
  await teardown();
  const c = runtime();
  cur = c;
  state = { ...blank(), index: state.index };
  set({ role: 'guest', phase: 'preparing', code: parsed.code });
  const me = { name: String(opts.name || 'Aurora Guest').slice(0, 64), machine_id: machineId(), vendor: vendor() };
  try {
    await easytier.ensure(opts.task);
    if (!alive(c)) return publicState();
    const cfg = config.get().p2p || {};
    c.et = await easytier.start({
      networkName: parsed.networkName, secret: parsed.secret, hostname: `aml-guest-${randName()}`,
      peers: nodes.effective(cfg), tcpWhitelist: ['0'], udpWhitelist: ['0'],
      upnp: cfg.upnp !== false, machineId: me.machine_id, instance: `aurora-guest-${randName()}`,
    });
    if (!alive(c)) { await c.et.stop(); return publicState(); }
    set({ phase: 'finding' });
    run(c, me).catch((e) => { if (alive(c)) fail('protocol', e.message || '联机出错了'); });
  } catch (e) {
    if (alive(c)) await fail(e.reason && e.reason.code === 'P2P_UNSUPPORTED' ? 'unsupported' : (e.logs ? 'easytier-start' : 'prepare'), e.message, '');
    throw e;
  }
  return publicState();
}

async function run(c, me) {
  // 1. 在网络里找联机中心
  const t0 = Date.now();
  let center = null;
  while (!center) {
    if (!alive(c)) return;
    if (!c.et.running) { fail('easytier-crash', '联机组件意外退出了'); return; }
    const list = await easytier.peers(c.et).catch(() => []); // pitfall-ok：查一次没查到，下一轮再查，超时会报
    const found = list.filter((p) => p.cost !== 'Local' && roomcode.centerPort(p.hostname) && p.ipv4);
    if (found.length > 1) { fail('protocol', '这个房间里有不止一个房主，没法确定连哪一个'); return; }
    if (found.length === 1) center = found[0];
    else if (Date.now() - t0 > FIND_CENTER_MS) {
      const nodesUp = list.filter((p) => /^PublicServer_/i.test(p.hostname)).length;
      fail(nodesUp ? 'no-host' : 'no-node', nodesUp ? '没找到这个房间：房主可能已经关了房间，或者房间码抄错了' : '连不上任何公共节点：检查一下网络，或者在设置里换一个节点');
      return;
    } else await sleep(1500);
  }
  const sigPort = roomcode.centerPort(center.hostname);
  set({ phase: 'connecting', net: await netInfo(c, center.hostname) });

  // 2. 把联机中心转发到本机，等打洞成功、能 ping 通
  const sigLocal = await easytier.freePort();
  await easytier.addForward(c.et, `127.0.0.1:${sigLocal}`, `${center.ipv4}:${sigPort}`);
  let conn = null;
  const t1 = Date.now();
  while (!conn) {
    if (!alive(c)) return;
    try {
      const x = await scaffold.connect('127.0.0.1', sigLocal, { timeout: 8000 });
      const r = await x.request('c:ping', PING_FINGERPRINT, { timeout: 8000 });
      if (r.status === 0 && r.body.equals(PING_FINGERPRINT)) conn = x; else x.close();
    } catch { /* 还没打通 */ }
    if (!conn) {
      if (Date.now() - t1 > CONNECT_CENTER_MS) {
        const info = await netInfo(c, center.hostname);
        fail('unreachable', '找到了房主，但连不上：两边的网络都比较严格，打洞没成功。可以让房主换个网络（比如手机热点）再试', info && info.direct === false ? '一直没建立直连' : '');
        return;
      }
      set({ net: await netInfo(c, center.hostname) });
      await sleep(2000);
    }
  }
  if (!alive(c)) { conn.close(); return; }
  c.conn = conn;

  // 3. 握手
  const hs = await scaffold.handshake(conn, me);
  set({ phase: hs.serverPort ? 'linking' : 'waiting-host', protocols: hs.protocols });
  if (hs.protocols.includes('aurora:profile')) {
    try {
      const r = await conn.request('aurora:profile', undefined, { timeout: 15000 });
      if (r.status === 0) set({ hostProfile: JSON.parse(r.body.toString('utf8')) });
    } catch { /* 拿不到就当别家启动器 */ }
  }

  // 4. 转发游戏端口，放进局域网列表
  let forwarded = 0;
  let localPort = 0;
  let stopAnnounce = null;
  const linkGame = async (port) => {
    if (!port || port === forwarded) return;
    if (forwarded && localPort) {
      await easytier.removeForward(c.et, `127.0.0.1:${localPort}`, 'tcp').catch(() => {}); // pitfall-ok：换端口前清旧转发，清不掉不影响新的
      await easytier.removeForward(c.et, `127.0.0.1:${localPort}`, 'udp').catch(() => {}); // pitfall-ok：同上
      if (stopAnnounce) stopAnnounce();
    }
    localPort = (await portFree(port)) ? port : await easytier.freePort();
    await easytier.addForward(c.et, `127.0.0.1:${localPort}`, `${center.ipv4}:${port}`, 'tcp');
    // UDP 也转（语音聊天之类的 Mod 用），失败不挡
    await easytier.addForward(c.et, `127.0.0.1:${localPort}`, `${center.ipv4}:${port}`, 'udp').catch((e) => warn(c, `UDP 转发没加上（语音聊天之类的 Mod 可能用不了）：${e.message}`));
    forwarded = port;
    let ok = false;
    for (let i = 0; i < 8 && !ok && alive(c); i++) { ok = await tcpOk(localPort, '127.0.0.1', 5000); if (!ok) await sleep(1000); }
    if (!alive(c)) return;
    const hostName = (state.members.find((m) => m.kind === 'HOST') || {}).name || '';
    const motd = hostName ? `${hostName} 的房间` : '联机房间';
    stopAnnounce = lan.announce(motd, localPort);
    c.ownPorts.add(localPort);
    c.closers.push(() => stopAnnounce && stopAnnounce());
    set({ phase: 'ok', serverPort: port, localPort, address: `127.0.0.1:${localPort}`, motd, linkOk: ok });
  };
  // 先拿成员：放进局域网列表的房间名要用房主的名字
  try { set({ members: await scaffold.getMembers(conn) }); } catch { /* 下一轮再取 */ }
  if (hs.serverPort) await linkGame(hs.serverPort);

  // 5. 心跳：每 5 秒报到一次，顺便取成员和游戏端口
  let misses = 0;
  const beat = setInterval(async () => {
    if (!alive(c)) return;
    if (!c.et.running) { fail('easytier-crash', '联机组件意外退出了'); return; }
    try {
      scaffold.okBody(await conn.request('c:player_ping', JSON.stringify(me)), '心跳');
      const members = await scaffold.getMembers(conn);
      const port = await scaffold.getServerPort(conn);
      misses = 0;
      if (!alive(c)) return;
      if (port && port !== forwarded) await linkGame(port);
      else if (!port && state.phase === 'ok') set({ phase: 'waiting-host' });
      else if (port && state.phase === 'waiting-host') set({ phase: 'ok' });
      set({ members, net: await netInfo(c, center.hostname) });
    } catch (e) {
      if (++misses >= 3 || conn.closed) {
        // 连接断了：重连一次联机中心，不行就算房主走了
        try {
          const x = await scaffold.connect('127.0.0.1', sigLocal, { timeout: 8000 });
          await scaffold.handshake(x, me);
          conn.close(); conn = x; c.conn = x; misses = 0;
        } catch { if (alive(c)) fail('host-lost', '和房主的连接断开了：房主可能关了房间或者断网了'); }
      }
    }
  }, scaffold.HEARTBEAT_MS);
  beat.unref && beat.unref();
  c.timers.push(beat);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 退出房间（房主：关房间） */
async function leave() {
  gen++;
  await teardown();
  state = { ...blank(), index: state.index };
  set({});
  return publicState();
}

/** 游戏日志里认出「对局域网开放」的端口（ipc/launch.js 把游戏事件转过来） */
function onGameEvent(ch, payload) {
  if (ch !== 'game:log' || state.role !== 'host' || !cur || !cur.usePort || cur.fixedPort) return;
  for (const l of payload.lines || []) {
    const p = lan.portFromLog(l && l.text);
    if (!p) continue;
    // 记下是哪个配置开的局域网：发给来加入的人的配置信息按它来
    let g = null;
    try { g = require('../launcher').getGame(payload.id); } catch { /* 测试里没有 */ }
    if (g && g.versionId && g.versionId !== state.versionId) set({ versionId: g.versionId });
    cur.usePort(p);
    break;
  }
}

// 测试用：拿到现在的 EasyTier 进程（检查白名单）
const _current = () => (cur ? { et: cur.et } : null);

module.exports = { host, join, leave, setHostPort, state: publicState, setEmitter, onGameEvent, machineId, HOST_IP, _current };
