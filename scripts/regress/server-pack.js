'use strict';
/**
 * 服务端「连得上、打包带得走」真机测试（真联网、真开服，很久，不在 npm test 里）。每种服务端：
 *   新建（默认允许离线玩家）→ 开服 → 按 Minecraft 协议查服务器列表信息（版本、MOTD 里的中文符号）→
 *   用离线名字真的登录进去（服务端日志里有「joined the game」，玩家列表里有）→ 断开（left the game）→
 *   插件服、混合端查插件命令 → 停服 → 备份 → 导出 zip（不带启动器自己的备份、没有本机路径）→
 *   解压到一个新文件夹（假装是云服务器），照包里的 start.bat 自己开服 → 再查一次、再登录一次（世界、设置都跟着走）。
 * 另外导一份「不带世界」的包，看世界真的没进去。
 *   electron scripts/regress/server-pack.js                原版、Paper（发版关卡跑这个，几分钟）
 *   AURORA_PACK=all electron …                             全部：原版、插件服、Mod 服、混合端、老版本
 *   AURORA_PACK=vanilla:1.20.1,paper:1.20.1 electron …    只跑这几个
 * Java 用启动器自动挑的；跑过服务端版本矩阵就直接用那边下载好的运行时（同一个文件，防火墙不会再问一次）。
 */
// run.js 用 node 启动时：自己换成 Electron 再跑一遍（这个测试要在主进程里跑）
if (!process.versions.electron) {
  const r = require('child_process').spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], { stdio: 'inherit', env: process.env, windowsHide: true });
  process.exit(r.status === null ? 1 : r.status);
}

const fs = require('fs');
const path = require('path');
const net = require('net');
const zlib = require('zlib');
const { spawn, execFile } = require('child_process');
const { app, dialog } = require('electron');
const H = require('./harness');

const { setup, ipc, check, finish, sleep } = H;

// 类型:版本。协议号开服后从服务器列表信息里读（1.7 以前的老协议只查列表信息）
const ALL = [
  // 原版
  'vanilla:1.6.4', 'vanilla:1.8.9', 'vanilla:1.12.2', 'vanilla:1.16.5', 'vanilla:1.19.2', 'vanilla:1.20.1', 'vanilla:1.20.4', 'vanilla:1.21.1', 'vanilla:latest',
  // 插件服
  'paper:1.8.8', 'paper:1.12.2', 'paper:1.16.5', 'paper:1.18.2', 'paper:1.19.4', 'paper:1.20.1', 'paper:1.20.4', 'paper:1.21.1', 'paper:1.21.4',
  'purpur:1.16.5', 'purpur:1.18.2', 'purpur:1.19.4', 'purpur:1.20.1', 'purpur:1.20.4', 'purpur:1.21.1', 'purpur:1.21.4',
  // Mod 服
  'forge:1.7.10', 'forge:1.8.9', 'forge:1.10.2', 'forge:1.12.2', 'forge:1.14.4', 'forge:1.16.5', 'forge:1.18.2', 'forge:1.19.2', 'forge:1.20.1', 'forge:1.20.4', 'forge:1.21.1',
  'neoforge:1.20.4', 'neoforge:1.20.6', 'neoforge:1.21.1', 'neoforge:1.21.4',
  'fabric:1.14.4', 'fabric:1.16.5', 'fabric:1.18.2', 'fabric:1.19.2', 'fabric:1.20.1', 'fabric:1.20.4', 'fabric:1.21.1', 'fabric:1.21.4', 'fabric:latest',
  'quilt:1.18.2', 'quilt:1.19.2', 'quilt:1.20.1', 'quilt:1.20.4', 'quilt:1.21.1',
  // Mod + 插件混合端
  'mohist:1.12.2', 'mohist:1.16.5', 'mohist:1.20.1', 'mohist:1.21.1',
  'arclight:1.16.5', 'arclight:1.18.2', 'arclight:1.20.1', 'arclight:1.21.1',
];
const QUICK = ['vanilla:1.20.1', 'paper:1.20.1'];
// 上游自己坏了的构建：开不起来是对的，要看崩溃说明认不认得出
// Mohist 1.16.5（最后一个构建 2025-05）：换 Java 8 / 16 / 17 都报 Guava 的 NoSuchMethodError
const KNOWN_UPSTREAM = { 'mohist:1.16.5': 'mismatch' };
const pickList = (process.env.AURORA_PACK || '').split(',').map((x) => x.trim()).filter(Boolean);
const PLUGIN_TYPES = ['paper', 'purpur', 'mohist', 'arclight'];

