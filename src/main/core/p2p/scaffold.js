'use strict';
/**
 * Scaffolding 联机协议的信令（TCP，整数都是大端）：
 *   请求：类型长度 u8 + 类型（ASCII，namespace:value）+ 内容长度 u32 + 内容
 *   回复：状态 u8 + 内容长度 u32 + 内容；0 成功，32 ~ 63 协议里定义的错误，255 未知错误（内容是 UTF-8 的原因）
 * 必须有的请求：c:ping c:protocols c:server_port c:player_ping c:player_profiles_list。
 * aurora:profile 是我们自己的扩展（房主的游戏版本、加载器、Mod 列表），别家启动器协商时会把它去掉。
 */
const net = require('net');

const MAX_BODY = 4 * 1024 * 1024; // 别人发来的长度不能信：一个回复最多 4 MB（Mod 列表也够用）
const TYPE_RE = /^[a-z0-9_]+:[a-z0-9_]+$/;
const HEARTBEAT_MS = 5000;
const MEMBER_TIMEOUT_MS = 10000; // 10 秒没心跳算走了（和陶瓦一样）

const BASE_PROTOCOLS = ['c:ping', 'c:protocols', 'c:server_port', 'c:player_ping', 'c:player_profiles_list'];
const OUR_PROTOCOLS = [...BASE_PROTOCOLS, 'aurora:profile'];

function encodeRequest(type, body = Buffer.alloc(0)) {
  if (!TYPE_RE.test(type) || type.length > 255) throw new Error(`请求类型不对：${type}`);
  const b = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  const head = Buffer.alloc(1 + type.length + 4);
  head.writeUInt8(type.length, 0);
  head.write(type, 1, 'ascii');
  head.writeUInt32BE(b.length, 1 + type.length);
  return Buffer.concat([head, b]);
}

function encodeResponse(status, body = Buffer.alloc(0)) {
  const b = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  const head = Buffer.alloc(5);
  head.writeUInt8(status, 0);
  head.writeUInt32BE(b.length, 1);
  return Buffer.concat([head, b]);
}

/** 从缓冲区里读一条请求；不够一条返回 null，格式不对抛错 */
function decodeRequest(buf) {
  if (buf.length < 1) return null;
  const tl = buf.readUInt8(0);
  if (buf.length < 1 + tl + 4) return null;
  const type = buf.toString('ascii', 1, 1 + tl);
  if (!TYPE_RE.test(type)) throw new Error('请求类型不对');
  const bl = buf.readUInt32BE(1 + tl);
  if (bl > MAX_BODY) throw new Error('请求太大');
  const end = 1 + tl + 4 + bl;
  if (buf.length < end) return null;
  return { type, body: buf.subarray(1 + tl + 4, end), used: end };
}

function decodeResponse(buf) {
  if (buf.length < 5) return null;
  const status = buf.readUInt8(0);
  const bl = buf.readUInt32BE(1);
  if (bl > MAX_BODY) throw new Error('回复太大');
  if (buf.length < 5 + bl) return null;
  return { status, body: buf.subarray(5, 5 + bl), used: 5 + bl };
}

const splitNul = (b) => String(b || '').split('\0').map((s) => s.trim()).filter((s) => TYPE_RE.test(s));

/** 别人发来的玩家信息：只留认得的字段，长度有上限（会显示在界面上） */
function cleanPlayer(o) {
  if (!o || typeof o !== 'object') return null;
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const p = { name: str(o.name, 64), machine_id: str(o.machine_id, 128), vendor: str(o.vendor, 128) };
  if (!p.machine_id) return null;
  if (o.easytier_id != null) p.easytier_id = str(String(o.easytier_id), 64);
  return p;
}

// ───────────────────────── 房主：联机中心 ─────────────────────────

/**
 * 在 127.0.0.1 上开联机中心（EasyTier 把虚拟网络里来的连接转到这里）。
 * opts：host（房主自己 {name, machine_id, vendor}）、getServerPort()（游戏端口，0 = 还没开）、getProfile()（aurora:profile 的内容）、onMembers(list)
 */
