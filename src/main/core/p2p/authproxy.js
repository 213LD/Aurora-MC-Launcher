'use strict';
/**
 * 房主用正版账户开局域网时，让离线账户的朋友也能进（「允许离线玩家进入」，联机设置里可以关）。
 * 游戏自带的局域网服务器会去微软那边验证每个进来的人，离线的人验证不过。这里在 127.0.0.1 开一个本机中转，
 * 房主的游戏通过 authlib-injector 连它：
 * - 正版的人：照常转给 Mojang 验证（join、hasJoined、查资料、1.19+ 的服务接口都原样转过去，带着房主自己的登录）；
 * - Mojang 说「没验证」的名字：开关打开时按离线玩家放行（标准离线 UUID，没有皮肤），关了就照常拒绝。
 * authlib-injector 会用这里给的公钥验证皮肤签名，所以 Mojang 返回的皮肤属性在这里用自己的密钥重新签一次。
 * 只听 127.0.0.1，只转发到固定的 Mojang 地址；不记录登录令牌。
 */
const http = require('http');
const crypto = require('crypto');

const BRAND = require('../../../shared/brand');
const netx = require('../../engine/net');

const UPSTREAM = {
  session: 'https://sessionserver.mojang.com',
  api: 'https://api.mojang.com',
  services: 'https://api.minecraftservices.com',
};
let upstream = { ...UPSTREAM };
/** 测试用：换成假的上游 */
function setUpstream(u) { upstream = { ...UPSTREAM, ...(u || {}) }; }

let server = null;
let port = 0;
let keys = null;
let starting = null;
let allowOffline = true;
const admitted = new Map(); // 放行的离线玩家 uuid → name（游戏会按 uuid 查资料）
const log = [];

const NAME_RE = /^[A-Za-z0-9_]{1,16}$/;
const undash = (u) => String(u || '').replace(/-/g, '').toLowerCase();

function offlineUUID(name) {
  const md5 = crypto.createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  md5[6] = (md5[6] & 0x0f) | 0x30;
  md5[8] = (md5[8] & 0x3f) | 0x80;
  return md5.toString('hex');
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  if (body === undefined || body === null || status === 204) { res.writeHead(status); res.end(); return; }
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': buf.length });
  res.end(buf);
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size <= 256 * 1024) chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => resolve(Buffer.alloc(0)));
  });
}

/** 转给上游：原样带上请求体和 Authorization，返回 { status, body(Buffer), type } */
async function forward(url, req, body) {
  const headers = {};
  if (req.headers.authorization) headers.Authorization = req.headers.authorization;
  if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
  headers.Accept = 'application/json';
  const { res, done } = await netx.request(url, { method: req.method, headers, body: body && body.length ? body : undefined, timeout: 15000 });
  try {
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, body: buf, type: res.headers.get('content-type') || 'application/json; charset=utf-8' };
  } finally { done(); }
}

/** 资料里的皮肤属性用自己的密钥重签（authlib-injector 用元数据里的公钥验证） */
function resign(json) {
  if (!json || !Array.isArray(json.properties)) return json;
  for (const p of json.properties) {
    if (p && typeof p.value === 'string') p.signature = crypto.sign('sha1', Buffer.from(p.value), keys.privateKey).toString('base64');
  }
  return json;
}

function metadata() {
  let ver = '';
  try { ver = require('electron').app.getVersion(); } catch { /* 测试 */ }
  return {
    meta: { serverName: BRAND.name, implementationName: `${BRAND.short} LAN auth relay`, implementationVersion: ver, feature: { non_email_login: true } },
    skinDomains: ['.minecraft.net', '.mojang.com'],
    signaturePublickey: keys.publicKey.export({ type: 'spki', format: 'pem' }),
  };
}