// ── Minecraft 协议（只做到登录进去为止） ──
const varint = (n) => { const out = []; let v = n >>> 0; do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; out.push(b); } while (v); return Buffer.from(out); };
const mcString = (s) => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([varint(b.length), b]); };
function readVarint(buf, off) {
  let n = 0; let shift = 0; let i = off;
  for (;;) {
    if (i >= buf.length) return null;
    const b = buf[i++];
    n |= (b & 0x7f) << shift;
    if (!(b & 0x80)) return { value: n >>> 0, next: i };
    shift += 7;
    if (shift > 35) throw new Error('varint 太长');
  }
}
const offlineUuid = (name) => { const h = require('crypto').createHash('md5').update(`OfflinePlayer:${name}`).digest(); h[6] = (h[6] & 0x0f) | 0x30; h[8] = (h[8] & 0x3f) | 0x80; return h; };

/** 一条连接：按包收发，支持压缩 */
function mcConn(port) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1');
    let buf = Buffer.alloc(0);
    let threshold = -1;
    const queue = [];
    let waiting = null;
    const pump = () => {
      for (;;) {
        const l = readVarint(buf, 0);
        if (!l || buf.length < l.next + l.value) return;
        let body = buf.subarray(l.next, l.next + l.value);
        buf = buf.subarray(l.next + l.value);
        if (threshold >= 0) {
          const d = readVarint(body, 0);
          body = d.value ? zlib.inflateSync(body.subarray(d.next)) : body.subarray(d.next);
        }
        const id = readVarint(body, 0);
        // 登录时「开始压缩」和后面的包常在同一块里到：要在这里马上切换，不然下一个包会按没压缩的读错
        if (c.login && threshold < 0 && id.value === 0x03) threshold = readVarint(body, id.next).value;
        queue.push({ id: id.value, data: body.subarray(id.next) });
        if (waiting) { const w = waiting; waiting = null; w(); }
      }
    };
    sock.on('data', (d) => { buf = Buffer.concat([buf, d]); try { pump(); } catch (e) { sock.destroy(e); } });
    sock.on('error', (e) => { if (waiting) { const w = waiting; waiting = null; w(e); } });
    sock.on('close', () => { if (waiting) { const w = waiting; waiting = null; w(new Error('连接被服务端断开')); } });
    const c = {
      sock,
      setThreshold: (t) => { threshold = t; },
      send(id, ...parts) {
        const body = Buffer.concat([varint(id), ...parts]);
        const framed = threshold >= 0 ? Buffer.concat([varint(0), body]) : body;
        sock.write(Buffer.concat([varint(framed.length), framed]));
      },
      async next(ms = 20000) {
        if (queue.length) return queue.shift();
        await new Promise((res, rej) => {
          const t = setTimeout(() => { waiting = null; rej(new Error('等服务端回包超时')); }, ms);
          waiting = (e) => { clearTimeout(t); if (e) rej(e); else res(); };
        });
        return queue.shift();
      },
      close: () => sock.destroy(),
    };
    sock.once('connect', () => resolve(c));
    sock.once('error', reject);
  });
}

const handshake = (c, protocol, port, next) => c.send(0x00, varint(protocol), mcString('127.0.0.1'), Buffer.from([port >> 8, port & 0xff]), varint(next));

/** 服务器列表信息：{ version, protocol, motd, online, max } */
async function statusPing(port, protocol) {
  if (!protocol) return legacyPing(port);
  const c = await mcConn(port);
  try {
    handshake(c, protocol, port, 1);
    c.send(0x00);
    const p = await c.next();
    const len = readVarint(p.data, 0);
    const j = JSON.parse(p.data.subarray(len.next, len.next + len.value).toString('utf8'));
    const flat = (d) => (typeof d === 'string' ? d : !d ? '' : `${d.text || ''}${(d.extra || []).map(flat).join('')}`);
    return { version: j.version && j.version.name, protocol: j.version && j.version.protocol, motd: flat(j.description).replace(/§./g, ''), online: j.players && j.players.online, max: j.players && j.players.max, forge: !!(j.forgeData || j.modinfo) };
  } finally { c.close(); }
}