function createHost(opts) {
  const members = new Map(); // machine_id → { ...player, kind, seen }
  const sockets = new Set();
  let server = null;
  let sweep = null;

  const list = () => [{ ...opts.host, kind: 'HOST' }, ...[...members.values()].map(({ seen, ...p }) => p)];
  const changed = () => { if (opts.onMembers) opts.onMembers(list()); };

  async function answer(type, body, negotiated) {
    switch (type) {
      case 'c:ping': return encodeResponse(0, body.subarray(0, 32));
      case 'c:protocols': {
        const theirs = splitNul(body);
        theirs.forEach((p) => negotiated.add(p));
        return encodeResponse(0, OUR_PROTOCOLS.join('\0'));
      }
      case 'c:server_port': {
        const port = Number(opts.getServerPort()) || 0;
        if (!port) return encodeResponse(32);
        const b = Buffer.alloc(2); b.writeUInt16BE(port, 0);
        return encodeResponse(0, b);
      }
      case 'c:player_ping': {
        let p = null;
        try { p = cleanPlayer(JSON.parse(body.toString('utf8'))); } catch { /* 下面回错误 */ }
        if (!p) return encodeResponse(255, '玩家信息格式不对');
        if (p.machine_id === opts.host.machine_id) return encodeResponse(255, '和房主是同一台电脑');
        const had = members.get(p.machine_id);
        members.set(p.machine_id, { ...p, kind: 'GUEST', seen: Date.now() });
        if (!had || had.name !== p.name) changed();
        return encodeResponse(0);
      }
      case 'c:player_profiles_list': return encodeResponse(0, JSON.stringify(list()));
      case 'aurora:profile': {
        const prof = opts.getProfile ? await opts.getProfile() : null;
        return prof ? encodeResponse(0, JSON.stringify(prof)) : encodeResponse(32);
      }
      default: return encodeResponse(255, `不支持的请求：${type}`);
    }
  }

  function onConn(sock) {
    sockets.add(sock);
    let buf = Buffer.alloc(0);
    let busy = Promise.resolve();
    const negotiated = new Set();
    sock.setNoDelay(true);
    sock.setTimeout(60000, () => sock.destroy()); // 一分钟什么都不发就断开
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length > MAX_BODY + 300) { sock.destroy(); return; }
      for (;;) {
        let req;
        try { req = decodeRequest(buf); } catch { sock.destroy(); return; }
        if (!req) break;
        buf = buf.subarray(req.used);
        // 按顺序回答：一个连接上的请求一条一条来
        busy = busy.then(() => answer(req.type, req.body, negotiated)).then((r) => { if (!sock.destroyed) sock.write(r); })
          .catch((e) => { if (!sock.destroyed) sock.write(encodeResponse(255, e.message || '出错了')); });
      }
    });
    sock.on('error', () => {});
    sock.on('close', () => sockets.delete(sock));
  }

  return {
    listen(port = 0) {
      return new Promise((resolve, reject) => {
        server = net.createServer(onConn);
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.removeListener('error', reject);
          sweep = setInterval(() => {
            const now = Date.now();
            let gone = false;
            for (const [id, m] of members) if (now - m.seen > MEMBER_TIMEOUT_MS) { members.delete(id); gone = true; }
            if (gone) changed();
          }, 1000);
          sweep.unref();
          resolve(server.address().port);
        });
      });
    },
    members: list,
    close() {
      if (sweep) clearInterval(sweep);
      sweep = null;
      for (const s of sockets) s.destroy();
      sockets.clear();
      members.clear();
      return new Promise((r) => (server ? server.close(() => r()) : r()));
    },
  };
}

// ───────────────────────── 来加入的人 ─────────────────────────