async function route(req, res) {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname.replace(/\/+$/, '') || '/';
  log.push(`${req.method} ${p}`);
  if (log.length > 200) log.shift();
  if (req.method === 'GET' && p === '/') return send(res, 200, metadata());

  // 房主进别的正版服务器：原样转给 Mojang
  if (req.method === 'POST' && p === '/sessionserver/session/minecraft/join') {
    const r = await forward(`${upstream.session}/session/minecraft/join`, req, await readBody(req));
    return send(res, r.status, r.body.length ? r.body : undefined, r.type);
  }

  // 局域网服务器验证进来的人
  if (req.method === 'GET' && p === '/sessionserver/session/minecraft/hasJoined') {
    const name = u.searchParams.get('username') || '';
    const q = new URLSearchParams({ username: name, serverId: u.searchParams.get('serverId') || '' });
    if (u.searchParams.get('ip')) q.set('ip', u.searchParams.get('ip'));
    let r = null;
    try { r = await forward(`${upstream.session}/session/minecraft/hasJoined?${q}`, req); } catch { r = null; }
    if (r && r.status === 200) {
      try { return send(res, 200, resign(JSON.parse(r.body.toString('utf8')))); } catch { /* 下面按没验证处理 */ }
    }
    if (!allowOffline || !NAME_RE.test(name)) return send(res, 204);
    const id = offlineUUID(name);
    admitted.set(id, name);
    return send(res, 200, { id, name, properties: [] });
  }

  let m = p.match(/^\/sessionserver\/session\/minecraft\/profile\/([0-9a-fA-F-]{32,36})$/);
  if (req.method === 'GET' && m) {
    const id = undash(m[1]);
    if (admitted.has(id)) return send(res, 200, { id, name: admitted.get(id), properties: [] });
    try {
      const r = await forward(`${upstream.session}/session/minecraft/profile/${id}?unsigned=false`, req);
      if (r.status === 200) return send(res, 200, resign(JSON.parse(r.body.toString('utf8'))));
      return send(res, r.status === 404 ? 204 : r.status);
    } catch { return send(res, 204); }
  }

  // 按名字查 UUID
  if (req.method === 'POST' && p === '/api/profiles/minecraft') {
    try { const r = await forward(`${upstream.api}/profiles/minecraft`, req, await readBody(req)); return send(res, r.status, r.body, r.type); } catch { return send(res, 200, []); }
  }
  m = p.match(/^\/api\/users\/profiles\/minecraft\/([A-Za-z0-9_]{1,16})$/);
  if (req.method === 'GET' && m) {
    try { const r = await forward(`${upstream.api}/users/profiles/minecraft/${m[1]}`, req); return send(res, r.status, r.body.length ? r.body : undefined, r.type); } catch { return send(res, 204); }
  }

  // 1.19+ 的服务接口：公钥要带上我们自己的（皮肤签名是我们签的），其余原样转
  if (p.startsWith('/minecraftservices/')) {
    const sub = p.slice('/minecraftservices'.length);
    if (!/^\/[A-Za-z0-9/_-]+$/.test(sub)) return send(res, 404, { error: 'Not Found' });
    const body = req.method === 'GET' ? undefined : await readBody(req);
    let r;
    try { r = await forward(`${upstream.services}${sub}${u.search}`, req, body); } catch (e) { return send(res, 502, { error: e.message }); }
    if (sub === '/publickeys' && r.status === 200) {
      try {
        const j = JSON.parse(r.body.toString('utf8'));
        const der = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
        j.profilePropertyKeys = [{ publicKey: der }, ...(Array.isArray(j.profilePropertyKeys) ? j.profilePropertyKeys : [])];
        return send(res, 200, j);
      } catch { /* 原样返回 */ }
    }
    return send(res, r.status, r.body.length ? r.body : undefined, r.type);
  }
  return send(res, 404, { error: 'Not Found', path: p });
}

function start() {
  if (server) return Promise.resolve();
  if (starting) return starting;
  starting = new Promise((resolve, reject) => {
    // 回调是 (err, publicKey, privateKey) 三个参数，不是一个 pair 对象
    crypto.generateKeyPair('rsa', { modulusLength: 2048 }, (err, publicKey, privateKey) => {
      if (err) { starting = null; reject(err); return; }
      keys = { publicKey, privateKey };
      const s = http.createServer((req, res) => { route(req, res).catch((e) => { try { send(res, 500, { error: e.message }); } catch { /* 已断开 */ } }); });
      s.on('error', (e) => { starting = null; reject(e); });
      s.listen(0, '127.0.0.1', () => { server = s; port = s.address().port; s.unref(); resolve(); });
    });
  });
  return starting;
}

function stop() {
  if (server) server.close();
  server = null; starting = null; port = 0; admitted.clear();
}
try { require('../../engine/shutdown').onQuit(stop); } catch { /* 测试里没有 electron */ }

const apiRoot = () => `http://127.0.0.1:${port}/`;
const prefetched = () => Buffer.from(JSON.stringify(metadata())).toString('base64');
function setAllowOffline(v) { allowOffline = v !== false; }

module.exports = { start, stop, apiRoot, prefetched, setAllowOffline, setUpstream, offlineUUID, log, running: () => !!server };