/** 1.6 以前的服务器列表协议：0xFE 0x01 → 0xFF + UTF-16BE「§1\0协议\0版本\0MOTD\0在线\0上限」 */
function legacyPing(port) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => sock.write(Buffer.from([0xfe, 0x01])));
    let buf = Buffer.alloc(0);
    const t = setTimeout(() => { sock.destroy(); reject(new Error('老协议查询超时')); }, 15000);
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length < 3) return;
      const n = buf.readUInt16BE(1);
      if (buf.length < 3 + n * 2) return;
      clearTimeout(t);
      sock.destroy();
      const be = buf.subarray(3, 3 + n * 2);
      const le = Buffer.alloc(be.length); for (let i = 0; i < be.length; i += 2) { le[i] = be[i + 1]; le[i + 1] = be[i]; }
      const f = le.toString('utf16le').split('\0');
      resolve({ protocol: Number(f[1]), version: f[2], motd: f[3], online: Number(f[4]), max: Number(f[5]) });
    });
    sock.on('error', (e) => { clearTimeout(t); reject(e); });
  });
}

/** 用离线名字登录。返回 { ok, conn, steps, reason }；ok 时连接还开着（调用方自己断） */
async function offlineLogin(port, protocol, name) {
  const c = await mcConn(port);
  const steps = [];
  try {
    c.login = true;
    handshake(c, protocol, port, 2);
    if (protocol >= 764) c.send(0x00, mcString(name), offlineUuid(name)); // 1.20.2 起：名字 + UUID
    else if (protocol >= 761) c.send(0x00, mcString(name), Buffer.from([0])); // 1.19.3 ~ 1.20.1：名字 + 「没有 UUID」
    else if (protocol === 760) c.send(0x00, mcString(name), Buffer.from([0, 0])); // 1.19.1 ~ 1.19.2：名字 + 没有签名 + 没有 UUID
    else if (protocol === 759) c.send(0x00, mcString(name), Buffer.from([0])); // 1.19：名字 + 没有签名
    else c.send(0x00, mcString(name)); // 1.18.2 以前：只有名字
    for (let i = 0; i < 40; i++) {
      const p = await c.next();
      if (p.id === 0x03) { const t = readVarint(p.data, 0).value; c.setThreshold(t); steps.push(`压缩 ${t}`); continue; }
      if (p.id === 0x04 && protocol >= 393) { // 登录插件请求（Forge、Fabric API 会问）：原版客户端回「不认识」
        const mid = readVarint(p.data, 0);
        const chLen = readVarint(p.data, mid.next);
        steps.push(`插件请求 ${p.data.subarray(chLen.next, chLen.next + chLen.value).toString('utf8')}`);
        c.send(0x02, varint(mid.value), Buffer.from([0]));
        continue;
      }
      if (p.id === 0x02) {
        steps.push('登录成功');
        if (protocol >= 764) c.send(0x03); // 1.20.2 起要回「收到」才进下一步
        return { ok: true, conn: c, steps };
      }
      if (p.id === 0x01) { c.close(); return { ok: false, steps, reason: '要正版验证（online-mode=true）' }; }
      if (p.id === 0x00) {
        const l = readVarint(p.data, 0);
        c.close();
        return { ok: false, steps, reason: `被拒绝：${p.data.subarray(l.next, l.next + l.value).toString('utf8').slice(0, 300)}` };
      }
      steps.push(`包 0x${p.id.toString(16)}`);
    }
    c.close();
    return { ok: false, steps, reason: '收了 40 个包还没登录成功' };
  } catch (e) { c.close(); return { ok: false, steps, reason: e.message }; }
}

// 1.6 以前不查登录；1.20.2 起登录成功后还有「配置」阶段，原版客户端不跟 NeoForge 走完，就只查到登录成功
const joinCheckable = (protocol) => protocol > 0 && protocol <= 763;

/** 跑过服务端版本矩阵的话，直接用那边下载好的 Java（同一个文件） */
function reuseJava(mc) {
  const m = /^1\.(\d+)(?:\.(\d+))?/.exec(mc);
  if (!m) return ''; // 26.x 起要 Java 25：让启动器自己挑
  const minor = Number(m[1]);
  const patch = Number(m[2] || 0);
  const name = minor <= 16 ? 'jre-legacy' : minor < 20 || (minor === 20 && patch < 5) ? 'java-runtime-gamma' : 'java-runtime-delta';
  const p = path.join(H.BASE, 'server-matrix', 'data', 'runtime', name, 'bin', 'java.exe');
  return fs.existsSync(p) ? p : '';
}