/** 连到联机中心（经 EasyTier 转发到本机的端口），返回一个能 request(type, body) 的连接 */
function connect(host, port, { timeout = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port });
    let buf = Buffer.alloc(0);
    const waiting = []; // 按发出去的顺序等回复
    let closed = false;
    const fail = (err) => {
      if (closed) return;
      closed = true;
      sock.destroy();
      while (waiting.length) waiting.shift().reject(err);
    };
    const timer = setTimeout(() => { fail(new Error('连接联机中心超时')); reject(new Error('连接联机中心超时')); }, timeout);
    sock.setNoDelay(true);
    sock.on('connect', () => {
      clearTimeout(timer);
      resolve({
        request(type, body, { timeout: t = 10000 } = {}) {
          if (closed) return Promise.reject(new Error('和房主的连接断开了'));
          return new Promise((res, rej) => {
            const w = { resolve: res, reject: rej, timer: null };
            w.timer = setTimeout(() => fail(new Error(`房主没有回应（${type}）`)), t);
            waiting.push(w);
            sock.write(encodeRequest(type, body));
          });
        },
        close() { closed = true; sock.destroy(); while (waiting.length) waiting.shift().reject(new Error('已关闭')); },
        get closed() { return closed; },
      });
    });
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        let r;
        try { r = decodeResponse(buf); } catch (e) { fail(e); return; }
        if (!r) break;
        buf = buf.subarray(r.used);
        const w = waiting.shift();
        if (!w) { fail(new Error('房主发来了没请求过的回复')); return; }
        clearTimeout(w.timer);
        w.resolve({ status: r.status, body: r.body });
      }
    });
    sock.on('error', (e) => { clearTimeout(timer); fail(e); reject(e); });
    sock.on('close', () => { clearTimeout(timer); fail(new Error('和房主的连接断开了')); reject(new Error('和房主的连接断开了')); });
  });
}

/** 回复不是成功：变成错误，带上状态码 */
function okBody(r, what) {
  if (r.status === 0) return r.body;
  const e = new Error(r.status === 255 ? `房主那边出错：${r.body.toString('utf8').slice(0, 200)}` : `${what}失败（${r.status}）`);
  e.status = r.status;
  throw e;
}

/**
 * 按规范的顺序加入：先发一次 c:player_ping → c:protocols 取交集 → c:server_port。
 * 返回 { protocols, serverPort }
 */
async function handshake(conn, me) {
  okBody(await conn.request('c:player_ping', JSON.stringify(me)), '报到');
  const theirs = splitNul(okBody(await conn.request('c:protocols', OUR_PROTOCOLS.join('\0')), '协商'));
  const protocols = OUR_PROTOCOLS.filter((p) => theirs.includes(p));
  for (const p of BASE_PROTOCOLS) if (!protocols.includes(p)) throw new Error(`房主的启动器不支持 ${p}`);
  const serverPort = await getServerPort(conn);
  return { protocols, serverPort };
}

async function getServerPort(conn) {
  const r = await conn.request('c:server_port');
  if (r.status === 32) return 0; // 房主的游戏还没开
  const b = okBody(r, '取游戏端口');
  if (b.length !== 2) throw new Error('房主发来的端口格式不对');
  return b.readUInt16BE(0);
}

async function getMembers(conn) {
  let arr;
  try { arr = JSON.parse(okBody(await conn.request('c:player_profiles_list'), '取成员').toString('utf8')); } catch (e) { if (e.status != null) throw e; throw new Error('成员列表格式不对'); }
  if (!Array.isArray(arr)) throw new Error('成员列表格式不对');
  return arr.slice(0, 64).map((o) => { const p = cleanPlayer(o); return p && { ...p, kind: ['HOST', 'GUEST', 'LOCAL'].includes(o.kind) ? o.kind : 'GUEST' }; }).filter(Boolean);
}

module.exports = {
  encodeRequest, encodeResponse, decodeRequest, decodeResponse, createHost, connect, handshake, getServerPort, getMembers, okBody, cleanPlayer,
  BASE_PROTOCOLS, OUR_PROTOCOLS, HEARTBEAT_MS, MEMBER_TIMEOUT_MS, MAX_BODY,
};