/** 插件服：从 Modrinth 下载对这个游戏版本的 LuckPerms，放进服务端的 plugins；返回文件名（没有对版本的就返回空） */
async function putPlugin(id, mc) {
  const { getJson } = H.core('net');
  const { downloadFile } = H.core('downloader');
  const q = `game_versions=${encodeURIComponent(JSON.stringify([mc]))}&loaders=${encodeURIComponent(JSON.stringify(['paper', 'bukkit', 'spigot']))}`;
  const list = await getJson([`https://api.modrinth.com/v2/project/luckperms/version?${q}`], { timeout: 20000 });
  const v = (list || [])[0];
  const f = v && ((v.files || []).find((x) => x.primary) || (v.files || [])[0]);
  if (!f) return '';
  const dir = path.join(H.core('server/servers').dirOf(id), 'plugins');
  await fs.promises.mkdir(dir, { recursive: true });
  await downloadFile({ urls: [f.url], path: path.join(dir, f.filename), sha1: f.hashes && f.hashes.sha1, size: f.size }, {});
  return f.filename;
}

/** 把 start.bat 里 java 那一行拆成参数 */
function batArgs(text) {
  const line = text.split(/\r?\n/).find((l) => /^java\s/.test(l));
  if (!line) return null;
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(line.slice(5)))) out.push(m[1] != null ? m[1] : m[2]);
  return out;
}

function killTree(pid) { return new Promise((res) => execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => res())); }

app.whenReady().then(async () => {
  const cleanup = [];
  try {
    setup('server-pack');
    H.core('config').load();
    const bus = ipc();
    const call = async (ch, ...a) => { const r = await bus.call(ch, ...a); if (!r.ok) throw Object.assign(new Error(r.error), { reason: r.reason }); return r.data; };
    const tasks = H.core('tasks');
    const waitTask = async (id, ms) => { const t0 = Date.now(); for (;;) { const t = tasks.get(id); if (t && t.status !== 'running') return t.toJSON(); if (Date.now() - t0 > ms) return { status: 'timeout' }; await sleep(1000); } }; // pitfall-ok：轮询间隔
    const status = async (name) => (await call('servers:list')).find((x) => x.id === name).status;
    const linesOf = async (name) => (await call('servers:lines', name, 0)).lines.map((l) => l.text);
    const waitLine = async (name, re, ms) => { const t0 = Date.now(); for (;;) { const l = (await linesOf(name)).find((x) => re.test(x)); if (l) return l; if (Date.now() - t0 > ms) return ''; await sleep(500); } }; // pitfall-ok：轮询间隔
    const cloudRoot = path.join(H.BASE, 'server-pack', 'cloud');
    await fs.promises.rm(cloudRoot, { recursive: true, force: true });
    await fs.promises.mkdir(cloudRoot, { recursive: true });
    let saveTo = '';
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: saveTo }); // 导出时的「另存为」：测试里直接给路径

    let latest = '';
    try { latest = (await H.core('versions').getManifest()).latest.release; } catch { latest = ''; }
    const combos = (pickList[0] === 'all' ? ALL : pickList.length ? pickList : QUICK).map((c) => c.replace(/:latest$/, `:${latest}`));
    for (const combo of combos) {
      const [type, mc] = combo.split(':');
      const legacy = /^1\.[0-6](\.|$)/.test(mc); // 1.7 以前的服务器列表协议不一样，也不查登录
      let protocol = 0;
      const name = `P-${type}-${mc}`.replace(/[^\w.-]/g, '_');
      const tag = `${type} ${mc}`;
      try {
        // ── 新建、开服 ──
        const opts = { name, type, mc, memory: 2048 };
        if (['fabric', 'quilt', 'forge', 'neoforge'].includes(type)) {
          const list = await H.core('loaders').list(type, mc);
          const best = list.find((x) => x.recommended) || list.find((x) => x.stable) || list[0];
          opts.loader = best.full || best.version;
        }
        if (type !== 'vanilla') {
          const gv = await call('servers:gameVersions', type);
          if (gv.versions.length && !gv.versions.includes(mc)) { check(tag, `${mc} 不在 ${type} 能选的版本里（新建时不会让选），跳过`, true, gv.versions.slice(0, 8)); continue; }
        }
        const t = await waitTask(await call('servers:create', opts), 1800000);
        if (t.status !== 'done') { check(tag, '建好', false, t.error || t.status); continue; }
        await H.core('server/servers').writeProps(name, { 'server-ip': '127.0.0.1' }); // 测试只在本机连：只监听 127.0.0.1，Windows 防火墙不会每个新 Java 都问一次
        const java = type === 'mohist' ? '' : reuseJava(mc); // Mohist 用「自动」：它的新构建要的 Java 比游戏版本要的新，看启动器自己能不能认出来
        if (java) await call('servers:setMeta', name, { java });
        const port = Number((await H.core('server/servers').readProps(name)).map['server-port']);
        check(tag, '新建的服务端默认允许离线玩家（online-mode=false）', (await H.core('server/servers').readProps(name)).map['online-mode'] === 'false');
        await call('servers:acceptEula', name, true);
        // 插件服：先放一个真插件（LuckPerms，从 Modrinth 按游戏版本找），开服后看插件页认不认得、命令列不列
        let realPlugin = '';
        if (PLUGIN_TYPES.includes(type) && process.env.AURORA_PACK_NO_PLUGIN !== '1') realPlugin = await putPlugin(name, mc).catch((e) => { console.log(`  (${tag} 没放上插件：${e.message})`); return ''; });
        await call('servers:start', name);
        const t1 = Date.now();
        let st = { state: 'starting' };
        while (st.state === 'starting' && Date.now() - t1 < 900000) { await sleep(2000); st = await status(name); } // pitfall-ok：轮询间隔
        if (st.state === 'crashed' && st.crash && st.crash.javaFixed) {
          check(tag, `Java 太旧没开起来：认出要 Java ${st.crash.javaFixed}、记下来、说清楚再开一次`, /至少要 Java/.test((st.crash.reasons[0] || {}).reason || ''), st.crash.reasons);
          await call('servers:start', name);
          const t1b = Date.now();
          st = { state: 'starting' };
          while (st.state === 'starting' && Date.now() - t1b < 900000) { await sleep(2000); st = await status(name); } // pitfall-ok：轮询间隔
        }
        if (!(st.state === 'running' && st.ready) && KNOWN_UPSTREAM[combo]) {
          const codes = ((st.crash || {}).reasons || []).map((r) => r.code);
          check(tag, `上游构建本身开不起来（已知）：崩溃说明认出「${KNOWN_UPSTREAM[combo]}」`, st.state === 'crashed' && codes.includes(KNOWN_UPSTREAM[combo]), { codes, tail: (st.crash || {}).tail && st.crash.tail.slice(-3) });
          await call('servers:remove', name).catch(() => {});
          continue;
        }
        if (!(st.state === 'running' && st.ready)) { check(tag, '开到 Done', false, { st, tail: (await linesOf(name)).slice(-15) }); await call('servers:stop', name, true).catch(() => {}); continue; }

        // ── 服务器列表信息 ──
        let info = null;
        for (let i = 0; i < 5; i++) {
          try { info = await statusPing(port, legacy ? 0 : 47); } catch (e) { info = { error: e.message }; }
          if (info && !info.error && info.max > 0) break;
          await sleep(3000); // pitfall-ok：老版本每 5 秒才更新一次列表信息里的人数
        }
        if (!legacy && info && info.protocol) protocol = Number(info.protocol);
        check(tag, `服务器列表里看得到：版本、MOTD（带「·」）、人数（端口 ${port}）`, !!(info && !info.error && /·/.test(info.motd || '') && info.max > 0), info);

        // ── 离线登录 ──
        if (protocol) {
          const player = 'AuroraTester';
          const lg = await offlineLogin(port, protocol, player);
          if (joinCheckable(protocol) && lg.ok && !(type === 'forge' && /^1\.7\./.test(mc))) {
            const joined = await waitLine(name, /AuroraTester.*joined the game|AuroraTester\[.*logged in/, 20000);
            const s2 = await status(name);
            check(tag, '离线名字真的登录进去了：日志里有进服、玩家列表里有', !!joined && s2.players.includes(player), { steps: lg.steps, joined, players: s2.players });
            lg.conn.close();
            const left = await waitLine(name, /AuroraTester (left the game|lost connection)/, 20000);
            await sleep(1000); // pitfall-ok：等玩家列表刷新
            check(tag, '断开后：日志里有离开、玩家列表空了', !!left && !(await status(name)).players.includes(player), { left });
          } else {
            check(tag, '离线名字登录成功', lg.ok, { steps: lg.steps, reason: lg.reason });
            if (lg.conn) lg.conn.close();
          }
        }

        // ── 插件服：插件命令有回应；真插件认得出、命令列出来 ──
        if (PLUGIN_TYPES.includes(type)) {
          await call('servers:command', name, 'plugins');
          const pl = await waitLine(name, /Plugins \(\d+\)|Server Plugins|Bukkit Plugins/i, 15000);
          check(tag, '插件命令有回应（插件系统在）', !!pl, (await linesOf(name)).slice(-6));
          if (realPlugin) {
            const pls = await call('servers:plugins', name);
            const lp = pls.plugins.find((p) => /luckperms/i.test(p.name));
            check(tag, `插件页认出真插件（${realPlugin}）：名字、版本、命令`, !!lp && !!lp.version && lp.commands.length > 0, lp ? { name: lp.name, version: lp.version, cmds: lp.commands.map((c) => c.name) } : pls.plugins.map((p) => p.name));
            const loaded = await waitLine(name, /LuckPerms/i, 5000);
            check(tag, '服务端真的加载了这个插件', !!loaded, (await linesOf(name)).filter((l) => /Plugins \(|LuckPerms/i.test(l)).slice(-4));
          }
        }

        // ── 一直显示的 TPS（启动器自己定时查） ──
        {
          const t0 = Date.now();
          let s = await status(name);
          while (!s.tps && !s.tpsError && Date.now() - t0 < 45000) { await sleep(1000); s = await status(name); } // pitfall-ok：轮询间隔
          const canTps = H.core('server/run').tpsCommand({ type, mc });
          check(tag, canTps ? `自动查到 TPS（${s.tps && s.tps.value}），查的命令不进控制台` : '这个版本查不了 TPS：说清楚原因',
            canTps ? !!s.tps && !(await linesOf(name)).some((l) => l === `> ${canTps}`) : /查不了 TPS/.test(s.tpsError), { tps: s.tps, err: s.tpsError });
        }

        // ── 游戏规则：开着时查、改（禁止火蔓延） ──
        if (protocol && !/^1\.[0-3](\.|$)/.test(mc)) {
          const g1 = await call('servers:gamerules', name);
          const fire = (g) => g.rules.find((r) => r.key === 'doFireTick');
          check(tag, `游戏规则：开着时读出来（火会蔓延 = ${fire(g1).value}，规则名 ${fire(g1).name}）`, g1.source === 'running' && fire(g1).name && fire(g1).value === 'true', g1.rules.map((r) => `${r.key}=${r.name}:${r.value}`));
          if (fire(g1).name) {
            const g2 = await call('servers:setGamerule', name, 'doFireTick', false);
            check(tag, '游戏规则：开着时关掉「火会蔓延」，再读是 false', fire(g2).value === 'false', fire(g2));
          }
          check(tag, '游戏规则：查的命令不进控制台', !(await linesOf(name)).some((l) => /^> gamerule \w+$/.test(l) || /<--\[HERE\]/.test(l)), (await linesOf(name)).slice(-6));
        }

        // ── 管理员和封禁：开着时发命令；被封的真的进不来，解封后又能进 ──
        if (protocol) {
          const who = 'AuroraTester'; // 刚才进过服的（服务端认得这个名字的写法；玩家菜单就是对在线玩家操作）
          let l = await call('servers:adminAct', name, 'op', who);
          check(tag, '设为管理员：写进 ops 列表', l.ops.some((o) => o.name.toLowerCase() === who.toLowerCase()), l.ops);
          l = await call('servers:adminAct', name, 'ban', who, 'test ban');
          // 1.20.2 起（还有 Forge 1.7.10）这个测试的客户端没走完进服，服务端没记住名字的写法，按小写记了：用它记的写法试，并且要有提醒
          const rec = (l.players.find((b) => b.name.toLowerCase() === who.toLowerCase()) || {}).name || who;
          await sleep(4500); // pitfall-ok：插件服默认 4 秒内同一个 IP 只能连一次（connection-throttle）
          const banned = await offlineLogin(port, protocol, rec);
          if (banned.conn) banned.conn.close();
          check(tag, `封禁玩家：列表里有（记成「${rec}」${rec !== who ? '，提醒了写法不一样' : ''}），登录被拒绝`, l.players.some((b) => b.name === rec) && !banned.ok && (rec === who || /没见过/.test(l.note || '')), { players: l.players, note: l.note, login: banned.reason });
          l = await call('servers:adminAct', name, 'pardon', rec);
          await sleep(4500); // pitfall-ok：插件服默认 4 秒内同一个 IP 只能连一次（connection-throttle）
          const back = await offlineLogin(port, protocol, rec);
          if (back.conn) { await sleep(500); back.conn.close(); } // pitfall-ok：让服务端处理完进服
          check(tag, '解封以后又能登录', !l.players.some((b) => b.name.toLowerCase() === who.toLowerCase()) && back.ok, { login: back.reason || back.steps });
          l = await call('servers:adminAct', name, 'banIp', '127.0.0.1');
          await sleep(4500); // pitfall-ok：插件服默认 4 秒内同一个 IP 只能连一次（connection-throttle）
          const ipb = await offlineLogin(port, protocol, 'AuroraIpTest');
          if (ipb.conn) ipb.conn.close();
          l = await call('servers:adminAct', name, 'pardonIp', '127.0.0.1');
          await sleep(4500); // pitfall-ok：插件服默认 4 秒内同一个 IP 只能连一次（connection-throttle）
          const ipBack = await offlineLogin(port, protocol, 'AuroraIpTest');
          if (ipBack.conn) { await sleep(500); ipBack.conn.close(); } // pitfall-ok：让服务端处理完进服
          check(tag, '封禁 IP：这个 IP 进不来；解封 IP 后又能进', !ipb.ok && ipBack.ok && !l.ips.length, { banned: ipb.reason, back: ipBack.reason || ipBack.steps });
          await sleep(1000); // pitfall-ok：等最后一个连接断开
          l = await call('servers:adminAct', name, 'deop', who);
          check(tag, '取消管理员', !l.ops.some((o) => o.name.toLowerCase() === who.toLowerCase()), l.ops);
          // 没进过服的名字：原版离线模式按小写记，要提醒；记的和写的一样就不提醒
          const ns = await call('servers:adminAct', name, 'ban', 'NeverSeenX');
          const nb = ns.players.find((b) => b.name.toLowerCase() === 'neverseenx');
          check(tag, `封禁没进过服的名字：记成「${nb && nb.name}」${ns.note ? '，提醒了写法不一样' : ''}`, !!nb && (nb.name === 'NeverSeenX' ? !ns.note : /没见过/.test(ns.note || '')), { players: ns.players, note: ns.note });
          await call('servers:adminAct', name, 'pardon', 'NeverSeenX');
        }

        // ── 停服、备份、导出 ──
        await call('servers:stop', name);
        const t2 = Date.now();
        while (!['stopped', 'crashed'].includes(st.state) && Date.now() - t2 < 120000) { await sleep(1000); st = await status(name); } // pitfall-ok：轮询间隔
        check(tag, '停服（存完世界）', st.state === 'stopped' && !(await H.core('server/run').isRunning(name)), { state: st.state, exitCode: st.exitCode, forcedAfterSave: st.forcedAfterSave });
        const b = await waitTask(await call('servers:backupWorld', name), 600000);
        check(tag, '备份世界', b.status === 'done', b.error);
        // 停着时：游戏规则从 level.dat 读（刚才关掉的火蔓延存下来了）；改了写回；管理员列表直接改文件
        if (protocol && !/^1\.[0-3](\.|$)/.test(mc)) {
          const g3 = await call('servers:gamerules', name);
          const r3 = (k) => g3.rules.find((r) => r.key === k);
          check(tag, '停着时从世界存档读游戏规则：火会蔓延还是 false（存下来了）', g3.source === 'level' && r3('doFireTick').value === 'false', g3.rules.map((r) => `${r.key}=${r.name}:${r.value}`));
          const g4 = await call('servers:setGamerule', name, 'keepInventory', true);
          check(tag, '停着时改游戏规则（死亡不掉落）：写进 level.dat，再读是 true', g4.rules.find((r) => r.key === 'keepInventory').value === 'true', g4.rules.find((r) => r.key === 'keepInventory'));
        }
        {
          const l = await call('servers:adminAct', name, 'op', 'OfflineOp');
          check(tag, '停着时设管理员：直接写进列表文件（离线 UUID）', l.ops.some((o) => o.name.toLowerCase() === 'offlineop' && (o.uuid === H.core('server/admin').offlineUuid('OfflineOp') || legacy || l.format === 'txt')), l);
        }

        saveTo = path.join(cloudRoot, `${name}.zip`);
        const ex = await waitTask(await call('servers:export', name, { world: true }), 900000);
        if (ex.status !== 'done' || !fs.existsSync(saveTo)) { check(tag, '导出 zip', false, ex.error || ex.status); continue; }
        const { ZipReader } = H.core('zip');
        const z = await ZipReader.open(saveTo);
        const names = z.entries.map((e) => e.name);
        const startBat = (await z.read(`${name}/start.bat`).catch(() => null) || Buffer.alloc(0)).toString('utf8');
        const readme = (await z.read(`${name}/开服说明.txt`).catch(() => null) || Buffer.alloc(0)).toString('utf8');
        const hasWorld = names.some((n) => n === `${name}/world/level.dat`);
        const noBackups = !names.some((n) => n.startsWith(`${name}/aurora-backups/`));
        const noLock = !names.some((n) => /session\.lock$/.test(n));
        const noLocalPath = !/[A-Za-z]:[\\/]/.test(startBat) && !names.some((n) => /^[A-Za-z]:|^\//.test(n));
        check(tag, `导出的 zip：有世界、start.bat、开服说明、EULA；没有启动器的备份、session.lock、本机路径（${(fs.statSync(saveTo).size / 1048576).toFixed(1)} MB）`,
          hasWorld && !!startBat && !!readme && names.includes(`${name}/eula.txt`) && noBackups && noLock && noLocalPath,
          { hasWorld, startBat: startBat.slice(0, 200), readme: !!readme, noBackups, noLock, noLocalPath });
        if (PLUGIN_TYPES.includes(type)) check(tag, '导出的 zip：带着 plugins 文件夹', names.some((n) => n.startsWith(`${name}/plugins/`)), names.filter((n) => /plugins/.test(n)).slice(0, 5));
        if (['fabric', 'forge', 'neoforge', 'quilt'].includes(type) || type === 'mohist' || type === 'arclight') check(tag, '导出的 zip：带着加载器的库（libraries 或 .fabric）', names.some((n) => n.startsWith(`${name}/libraries/`) || n.startsWith(`${name}/.fabric/`)), names.length);

        // ── 假装是云服务器：解压到新文件夹，照 start.bat 开 ──
        const cloud = path.join(cloudRoot, name);
        await z.extractAll(cloud);
        await z.close();
        const home = path.join(cloud, name);
        const args = batArgs(startBat);
        const javaExe = java || (await H.core('server/install').javaFor(mc, null, (await call('servers:get', name)).javaMin || 0)).path.replace(/javaw\.exe$/i, 'java.exe');
        const child = spawn(javaExe, args, { cwd: home, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        cleanup.push(child.pid);
        let out = '';
        child.stdout.on('data', (d) => { out += d.toString('utf8'); });
        child.stderr.on('data', (d) => { out += d.toString('utf8'); });
        const t3 = Date.now();
        while (!/Done \([\d.,]+s\)!|For help, type "help"/.test(out) && child.exitCode === null && Date.now() - t3 < 900000) await sleep(1000); // pitfall-ok：轮询间隔
        const up = /Done \([\d.,]+s\)!|For help, type "help"/.test(out);
        check(tag, '解压到新文件夹（假装是云服务器）、照 start.bat 开服：开到 Done', up, up ? '' : out.slice(-1500));
        if (up) {
          let info2 = null;
          try { info2 = await statusPing(port, protocol); } catch (e) { info2 = { error: e.message }; }
          check(tag, '云服务器那份：列表信息一样（MOTD、端口跟着走）', !!(info2 && !info2.error && info && info2.motd === info.motd), { before: info && info.motd, after: info2 });
          if (protocol) {
            const lg2 = await offlineLogin(port, protocol, 'AuroraCloud');
            check(tag, '云服务器那份：离线名字能登录', lg2.ok, { steps: lg2.steps, reason: lg2.reason });
            if (lg2.conn) { await sleep(2000); lg2.conn.close(); } // pitfall-ok：让服务端处理完进服
          }
          child.stdin.write('stop\n');
          const t4 = Date.now();
          while (child.exitCode === null && child.signalCode === null && Date.now() - t4 < 90000) await sleep(500); // pitfall-ok：轮询间隔
        }
        if (child.exitCode === null && child.signalCode === null) await killTree(child.pid);
        await sleep(1000); // pitfall-ok：等文件句柄放开

        // ── 不带世界的包（只测一种就够） ──
        if (combo === combos[0]) {
          saveTo = path.join(cloudRoot, `${name}-noworld.zip`);
          const ex2 = await waitTask(await call('servers:export', name, { world: false }), 900000);
          const z2 = await ZipReader.open(saveTo);
          const n2 = z2.entries.map((e) => e.name);
          const rd2 = (await z2.read(`${name}/开服说明.txt`)).toString('utf8');
          await z2.close();
          check(tag, '不带世界的包：没有 world、world_nether、world_the_end，说明里写了会新生成', ex2.status === 'done' && !n2.some((n) => /\/world(_nether|_the_end)?\//.test(n)) && /没有世界/.test(rd2), { count: n2.length });
        }
        await call('servers:remove', name).catch((e) => check(tag, '删除', false, e.message));
      } catch (e) {
        check(tag, '测试本身出错', false, e.stack);
        await call('servers:stop', name, true).catch(() => {});
      }
    }
  } catch (e) {
    check('打包', '测试本身出错', false, e.stack);
  }
  for (const pid of cleanup) await killTree(pid);
  finish();
});
