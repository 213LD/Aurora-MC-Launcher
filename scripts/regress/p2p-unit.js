'use strict';
/**
 * 一键联机 + 服务端的快速测试（不联网、不开窗口，放在 npm test 里）：
 * 房间码、信令编解码和坏输入、联机中心的成员和心跳超时、局域网消息、节点地址、配置对比的清洗、
 * 正版房主的验证中转（假的 Mojang）、服务端的 server.properties、崩溃原因、玩家进出、启动命令、端口挑选。
 *   electron scripts/regress/p2p-unit.js all
 */
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const crypto = require('crypto');
const { app } = require('electron');
const H = require('./harness');

const { setup, check, finish, sleep } = H;
const P = (m) => require(path.join(H.REPO, 'src', 'main', 'core', 'p2p', m));
const S = (m) => require(path.join(H.REPO, 'src', 'main', 'core', 'server', m));

app.whenReady().then(async () => {
  try {
    setup('p2p-unit');
    H.core('config').load();
    await roomcodeTests();
    await scaffoldTests();
    await lanTests();
    nodeTests();
    await profileTests();
    await authTests();
    await serverTests();
  } catch (e) {
    check('P2P', '测试本身出错', false, e.stack);
  }
  finish();
});

async function roomcodeTests() {
  const r = P('roomcode');
  const ex = r.parse('U/YNZE-U61D-2206-HXRG');
  check('房间码', '规范里的例子：网络名和密钥对', ex && ex.networkName === 'scaffolding-mc-YNZE-U61D' && ex.secret === '2206-HXRG', ex);
  check('房间码', '小写、空格、不写 U/ 和横线也认', (r.parse(' ynze u61d 2206 hxrg ') || {}).code === 'U/YNZE-U61D-2206-HXRG');
  check('房间码', '改一个字：校验不过', r.parse('U/YNZE-U61D-2206-HXRH') === null && r.problem('U/YNZE-U61D-2206-HXRH') === 'checksum');
  check('房间码', '写成字母 O：提示多半是数字 0', r.problem('U/YNZE-U61D-22O6-HXRG') === 'io');
  check('房间码', '少一位：提示长度', r.problem('U/YNZE-U61D-2206-HXR') === 'length');
  let bad = 0;
  const seen = new Set();
  for (let i = 0; i < 2000; i++) { const c = r.generate(); seen.add(c); if (!r.parse(c)) bad++; }
  check('房间码', '生成 2000 个都合法、没有重复', bad === 0 && seen.size === 2000, { bad, uniq: seen.size });
  check('房间码', '联机中心主机名：端口范围 1025 ~ 65535', r.centerPort('scaffolding-mc-server-33768') === 33768 && r.centerPort('scaffolding-mc-server-1024') === 0 && r.centerPort('scaffolding-mc-server-77844') === 0 && r.centerPort('scaffolding-mc-server-n8') === 0);
}

async function scaffoldTests() {
  const s = P('scaffold');
  // 编解码
  const req = s.encodeRequest('c:ping', Buffer.from('hi'));
  const d = s.decodeRequest(req);
  check('信令', '请求编解码一致', d && d.type === 'c:ping' && d.body.toString() === 'hi' && d.used === req.length);
  check('信令', '不够一条时返回 null（等后面的数据）', s.decodeRequest(req.subarray(0, 4)) === null);
  let threw = false;
  try { s.encodeRequest('C:Ping'); } catch { threw = true; }
  check('信令', '请求类型只能是小写字母、数字、下划线', threw);
  const huge = Buffer.alloc(1 + 6 + 4); huge.writeUInt8(6, 0); huge.write('c:ping', 1); huge.writeUInt32BE(s.MAX_BODY + 1, 7);
  threw = false;
  try { s.decodeRequest(huge); } catch { threw = true; }
  check('信令', '声明的长度超过 4 MB 直接拒绝（不按它申请内存）', threw);

  // 房主 + 加入：完整握手、成员、超时
  let port = 0;
  const members = [];
  const host = s.createHost({ host: { name: 'Host', machine_id: 'mh', vendor: 'T' }, getServerPort: () => port, getProfile: () => ({ mc: '1.21.1' }), onMembers: (l) => members.push(l.length) });
  const sp = await host.listen(0);
  const c = await s.connect('127.0.0.1', sp);
  const hs = await s.handshake(c, { name: 'G', machine_id: 'mg', vendor: 'T' });
  check('信令', '握手：协商出全部基础协议 + aurora:profile；房主没开游戏时端口是 0', hs.serverPort === 0 && s.BASE_PROTOCOLS.every((p) => hs.protocols.includes(p)) && hs.protocols.includes('aurora:profile'), hs);
  port = 25565;
  check('信令', '房主开了游戏：拿到端口', (await s.getServerPort(c)) === 25565);
  const ping = await c.request('c:ping', Buffer.alloc(64, 7));
  check('信令', 'c:ping 最多原样回 32 字节', ping.status === 0 && ping.body.length === 32);
  const list = await s.getMembers(c);
  check('信令', '成员列表：房主在第一个、来加入的人在', list[0].kind === 'HOST' && list.some((m) => m.name === 'G' && m.kind === 'GUEST'), list);
  const same = await c.request('c:player_ping', JSON.stringify({ name: 'X', machine_id: 'mh', vendor: 'T' }));
  check('信令', '冒用房主的 machine_id 报到：拒绝', same.status === 255);
  const junk = await c.request('c:player_ping', 'not json');
  check('信令', '报到内容不是 JSON：回错误、不崩', junk.status === 255);
  // 一个连接上连发多个请求：按顺序回
  const rs = await Promise.all([c.request('c:ping', Buffer.from('a')), c.request('c:ping', Buffer.from('b')), c.request('c:ping', Buffer.from('c'))]);
  check('信令', '连发三个请求：回复顺序对', rs.map((x) => x.body.toString()).join('') === 'abc');
  // 坏数据：随机字节不让房主崩
  for (let i = 0; i < 30; i++) {
    await new Promise((res) => { const x = net.connect(sp, '127.0.0.1', () => { x.write(crypto.randomBytes(1 + (i * 37) % 300)); setTimeout(() => { x.destroy(); res(); }, 20); }); x.on('error', res); });
  }
  check('信令', '30 次随机字节以后联机中心还在回答', (await c.request('c:ping', Buffer.from('ok'))).body.toString() === 'ok');
  // 心跳超时：10 秒没报到就从成员里拿掉
  c.close();
  const t0 = Date.now();
  while (host.members().some((m) => m.machine_id === 'mg') && Date.now() - t0 < 15000) await sleep(500); // pitfall-ok：轮询间隔
  check('信令', '10 秒没心跳：从成员里拿掉', !host.members().some((m) => m.machine_id === 'mg') && Date.now() - t0 >= 8000, Date.now() - t0);
  await host.close();
  // 清洗
  const cp = s.cleanPlayer({ name: 'x'.repeat(500), machine_id: 'm', vendor: 'v', extra: '<script>' });
  check('信令', '别人发来的玩家信息：名字截断、多余字段去掉', cp.name.length === 64 && !('extra' in cp));
}

async function lanTests() {
  const l = P('lan');
  check('局域网', '认出「Started serving on」（1.13+）和「Started on」（1.7 ~ 1.12）', l.portFromLog('[Server thread/INFO]: Started serving on 51234') === 51234 && l.portFromLog('[Server thread/INFO]: Started on 58423') === 58423);
  check('局域网', '不是开局域网的行不算；端口越界不算', l.portFromLog('Starting minecraft server version 1.21') === 0 && l.portFromLog('Started serving on 99999') === 0);
  check('局域网', '局域网消息：解析世界名和端口', JSON.stringify(l.parseAnnounce(Buffer.from('[MOTD]Steve - 新的世界[/MOTD][AD]51234[/AD]'))) === JSON.stringify({ motd: 'Steve - 新的世界', port: 51234 }));
  check('局域网', '放进列表的房间名里的标记被去掉（不能伪造端口）', l.announceText('a[AD]1[/AD]b', 25565) === '[MOTD]a1b[/MOTD][AD]25565[/AD]');
  // 真的发到本机 4445：听得到
  const dgram = require('dgram');
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const got = [];
  sock.on('message', (m, r) => got.push({ t: m.toString(), from: r.address }));
  await new Promise((r) => sock.bind(4445, r));
  const stop = l.announce('测试房间', 40001, { interval: 200 });
  const t0 = Date.now();
  while (!got.length && Date.now() - t0 < 3000) await sleep(100); // pitfall-ok：轮询间隔
  stop(); sock.close();
  check('局域网', '发到 127.0.0.1:4445 的消息收得到（来源是 127.0.0.1）', got.some((g) => g.from === '127.0.0.1' && g.t === '[MOTD]测试房间[/MOTD][AD]40001[/AD]'), got.slice(0, 2));
}

function nodeTests() {
  const n = P('nodes');
  check('节点', '合法的节点地址', ['tcp://a.b:11010', 'udp://1.2.3.4:5', 'https://etnode.zkitefly.eu.org/node1', 'wss://x.y:443/path'].every((x) => !n.validate(x)));
  check('节点', '不合法的：没端口的 tcp、别的协议、带空格、端口越界', ['tcp://a.b', 'ftp://a.b:1', 'tcp://a b:1', 'tcp://a.b:70000', ''].every((x) => !!n.validate(x)));
  const eff = n.effective({ nodes: ['tcp://mine.example:1', 'bad', 'tcp://public.easytier.top:11010'], defaultNodes: true });
  check('节点', '自己的在前、坏的去掉、和默认的去重', eff[0] === 'tcp://mine.example:1' && !eff.includes('bad') && eff.filter((x) => x === 'tcp://public.easytier.top:11010').length === 1, eff);
  check('节点', '关掉默认节点：只剩自己的', JSON.stringify(n.effective({ nodes: ['tcp://mine.example:1'], defaultNodes: false })) === JSON.stringify(['tcp://mine.example:1']));
  check('节点', '默认节点包含陶瓦联机用的四个（两边才找得到）', ['tcp://public.easytier.top:11010', 'tcp://public2.easytier.cn:54321', 'https://etnode.zkitefly.eu.org/node1', 'https://etnode.zkitefly.eu.org/node2'].every((x) => n.DEFAULT_NODES.includes(x)));
}

async function profileTests() {
  const p = P('profilesync');
  const clean = p.sanitize({ name: 'a', mc: '1.21.1', loader: { type: 'fabric', version: '0.16' }, mods: [{ name: 'X', file: '..\\..\\evil.jar', sha1: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01', modrinth: { projectId: 'AANobbMI', versionId: '<bad>' } }, { file: 'y.jar', sha1: 'nothex' }] });
  check('配置对比', '别人发来的配置：文件名只留最后一段、SHA-1 统一小写、坏的 ID 去掉', clean.mods[0].file === 'evil.jar' && clean.mods[0].sha1 === 'abcdef0123456789abcdef0123456789abcdef01' && clean.mods[0].modrinth.versionId === '' && clean.mods[1].sha1 === '', clean.mods);
  check('配置对比', '不是对象：返回 null', p.sanitize('x') === null && p.sanitize(null) === null);
  const many = p.sanitize({ mods: Array.from({ length: 5000 }, (_, i) => ({ file: `${i}.jar` })) });
  check('配置对比', 'Mod 列表最多收 1000 个', many.mods.length === 1000);

  // 用真的 Mod 文件：房主 HostFab（3 个 Mod：两边都要的 a、b，只装在客户端的 mini），来加入的人 GuestFab（a 一样、b 版本不同、没有 mini、多一个 extra）
  const { ZipWriter } = H.core('zip');
  const modJar = async (file, id, version, env) => {
    const z = await ZipWriter.create(file);
    await z.addBuffer('fabric.mod.json', Buffer.from(JSON.stringify({ schemaVersion: 1, id, version, name: id.toUpperCase(), environment: env || '*' })));
    await z.close();
  };
  const mods = H.core('mods');
  await H.fakeVersion('1.21.1', { loader: false }); // 两个配置的游戏版本一样（都继承 1.21.1）
  for (const [id, list] of [['HostFab', [['a', '1.0'], ['b', '2.0'], ['mini', '1.0', 'client']]], ['GuestFab', [['a', '1.0'], ['b', '1.5'], ['extra', '1.0']]]]) {
    await H.fakeVersion(id, { extra: { inheritsFrom: '1.21.1' } });
    const { dir } = await mods.targetDir(id);
    fs.mkdirSync(dir, { recursive: true });
    for (const [mid, ver, env] of list) await modJar(path.join(dir, `${mid}-${ver}.jar`), mid, ver, env);
  }
  // 同一个文件（a）两边要一模一样：从房主那边复制过去
  fs.copyFileSync(path.join((await mods.targetDir('HostFab')).dir, 'a-1.0.jar'), path.join((await mods.targetDir('GuestFab')).dir, 'a-1.0.jar'));
  const desc = await p.describe('HostFab');
  check('配置对比', '房主的配置信息：加载器、3 个启用的 Mod（带 SHA-1、Mod ID、只装在客户端的标记）', desc && desc.loader && desc.loader.type === 'fabric' && desc.mods.length === 3 && desc.mods.every((m) => /^[0-9a-f]{40}$/.test(m.sha1)) && desc.mods.find((m) => m.id === 'mini').env === 'client', desc);
  const diff = await p.compare(desc, 'GuestFab');
  check('配置对比', '对比：a 一样不列；b 版本不同；mini 缺但只装在客户端不挡；extra 是多装的；游戏版本一样', diff.sameGame && diff.different.length === 1 && diff.different[0].host.id === 'b' && diff.missing.length === 1 && diff.missing[0].id === 'mini' && diff.extra.length === 1 && diff.extra[0].name === 'EXTRA' && diff.ok === false, { different: diff.different.map((x) => x.host.id), missing: diff.missing.map((x) => x.id), extra: diff.extra, ok: diff.ok });
  const same = await p.compare(desc, 'HostFab');
  check('配置对比', '和自己比：一样（不弹提醒）', same.ok && !same.missing.length && !same.different.length, same);
  // 服务端：只装在客户端的 mini 不放进服务端
  const sm = require(path.join(H.REPO, 'src', 'main', 'core', 'server', 'servermods'));
  const el = await sm.eligible('HostFab');
  check('服务端', '从游戏配置挑服务端的 Mod：只装在客户端的不放', el.keep.map((m) => m.file).sort().join(',') === 'a-1.0.jar,b-2.0.jar' && el.clientOnly.length === 1, { keep: el.keep.map((m) => m.file), clientOnly: el.clientOnly });

  // ── 游戏配置的一键修复（静态检查）：拆出 modIssues 以后客户端照旧认得出 ──
  await H.fakeVersion('BadFab', { extra: { inheritsFrom: '1.21.1' } });
  const { dir: bdir } = await mods.targetDir('BadFab');
  fs.mkdirSync(bdir, { recursive: true });
  const fj = async (f, j) => { const z = await ZipWriter.create(path.join(bdir, f)); await z.addBuffer('fabric.mod.json', Buffer.from(JSON.stringify({ schemaVersion: 1, version: '1.0.0', environment: '*', ...j }))); await z.close(); };
  await fj('needs-lib.jar', { id: 'needslib', name: 'Needs Lib', depends: { nonexistent_lib: '*' } });
  await fj('old-version.jar', { id: 'oldversion', name: 'Old Version', depends: { minecraft: '1.20.1' } });
  await fj('dup-a.jar', { id: 'dupmod', name: 'Dup' });
  await fj('dup-b.jar', { id: 'dupmod', name: 'Dup', version: '1.1.0' });
  { const z = await ZipWriter.create(path.join(bdir, 'forge-only.jar')); await z.addBuffer('META-INF/mods.toml', Buffer.from('modLoader="javafml"\nloaderVersion="[47,)"\n[[mods]]\nmodId="forgeonly"\nversion="1.0"\n')); await z.close(); }
  const sc = await H.core('troubleshoot').staticCheck('BadFab');
  const st = sc.issues.map((i) => i.type);
  check('一键修复', '游戏配置的静态检查：缺前置、MC 版本不符、Forge 的 Mod、重复的 Mod 都认得出', ['missing-dep', 'mc-version', 'loader', 'duplicate'].every((x) => st.includes(x)), sc.issues.map((i) => `${i.type}:${i.title}`));
  check('一键修复', '每条问题的 id 不重复（界面按 id 认）', new Set(sc.issues.map((i) => i.id)).size === sc.issues.length, sc.issues.map((i) => i.id));
}

/** 正版房主的验证中转：假的 Mojang 上游 */
async function authTests() {
  const a = P('authproxy');
  const calls = [];
  const up = http.createServer((req, res) => {
    calls.push(`${req.method} ${req.url} ${req.headers.authorization || ''}`);
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/session/minecraft/hasJoined') {
      if (u.searchParams.get('username') === 'Premium') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ id: '11111111111111111111111111111111', name: 'Premium', properties: [{ name: 'textures', value: Buffer.from('{}').toString('base64'), signature: 'mojang' }] })); return; }
      res.writeHead(204); res.end(); return;
    }
    if (u.pathname === '/session/minecraft/join') { res.writeHead(204); res.end(); return; }
    if (u.pathname === '/publickeys') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ profilePropertyKeys: [{ publicKey: 'MOJ' }], playerCertificateKeys: [{ publicKey: 'CERT' }] })); return; }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${up.address().port}`;
  a.setUpstream({ session: base, api: base, services: base });
  a.setAllowOffline(true);
  await a.start();
  const root = a.apiRoot();
  const get = (p, opts = {}) => new Promise((res) => { const rq = http.request(`${root}${p}`, { method: opts.method || 'GET', headers: opts.headers || {} }, (r) => { let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => res({ status: r.statusCode, body: b })); }); rq.on('error', (e) => res({ status: 0, body: e.message })); if (opts.body) rq.write(opts.body); rq.end(); });
  const meta = JSON.parse((await get('')).body);
  check('验证中转', '元数据有公钥、皮肤域名是 Mojang 的', /BEGIN PUBLIC KEY/.test(meta.signaturePublickey) && meta.skinDomains.includes('.minecraft.net'));
  const prem = await get('sessionserver/session/minecraft/hasJoined?username=Premium&serverId=abc');
  const pj = JSON.parse(prem.body || '{}');
  const ok = pj.properties && crypto.verify('sha1', Buffer.from(pj.properties[0].value), meta.signaturePublickey, Buffer.from(pj.properties[0].signature, 'base64'));
  check('验证中转', '正版玩家：照常转给 Mojang，皮肤属性用自己的密钥重签（authlib-injector 验得过）', prem.status === 200 && pj.id === '11111111111111111111111111111111' && ok, prem);
  const off = await get('sessionserver/session/minecraft/hasJoined?username=Steve&serverId=abc');
  const oj = JSON.parse(off.body || '{}');
  check('验证中转', '离线玩家（Mojang 说没验证）：开关打开时放行，用标准离线 UUID', off.status === 200 && oj.name === 'Steve' && oj.id === a.offlineUUID('Steve') && oj.id === H.core('auth/accounts').offlineUUID('Steve'), oj);
  const prof = await get(`sessionserver/session/minecraft/profile/${oj.id}?unsigned=false`);
  check('验证中转', '放行过的离线玩家：按 UUID 查资料也能查到', prof.status === 200 && JSON.parse(prof.body).name === 'Steve');
  const evil = await get('sessionserver/session/minecraft/hasJoined?username=a%20b&serverId=x');
  check('验证中转', '名字不合法：不放行', evil.status === 204);
  a.setAllowOffline(false);
  const off2 = await get('sessionserver/session/minecraft/hasJoined?username=Alex&serverId=abc');
  check('验证中转', '开关关掉：离线玩家照常被拒绝', off2.status === 204);
  const join = await get('sessionserver/session/minecraft/join', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer TOKEN' }, body: '{"accessToken":"T","selectedProfile":"x","serverId":"y"}' });
  check('验证中转', '房主进别的正版服务器：join 原样转给 Mojang', join.status === 204 && calls.some((c) => c.startsWith('POST /session/minecraft/join')));
  const keys = JSON.parse((await get('minecraftservices/publickeys')).body);
  check('验证中转', '1.19+ 公钥：资料签名公钥里加上自己的、聊天证书公钥不动', keys.profilePropertyKeys.length === 2 && keys.profilePropertyKeys[1].publicKey === 'MOJ' && keys.playerCertificateKeys[0].publicKey === 'CERT');
  const trav = await get('minecraftservices/../../etc');
  check('验证中转', '服务接口的路径不能跳出去', trav.status === 404 || trav.status === 502 || trav.status === 200 && !/etc/.test(calls[calls.length - 1] || ''), trav.status);
  a.stop();
  up.close();

  // 离线账户的本地皮肤服务（开房间时离线房主靠它放行朋友）：元数据能取、陌生名字的 hasJoined 放行且签名验得过
  const skin = H.core('skinserver');
  await skin.start();
  let pre = '';
  try { pre = skin.prefetched(); } catch (e) { pre = `抛错：${e.message}`; }
  const sroot = skin.apiRoot();
  const sget = (p) => new Promise((res) => http.get(`${sroot}${p}`, (r) => { let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => res({ status: r.statusCode, body: b })); }).on('error', (e) => res({ status: 0, body: e.message })));
  const sm = await sget('');
  check('皮肤服务', '元数据能取（以前生成密钥写错，一直 500，皮肤服务起不来）', sm.status === 200 && /BEGIN PUBLIC KEY/.test(sm.body) && pre.length > 100, { status: sm.status, body: sm.body.slice(0, 120), pre: pre.slice(0, 60) });
  const sj = await sget('sessionserver/session/minecraft/hasJoined?username=Friend_1&serverId=x');
  let sok = false;
  try { const j = JSON.parse(sj.body); const pk = JSON.parse(sm.body).signaturePublickey; sok = j.name === 'Friend_1' && crypto.verify('sha1', Buffer.from(j.properties[0].value), pk, Buffer.from(j.properties[0].signature, 'base64')); } catch { sok = false; }
  check('皮肤服务', '局域网里的离线朋友（陌生名字）：放行，签名验得过', sj.status === 200 && sok, sj.body.slice(0, 160));
  skin.stop();
}

/**
 * 停服时存完世界却卡着不退的服务端（Paper 偶尔停在 Closing Server）：用 JDK 编一个假服务端，
 * 在控制台打 stop → 存完后被结束 → 不能再算「还开着」（被强行结束的进程 exitCode 一直是 null）。没有 javac 就跳过
 */
async function hangAfterSave(servers, run) {
  const { execFileSync } = require('child_process');
  let javac = '';
  try { javac = execFileSync('where', ['javac'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/)[0].trim(); } catch { /* 没装 JDK */ }
  if (!javac || !fs.existsSync(javac)) { console.log('SKIP [服务端] 卡住的服务端：这台电脑没有 javac'); return; }
  const bin = path.dirname(javac);
  const { id } = await servers.createDir('卡住的服');
  const dir = servers.dirOf(id);
  const src = path.join(dir, 'FakeServer.java');
  // 假服务端：开好、有人进来（带 IP）、认得 doFireTick / keepInventory 两条规则（别的规则名报「不认识」）、回 tick query；
  // 打 stop 后存完世界卡住不退
  fs.writeFileSync(src, String.raw`
public class FakeServer {
  static void say(String s) { System.out.println("[12:00:00] [Server thread/INFO]: " + s); System.out.flush(); }
  public static void main(String[] a) throws Exception {
    java.util.Map<String, String> rules = new java.util.HashMap<>();
    rules.put("doFireTick", "true"); rules.put("keepInventory", "false");
    say("Done (0.1s)! For help, type \"help\"");
    say("Steve[/10.1.2.3:5555] logged in with entity id 7 at (0.5, 64.0, 0.5)");
    say("Steve joined the game");
    java.io.BufferedReader r = new java.io.BufferedReader(new java.io.InputStreamReader(System.in)); String l;
    while ((l = r.readLine()) != null) {
      String[] p = l.trim().split(" ");
      if (p[0].equals("stop")) { say("Saving worlds"); say("Closing Server"); Thread.sleep(600000); } // pitfall-ok：这是假服务端的 Java 源码，故意卡住不退
      else if (p[0].equals("tick") && p.length > 1 && p[1].equals("query")) { say("The game is running normally"); say("Average time per tick: 12.5ms (Target: 50.0ms)"); }
      else if (p[0].equals("gamerule") && p.length >= 2) {
        if (!rules.containsKey(p[1])) { say("Incorrect argument for command"); say("gamerule " + p[1] + "<--[HERE]"); }
        else if (p.length == 2) say("Gamerule " + p[1] + " is currently set to: " + rules.get(p[1]));
        else { rules.put(p[1], p[2]); say("Gamerule " + p[1] + " is now set to: " + p[2]); }
      }
    }
  }
}
`);
  execFileSync(javac, ['-d', dir, src], { windowsHide: true });
  execFileSync(path.join(bin, 'jar.exe'), ['cfe', path.join(dir, 'server.jar'), 'FakeServer', '-C', dir, 'FakeServer.class'], { windowsHide: true });
  await servers.writeMeta(id, { type: 'vanilla', mc: '1.21.1', launch: { jar: 'server.jar' }, memory: { max: 512 }, java: path.join(bin, 'java.exe') });
  await servers.acceptEula(id);
  run.timing.savedGrace = 1500;
  run.timing.tpsFirst = 300;
  await run.start(id);
  const until = async (fn, ms) => { const t0 = Date.now(); while (!fn() && Date.now() - t0 < ms) await sleep(100); return fn(); }; // pitfall-ok：轮询间隔
  await until(() => run.status(id).state === 'running', 20000);
  // 玩家的 IP（玩家菜单的「封禁 IP」用）、自动查 TPS（不进控制台）
  await until(() => run.status(id).tps, 10000);
  const s1 = run.status(id);
  const shown = () => run.lines(id, { after: 0 }).lines.map((x) => x.text);
  check('服务端', '记下玩家的 IP：名字[/IP:端口] logged in', s1.ips && s1.ips.Steve === '10.1.2.3', s1.ips);
  check('服务端', '开好后自己查 TPS（tick query 算出 20），命令和回显不进控制台', s1.tps && s1.tps.value === 20 && !shown().some((t) => /tick query|Average time per tick/.test(t)), { tps: s1.tps, lines: shown().slice(-5) });
  // 游戏规则：开着时发 gamerule 查（不进控制台），版本没有的规则认得出来
  const gamerules = S('gamerules');
  const g1 = await gamerules.list(id);
  const rule = (g, k) => g.rules.find((x) => x.key === k);
  check('服务端', '游戏规则：开着时问服务端，认得出现在的值；这个版本没有的规则标出来', g1.source === 'running' && rule(g1, 'doFireTick').value === 'true' && rule(g1, 'keepInventory').value === 'false' && rule(g1, 'mobGriefing').name === '', g1.rules.map((r) => `${r.key}=${r.name}:${r.value}`));
  check('服务端', '游戏规则：查的命令和回显不进控制台', !shown().some((t) => /gamerule|<--\[HERE\]|Incorrect argument/.test(t)), shown().slice(-6));
  const g2 = await gamerules.set(id, 'doFireTick', false);
  check('服务端', '游戏规则：开着时改（禁止火蔓延）再读回来是 false', rule(g2, 'doFireTick').value === 'false', rule(g2, 'doFireTick'));
  let noRule = '';
  try { await gamerules.set(id, 'mobGriefing', false); } catch (e) { noRule = e.message; }
  check('服务端', '游戏规则：这个版本没有的规则说清楚', /没有「生物会破坏地形」/.test(noRule), noRule);
  run.timing.tpsFirst = 5000;
  run.command(id, 'stop');
  const stopped = await until(() => run.status(id).state === 'stopped', 20000);
  const st = run.status(id);
  check('服务端', '存完世界卡着不退：过一会儿结束进程，算正常停服', stopped && st.forcedAfterSave === true, st);
  check('服务端', '被结束以后不再算「还开着」（能删、能再开）', !run.isRunning(id) && !run.alive(null), { running: run.isRunning(id), exitCode: st.exitCode });
  run.timing.savedGrace = 15000;
}

/**
 * 翻译：八家（谷歌、小牛、火山、阿里云、讯飞、百度、Azure、DeepL）都对着本机的假服务测——
 * 带对的密钥头与签名（含讯飞 Date 头 / 火山 V4 / 阿里云 HMAC-SHA1）、没填密钥和密钥不对说清楚、缓存、配置加密存储、迁移不带密钥
 */
async function translateTests() {
  const tr = H.core('translate');
  const config = H.core('config');
  const seen = [];
  const pct = (s) => encodeURIComponent(String(s))
    .replace(/!/g, '%21').replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\*/g, '%2A');
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const u = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
      seen.push({ path: u.pathname, q: Object.fromEntries(u.searchParams), headers: req.headers, body });
      const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (u.pathname === '/translate_a/single') return json(200, [[[`G:${u.searchParams.get('q')}`, u.searchParams.get('q')]]]);
      if (u.pathname === '/translate' || u.pathname === '/translator/text/v3.0/translate') {
        return req.headers['ocp-apim-subscription-key'] === 'good'
          ? json(200, [{ translations: [{ text: `A:${JSON.parse(body)[0].Text}`, to: u.searchParams.get('to'), ep: u.pathname }] }])
          : json(401, { error: { message: 'bad key' } });
      }
      if (u.pathname === '/v2/translate') return /DeepL-Auth-Key good/.test(req.headers.authorization || '') ? json(200, { translations: [{ text: `D:${JSON.parse(body).text[0]}` }] }) : json(403, {});
      if (u.pathname === '/api/trans/vip/translate') {
        const f = Object.fromEntries(new URLSearchParams(body));
        const sign = crypto.createHash('md5').update(`${f.appid}${f.q}${f.salt}secret`).digest('hex');
        return f.sign === sign ? json(200, { from: 'en', to: f.to, trans_result: [{ src: f.q, dst: `B:${f.q}` }] }) : json(200, { error_code: '54001', error_msg: 'Invalid Sign' });
      }
      if (u.pathname === '/NiuTransServer/translation') {
        const d = JSON.parse(body);
        return d.apikey === 'niu-good' ? json(200, { from: d.from, to: d.to, tgt_text: `N:${d.src_text}` }) : json(200, { error_code: '13003', error_msg: 'Invalid apikey' });
      }
      if (u.pathname === '/' && !u.searchParams.get('Action')) {
        // 阿里云通用翻译（form POST + HMAC-SHA1）
        const f = Object.fromEntries(new URLSearchParams(body));
        const sigGot = f.Signature || '';
        const copy = { ...f };
        delete copy.Signature;
        const canon = Object.keys(copy).sort().map((k) => `${pct(k)}=${pct(copy[k])}`).join('&');
        const expected = crypto.createHmac('sha1', 'ali-sec&').update(`POST&${pct('/')}&${pct(canon)}`, 'utf8').digest('base64');
        return sigGot === expected && f.Action === 'TranslateGeneral'
          ? json(200, { Code: '200', Data: { Translated: `AL:${f.SourceText}` } })
          : json(400, { Code: 'SignatureDoesNotMatch', Message: 'bad signature' });
      }
      if (u.pathname === '/' && u.searchParams.get('Action') === 'TranslateText') {
        // 火山翻译 SignV4（kDate 直接用 secret，不加 volc+）
        const auth = req.headers.authorization || '';
        const xDate = req.headers['x-date'] || '';
        const xSha = req.headers['x-content-sha256'] || '';
        const bodyHash = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
        const shortDate = xDate.slice(0, 8);
        const scope = `${shortDate}/cn-north-1/translate/request`;
        const canonReq = `POST\n/\nAction=TranslateText&Version=2020-06-01\ncontent-type:application/json\nhost:${req.headers.host}\nx-content-sha256:${bodyHash}\nx-date:${xDate}\n\ncontent-type;host;x-content-sha256;x-date\n${bodyHash}`;
        const strToSign = `HMAC-SHA256\n${xDate}\n${scope}\n${crypto.createHash('sha256').update(canonReq, 'utf8').digest('hex')}`;
        const h = (key, msg) => crypto.createHmac('sha256', key).update(msg, 'utf8').digest();
        const kSign = h(h(h(h('volc-sec', shortDate), 'cn-north-1'), 'translate'), 'request');
        const expectSig = crypto.createHmac('sha256', kSign).update(strToSign, 'utf8').digest('hex');
        const ok = xSha === bodyHash && auth === `HMAC-SHA256 Credential=ak-volc/${scope}, SignedHeaders=content-type;host;x-content-sha256;x-date, Signature=${expectSig}`;
        const txt = JSON.parse(body).TextList[0];
        return ok ? json(200, { TranslationList: [{ Translation: `VC:${txt}` }] })
          : json(403, { ResponseMetadata: { Error: { Code: 'SignatureDoesNotMatch', Message: 'bad v4' } } });
      }
      if (u.pathname === '/v2/its') {
        const dateHdr = req.headers.date || '';
        const digHdr = req.headers.digest || '';
        const authHdr = req.headers.authorization || '';
        const expectDig = `SHA-256=${crypto.createHash('sha256').update(body, 'utf8').digest('base64')}`;
        const origin = `host: ${req.headers.host}\ndate: ${dateHdr}\nPOST /v2/its HTTP/1.1\ndigest: ${expectDig}`;
        const expectSig = crypto.createHmac('sha256', 'xf-sec').update(origin, 'utf8').digest('base64');
        const expectAuth = `api_key="xf-key", algorithm="hmac-sha256", headers="host date request-line digest", signature="${expectSig}"`;
        const ok = !!dateHdr && digHdr === expectDig && authHdr === expectAuth;
        if (!ok) return json(401, { message: 'HMAC signature cannot be verified' });
        const payload = JSON.parse(body);
        if (payload.business.from === 'auto') return json(200, { code: 10106, message: 'invalid from language' });
        const raw = Buffer.from(payload.data.text, 'base64').toString('utf8');
        return json(200, { code: 0, data: { result: { trans_result: { src: raw, dst: `XF:${raw}` } } } });
      }
      return json(404, {});
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const old = { ...tr.ENDPOINTS };
  Object.assign(tr.ENDPOINTS, { google: base, azure: base, deeplFree: base, deeplPro: `${base}/pro-should-not-be-used`, baidu: base, aliyun: base, volc: base, niutrans: base, xfyun: base });
  const was = JSON.parse(JSON.stringify(config.get().translate || {}));
  try {
    tr._resetCache();
    config.set({ translate: { engine: 'google' } });
    const g = await tr.translate('Hello', 'zh-CN');
    check('翻译', '谷歌：翻到启动器语言（zh-CN），只发这段文字', g.text === 'G:Hello' && seen[0].q.tl === 'zh-CN' && seen[0].q.q === 'Hello', seen[0] && seen[0].q);
    const g2 = await tr.translate('Hello', 'zh-CN');
    check('翻译', '同一段第二次走本地缓存，不再发', g2.cached && seen.length === 1);
    config.set({ translate: { engine: 'azure', keys: { azure: { key: '', region: '' } } } });
    let e1 = null;
    try { await tr.translate('Hi', 'zh-CN'); } catch (e) { e1 = e; }
    check('翻译', '要密钥的没填：说清楚去设置里填', !!e1 && /填密钥/.test(e1.message) && e1.reason && e1.reason.code === 'TRANSLATE', e1 && e1.message);
    config.set({ translate: { keys: { azure: { key: 'good', region: ' East Asia ', endpoint: `${base}` } } } });
    const a = await tr.translate('Hi', 'zh-CN');
    const az = seen[seen.length - 1];
    config.set({ translate: { keys: { azure: { key: 'good', endpoint: `${base}/translator/text/v3.0` } } } });
    const aCustom = await tr.translate('Hi custom', 'zh-CN');
    const epBuilt = tr.azureEndpointUrl('https://myres.cognitiveservices.azure.com', 'zh-Hans');
    const epBadErr = (() => { try { tr.azureEndpointUrl('https://evil.example.com/steal', 'zh-Hans'); return ''; } catch (e) { return e.message; } })();
    check('翻译', 'Azure：密钥与 TraceId 放在请求头，区域去空格小写规整，支持自定义终结点与域名白名单校验',
      a.text === 'A:Hi' && az.headers['ocp-apim-subscription-region'] === 'eastasia' && !!az.headers['x-clienttraceid'] && az.q.to === 'zh-Hans'
      && aCustom.text === 'A:Hi custom'
      && epBuilt === 'https://myres.cognitiveservices.azure.com/translator/text/v3.0/translate?api-version=3.0&to=zh-Hans'
      && /终结点地址不对/.test(epBadErr),
      { text: a.text, region: az.headers['ocp-apim-subscription-region'], trace: !!az.headers['x-clienttraceid'], epBuilt, epBadErr });
    config.set({ translate: { keys: { azure: { key: 'bad', region: '', endpoint: '' } } } });
    let e2 = null;
    try { await tr.translate('Other text', 'zh-CN'); } catch (e) { e2 = e; }
    check('翻译', 'Azure：密钥或区域不对说清楚', !!e2 && /密钥不对/.test(e2.message), e2 && e2.message);
    config.set({ translate: { engine: 'deepl', keys: { deepl: { key: 'good:fx' } } } });
    const d = await tr.translate('Hi', 'en');
    check('翻译', 'DeepL：免费密钥（:fx）走免费地址、DeepL-Auth-Key 头，英文界面翻成 EN-US', d.text === 'D:Hi' && seen[seen.length - 1].path === '/v2/translate' && JSON.parse(seen[seen.length - 1].body).target_lang === 'EN-US', seen[seen.length - 1].body);
    config.set({ translate: { keys: { deepl: { key: 'good' } } } });
    await tr.translate('Pro key', 'zh-CN').catch(() => null); // pitfall-ok：这里只看发到了哪个地址
    check('翻译', 'DeepL：付费密钥走付费地址', seen[seen.length - 1].path === '/pro-should-not-be-used/v2/translate', seen[seen.length - 1].path);
    config.set({ translate: { engine: 'baidu', keys: { baidu: { appid: '2025', key: 'secret' } } } });
    const b = await tr.translate('Hi there', 'zh-CN');
    check('翻译', '百度：签名（appid + 原文 + salt + 密钥 的 MD5）对得上', b.text === 'B:Hi there', b);
    config.set({ translate: { keys: { baidu: { appid: '2025', key: 'wrong' } } } });
    let e3 = null;
    try { await tr.translate('Again', 'zh-CN'); } catch (e) { e3 = e; }
    check('翻译', '百度：APP ID 或密钥不对说清楚', !!e3 && /APP ID 或密钥不对/.test(e3.message), e3 && e3.message);

    // 小牛翻译
    config.set({ translate: { engine: 'niutrans', keys: { niutrans: { key: 'niu-good' } } } });
    const niu = await tr.translate('Plugin desc', 'zh-CN');
    config.set({ translate: { keys: { niutrans: { key: 'niu-bad' } } } });
    let eNiu = null;
    try { await tr.translate('Niu bad', 'zh-CN'); } catch (e) { eNiu = e; }
    check('翻译', '小牛翻译：单 API Key 正常翻译，密钥不对说清楚', niu.text === 'N:Plugin desc' && !!eNiu && /API Key 不对/.test(eNiu.message), { niu, err: eNiu && eNiu.message });

    // 阿里云机器翻译（通用版）
    config.set({ translate: { engine: 'aliyun', keys: { aliyun: { appid: 'ak-ali', key: 'ali-sec' } } } });
    const ali = await tr.translate('Protect & !build*', 'zh-CN');
    config.set({ translate: { keys: { aliyun: { appid: 'ak-ali', key: 'bad' } } } });
    let eAli = null;
    try { await tr.translate('Ali bad', 'zh-CN'); } catch (e) { eAli = e; }
    check('翻译', '阿里云通用版：RPC RFC3986 + HMAC-SHA1 签名验签通过，Secret 错提示清楚', ali.text === 'AL:Protect & !build*' && !!eAli && /AccessKey/.test(eAli.message), { ali, err: eAli && eAli.message });

    // 火山翻译（SignV4 HMAC-SHA256）
    config.set({ translate: { engine: 'volc', keys: { volc: { appid: 'ak-volc', key: 'volc-sec' } } } });
    const vc = await tr.translate('Volc hello', 'zh-CN');
    config.set({ translate: { keys: { volc: { appid: 'ak-volc', key: 'bad' } } } });
    let eVc = null;
    try { await tr.translate('Volc bad', 'zh-CN'); } catch (e) { eVc = e; }
    check('翻译', '火山翻译：HMAC-SHA256 SignV4 签名验签通过，密钥错提示清楚', vc.text === 'VC:Volc hello' && !!eVc && /AccessKey/.test(eVc.message), { vc, err: eVc && eVc.message });

    // 讯飞翻译（net.request 保留 Date 头 + Digest + HMAC-SHA256 + from=auto 自动回落）
    config.set({ translate: { engine: 'xfyun', keys: { xfyun: { appid: 'xf-id', apiKey: 'xf-key', key: 'xf-sec' } } } });
    const xf = await tr.translate('Xfyun works', 'zh-CN');
    const xfReq = seen[seen.length - 1];
    config.set({ translate: { keys: { xfyun: { appid: 'xf-id', apiKey: 'xf-key', key: 'bad' } } } });
    let eXf = null;
    try { await tr.translate('Xfyun bad', 'zh-CN'); } catch (e) { eXf = e; }
    check('翻译', '讯飞翻译：请求保留 Date 头、Digest + HMAC-SHA256 验签及不支持 auto 时自动回落均通过',
      xf.text === 'XF:Xfyun works' && !!xfReq.headers.date && !!eXf && /APISecret 不对/.test(eXf.message),
      { xf, hasDate: !!(xfReq && xfReq.headers.date), err: eXf && eXf.message });

    const sites = tr.sites('Set homes & go', 'zh-CN');
    check('翻译', '翻译网站：五家，谷歌 / 必应 / DeepL 带上原文（编码过）', sites.length === 5 && sites.filter((s) => s.url.includes(encodeURIComponent('Set homes & go'))).length === 3 && sites.every((s) => /^https:\/\//.test(s.url)), sites.map((s) => s.url.slice(0, 60)));
    const clean = H.core('migrate').sanitizeConfig({ translate: { engine: 'deepl', keys: { deepl: { key: 'k' }, xfyun: { appid: '1', apiKey: '2', key: '3' } } }, curseforge: { apiKey: 'x' } });
    check('翻译', '迁移 / 导出设置时不带翻译密钥', clean.translate && !clean.translate.keys && clean.translate.engine === 'deepl' && !clean.curseforge.apiKey, clean);
    // 重载一次 config 验证 xfyun.apiKey 和 xfyun.key 都在磁盘上走过加解密且读回明文
    await config.flush();
    config.load();
    const reloaded = (config.get().translate && config.get().translate.keys && config.get().translate.keys.xfyun) || {};
    check('翻译', '讯飞 APIKey 与 APISecret 随设置安全加密存盘、读回完整', reloaded.apiKey === 'xf-key' && reloaded.key === 'bad', reloaded);
  } finally {
    Object.assign(tr.ENDPOINTS, old);
    config.set({ translate: { engine: was.engine || 'google', keys: was.keys || {} } });
    tr._resetCache();
    srv.close();
  }
}

/** 26.x 起游戏规则在 world/data/minecraft/game_rules.dat（名字带 minecraft:、下划线写法），火蔓延是数字（128，0 = 不蔓延） */
async function rules26(servers) {
  const nbt = H.core('nbt');
  const zlib = require('zlib');
  const gamerules = S('gamerules');
  const { id } = await servers.createDir('新规则服');
  await servers.writeMeta(id, { type: 'vanilla', mc: '26.3', launch: { jar: 'server.jar' }, memory: { max: 1024 } });
  const w = path.join(servers.dirOf(id), 'world');
  fs.mkdirSync(path.join(w, 'data', 'minecraft'), { recursive: true });
  const T = nbt.T;
  fs.writeFileSync(path.join(w, 'level.dat'), zlib.gzipSync(nbt.serialize({ name: '', value: { Data: { type: T.COMPOUND, value: { LevelName: { type: T.STRING, value: 'world' } } } } })));
  const grFile = path.join(w, 'data', 'minecraft', 'game_rules.dat');
  fs.writeFileSync(grFile, zlib.gzipSync(nbt.serialize({ name: '', value: { data: { type: T.COMPOUND, value: {
    'minecraft:keep_inventory': { type: T.BYTE, value: 0 }, 'minecraft:fire_spread_radius_around_player': { type: T.INT, value: 128 },
    'minecraft:mob_griefing': { type: T.BYTE, value: 1 }, 'minecraft:advance_time': { type: T.BYTE, value: 1 },
  } }, DataVersion: { type: T.INT, value: 5023 } } })));
  const g = await gamerules.list(id);
  const r = (x, k) => x.rules.find((y) => y.key === k);
  check('服务端', '26.x：从 game_rules.dat 读规则（新名字、火蔓延的数字当开关）', g.source === 'level' && r(g, 'keepInventory').name === 'keep_inventory' && r(g, 'keepInventory').value === 'false' && r(g, 'doFireTick').name === 'fire_spread_radius_around_player' && r(g, 'doFireTick').value === 'true' && r(g, 'doDaylightCycle').name === 'advance_time' && r(g, 'doInsomnia').name === '', g.rules.map((x) => `${x.key}=${x.name}:${x.value}`));
  await gamerules.set(id, 'doFireTick', false);
  await gamerules.set(id, 'keepInventory', true);
  const back = (await nbt.readLevel(grFile)).value.data.value;
  check('服务端', '26.x：停着时改规则写回 game_rules.dat（火蔓延写 0、死亡不掉落写 1），留了备份', back['minecraft:fire_spread_radius_around_player'].value === 0 && back['minecraft:keep_inventory'].value === 1 && fs.existsSync(`${grFile}_aurora`), { fire: back['minecraft:fire_spread_radius_around_player'], keep: back['minecraft:keep_inventory'] });
  // 白名单开着、名单是空的：一键排查提醒
  await servers.writeProps(id, { 'white-list': 'true' });
  const d = await S('troubleshoot').diagnose(id);
  check('服务端', '一键排查：白名单开着、名单是空的要提醒（26.x 原版新建默认这样）', d.findings ? d.findings.some((f) => f.type === 'whitelist') : JSON.stringify(d).includes('whitelist'), d.findings ? d.findings.map((f) => f.type) : d);
}

/** 管理员和封禁：没开服时直接改这个服务端自己的列表文件（新版 json、老版 txt）；正版验证开着时加人要开服 */
async function adminTests(servers) {
  const admin = S('admin');
  const { id } = await servers.createDir('封禁测试服');
  await servers.writeMeta(id, { type: 'paper', mc: '1.21.1', launch: { jar: 'server.jar' }, memory: { max: 1024 } });
  await servers.writeProps(id, { 'online-mode': 'false' });
  const dir = servers.dirOf(id);
  let l = await admin.act(id, 'op', 'Alex');
  l = await admin.act(id, 'ban', 'Griefer', '乱炸房子');
  l = await admin.act(id, 'banIp', '10.0.0.8');
  const ops = JSON.parse(fs.readFileSync(path.join(dir, 'ops.json'), 'utf8'));
  const bans = JSON.parse(fs.readFileSync(path.join(dir, 'banned-players.json'), 'utf8'));
  const ipb = JSON.parse(fs.readFileSync(path.join(dir, 'banned-ips.json'), 'utf8'));
  check('服务端', '没开服时设管理员、封禁玩家、封禁 IP：写进这个服务端的 ops.json / banned-*.json（离线 UUID、原因、永久）',
    ops[0].name === 'Alex' && ops[0].uuid === admin.offlineUuid('Alex') && ops[0].level === 4 && bans[0].name === 'Griefer' && bans[0].reason === '乱炸房子' && bans[0].expires === 'forever' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d [+-]\d{4}$/.test(bans[0].created) && ipb[0].ip === '10.0.0.8',
    { ops, bans, ipb });
  check('服务端', '列表读得回来', l.format === 'json' && l.ops.length === 1 && l.players.length === 1 && l.ips.length === 1, l);
  check('服务端', '离线 UUID 和 Minecraft 算的一样（Notch）', admin.offlineUuid('Notch') === 'b50ad385-829d-3141-a216-7e7d7539ba7f', admin.offlineUuid('Notch'));
  l = await admin.act(id, 'deop', 'alex');
  l = await admin.act(id, 'pardon', 'GRIEFER');
  l = await admin.act(id, 'pardonIp', '10.0.0.8');
  check('服务端', '取消管理员、解封（名字不分大小写）', !l.ops.length && !l.players.length && !l.ips.length, l);
  const bad = [];
  for (const [a, t] of [['op', 'bad name!'], ['pardonIp', 'Steve'], ['banIp', '../x'], ['ban', 'x'.repeat(17)], ['nuke', 'Steve']]) { try { await admin.act(id, a, t); bad.push(`${a}:${t} 没挡`); } catch { /* 应该挡 */ } }
  check('服务端', '名字、IP、操作不对的都挡下', !bad.length, bad);
  let ipName = '';
  try { await admin.act(id, 'banIp', 'Steve'); } catch (e) { ipName = e.message; }
  check('服务端', '没开服时按名字封 IP：说清楚要玩家在线', /玩家在线/.test(ipName), ipName);
  await servers.writeProps(id, { 'online-mode': 'true' });
  let online = '';
  try { await admin.act(id, 'ban', 'Steve'); } catch (e) { online = e.message; }
  check('服务端', '正版验证开着、没开服：加封禁要正版 UUID，说清楚开服后再做', /开服后/.test(online), online);
  // 老版本（1.7.5 以前）：txt
  const { id: old } = await servers.createDir('老封禁服');
  await servers.writeMeta(old, { type: 'vanilla', mc: '1.6.4', launch: { jar: 'server.jar' }, memory: { max: 1024 } });
  await servers.writeProps(old, { 'online-mode': 'true' });
  await admin.act(old, 'op', 'Steve');
  await admin.act(old, 'ban', 'Bad_Guy');
  await admin.act(old, 'banIp', '192.168.1.9');
  const odir = servers.dirOf(old);
  const ol = await admin.lists(old);
  check('服务端', '老版本（1.6.4）：写 ops.txt、banned-players.txt、banned-ips.txt，读得回来',
    fs.readFileSync(path.join(odir, 'ops.txt'), 'utf8').trim() === 'steve' && /^Bad_Guy\|.+\|Forever\|/m.test(fs.readFileSync(path.join(odir, 'banned-players.txt'), 'utf8')) && ol.format === 'txt' && ol.ops[0].name === 'steve' && ol.players[0].name === 'Bad_Guy' && ol.ips[0].ip === '192.168.1.9', ol);
  await admin.act(old, 'pardon', 'bad_guy');
  check('服务端', '老版本：解封', !(await admin.lists(old)).players.length);
}

/** 插件：读 jar 里的 plugin.yml（名字、版本、作者、网址、命令），读不出的照样列出来 */
async function pluginTests(servers) {
  const plugins = S('plugins');
  const { ZipWriter } = H.core('zip');
  const { id } = await servers.createDir('插件测试服');
  await servers.writeMeta(id, { type: 'paper', mc: '1.21.1', launch: { jar: 'server.jar' }, memory: { max: 1024 } });
  const pdir = path.join(servers.dirOf(id), 'plugins');
  fs.mkdirSync(pdir, { recursive: true });
  const yml = [
    'name: HomeTools', 'version: "1.4.2"', 'main: x.y.Main', 'author: Steve', 'website: https://example.org/hometools',
    'description: |', '  Set homes and', '  teleport back.', 'commands:', '  home:', '    description: Teleport home', '    usage: /<command> [name]', '    aliases: [h]',
    '  sethome:', '    description: "Save this spot: home"', '    aliases:', '    - sh', 'permissions:', '  home.use:', '    default: true', '',
  ].join('\n');
  const z = await ZipWriter.create(path.join(pdir, 'HomeTools-1.4.2.jar'));
  await z.addBuffer('plugin.yml', Buffer.from(yml, 'utf8'));
  await z.close();
  const z2 = await ZipWriter.create(path.join(pdir, 'Other.jar.disabled'));
  await z2.addBuffer('paper-plugin.yml', Buffer.from('name: OtherThing\nversion: 2\nauthors: [A, B]\n', 'utf8'));
  await z2.close();
  fs.writeFileSync(path.join(pdir, 'broken.jar'), 'not a zip');
  const r = await plugins.list(id);
  const ht = r.plugins.find((p) => p.name === 'HomeTools');
  const ot = r.plugins.find((p) => p.name === 'OtherThing');
  const br = r.plugins.find((p) => p.file === 'broken.jar');
  check('服务端', '插件：读出名字、版本、作者、网址、多行介绍', !!ht && ht.version === '1.4.2' && ht.authors === 'Steve' && ht.website === 'https://example.org/hometools' && ht.description === 'Set homes and\nteleport back.', ht);
  check('服务端', '插件：读出命令（用法里的 <command> 换成命令名、别名两种写法都认）', !!ht && ht.commands.length === 2 && ht.commands[0].usage === '/home [name]' && ht.commands[0].aliases.join() === 'h' && ht.commands[1].description === 'Save this spot: home' && ht.commands[1].aliases.join() === 'sh', ht && ht.commands);
  check('服务端', '插件：paper-plugin.yml、停用的（.disabled）、坏的 jar 也列出来', !!ot && !ot.enabled && ot.authors === 'A, B' && !!br && br.unreadable === true, { ot, br });
  const { id: v } = await servers.createDir('原版不列插件');
  await servers.writeMeta(v, { type: 'fabric', mc: '1.21.1', launch: { jar: 'server.jar' }, memory: { max: 1024 } });
  check('服务端', '插件：Mod 服不列插件', (await plugins.list(v)).supported === false);
}

/** 启动后窗口行为：从联机房间 / 服务端页启动的游戏不最小化（房间状态要看得到），平常的照设置最小化 */
function afterLaunchTests() {
  const bus = require(path.join(H.REPO, 'src', 'main', 'ipc', 'bus.js'));
  const onEv = require(path.join(H.REPO, 'src', 'main', 'ipc', 'launch.js')).onGameEvent;
  const config = H.core('config');
  const calls = [];
  const fake = { isDestroyed: () => false, minimize: () => calls.push('min'), hide: () => calls.push('hide'), isVisible: () => true, isMinimized: () => false, show() {}, restore() {}, webContents: { send() {} } };
  const old = bus.getWin();
  bus.setWin(() => fake);
  const was = config.get().afterLaunch;
  config.get().afterLaunch = 'minimize';
  try {
    onEv('game:state', { id: 'room-game', state: 'running', fromRoom: true });
    const room = calls.length;
    onEv('game:state', { id: 'plain-game', state: 'running' });
    check('联机', '从联机房间启动的游戏：启动器不最小化；平常启动照设置最小化', room === 0 && calls.join() === 'min', calls);
  } finally {
    config.get().afterLaunch = was;
    bus.setWin(() => old);
  }
}

async function serverTests() {
  const servers = S('servers');
  const { id } = await servers.createDir('单元测试服');
  await servers.writeMeta(id, { type: 'vanilla', mc: '1.21.1', launch: { jar: 'server.jar' }, createdAt: Date.now(), memory: { max: 2048 } });
  fs.writeFileSync(path.join(servers.dirOf(id), 'server.properties'), '#Minecraft server properties\n#Thu\nmotd=A Minecraft Server\nserver-port=25565\nonline-mode=true\n');
  await servers.writeProps(id, { motd: '极光服 \\ 测试', 'online-mode': 'false', 'max-players': 8 });
  const txt = fs.readFileSync(path.join(servers.dirOf(id), 'server.properties'), 'utf8');
  const { map } = await servers.readProps(id);
  check('服务端', 'server.properties：注释和顺序留着，中文写成 \\u，读回来一样', txt.startsWith('#Minecraft server properties\n#Thu\nmotd=') && /\\u6781/.test(txt) && map.motd === '极光服 \\ 测试' && map['online-mode'] === 'false' && map['max-players'] === '8', txt);
  let threw = '';
  try { await servers.createDir('单元测试服'); } catch (e) { threw = e.message; }
  check('服务端', '同名的服务端建不了', /已经有/.test(threw), threw);
  threw = '';
  try { await servers.createDir('..\\evil'); } catch (e) { threw = e.message; }
  check('服务端', '名字带路径的建不了', !!threw, threw);
  // folderOf：根目录、正常服务端、信息文件坏掉的服务端都能拿到文件夹；不存在和路径穿越拦掉
  const srvRootDir = await servers.folderOf();
  const srvIdDir = await servers.folderOf(id);
  const brokenDir = servers.dirOf('坏掉的服');
  fs.mkdirSync(brokenDir, { recursive: true });
  fs.writeFileSync(path.join(brokenDir, servers.META), '{bad json');
  const brokenFolder = await servers.folderOf('坏掉的服');
  await fs.promises.rm(brokenDir, { recursive: true, force: true });
  let missFolderErr = '';
  try { await servers.folderOf('不存在的服'); } catch (e) { missFolderErr = e.message; }
  let badNameErr = '';
  try { await servers.folderOf('../evil'); } catch (e) { badNameErr = e.message; }
  let badSegErr = '';
  try { await servers.folderOf('a/b'); } catch (e) { badSegErr = e.message; }
  check('服务端', 'folderOf 拿服务端文件夹：根目录、正常服务端、坏信息文件都能拿，不存在和路径穿越拦掉',
    srvRootDir === servers.root() && fs.existsSync(srvRootDir) && srvIdDir === servers.dirOf(id)
    && brokenFolder === brokenDir && /不存在/.test(missFolderErr) && !!badNameErr && !!badSegErr,
    { srvRootDir, srvIdDir, brokenFolder, missFolderErr, badNameErr, badSegErr });
  // 端口：被占的跳过
  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(25565, '0.0.0.0', r).on('error', r));
  const p = await servers.pickPort('别的');
  blocker.close();
  check('服务端', '挑端口：跳过已经被占的和别的服务端在用的', p !== 25565 && p >= 25565, p);
  check('服务端', '没同意 EULA：认得出', !(await servers.eulaAccepted(id)));
  await servers.acceptEula(id);
  check('服务端', '同意 EULA 后写进 eula.txt', await servers.eulaAccepted(id));

  const crash = S('crash');
  const cases = [
    ['**** FAILED TO BIND TO PORT!', 'port'], ['You need to agree to the EULA in order to run the server', 'eula'],
    ['java.lang.UnsupportedClassVersionError: net/minecraft/server/Main has been compiled by a more recent version of the Java Runtime', 'java'],
    ['java.lang.OutOfMemoryError: Java heap space', 'memory'], ["Caused by: java.lang.NoSuchMethodError: 'java.util.stream.Collector com.google.common.collect.ImmutableMap.toImmutableMap(java.util.function.Function, java.util.function.Function)'", 'mismatch'], ["Attempted to load class net/minecraft/client/gui/screens/Screen for invalid dist DEDICATED_SERVER", 'client-mod'],
    ['Missing or unsupported mandatory dependencies:', 'deps'], ['java.lang.IllegalArgumentException: Unsupported class file major version 69', 'java-new'], ['Error: Unable to access jarfile server.jar', 'jar'],
  ];
  const miss = cases.filter(([t, code]) => !crash.analyze(t).some((x) => x.code === code));
  check('服务端', `崩溃原因：${cases.length} 种常见的都认得出`, !miss.length, miss);
  check('服务端', '正常日志：不乱报原因', crash.analyze('[Server thread/INFO]: Done (3.2s)! For help, type "help"').length === 0);

  const run = S('run');
  check('服务端', '玩家进出：认得出名字（带地址的写法也认）', JSON.stringify(run.playerEvent('[12:00:00] [Server thread/INFO]: Steve joined the game')) === '{"join":"Steve"}' && JSON.stringify(run.playerEvent('[Server thread/INFO]: Alex[/127.0.0.1:5555] joined the game')) === '{"join":"Alex"}' && JSON.stringify(run.playerEvent('[Server thread/INFO]: Steve left the game')) === '{"leave":"Steve"}');
  // Paper 系的控制台带颜色代码：以前认不出，玩家列表一直是空的
  const paperJoin = '[05:01:45 INFO]: \u001b[38;5;11mAuroraTester joined the game\u001b[0m';
  check('服务端', 'Paper 带颜色代码的进出也认得出，存下来的行不带颜色代码', JSON.stringify(run.playerEvent(paperJoin)) === '{"join":"AuroraTester"}' && run.cleanLine(paperJoin) === '[05:01:45 INFO]: AuroraTester joined the game', run.playerEvent(paperJoin));
  check('服务端', '聊天里说「joined the game」不算', run.playerEvent('[Server thread/INFO]: <Steve> Bob joined the game lol') === null);
  const cmd = run.commandOf({ launch: { argsFile: 'libraries/net/minecraftforge/forge/1.20.1-47.3.0/win_args.txt' }, memory: { max: 4096 }, jvmArgs: '-XX:+UseG1GC' });
  check('服务端', 'Forge 新版的启动命令：内存、玩家的参数、@参数文件、nogui', cmd[0] === '-Xmx4096m' && cmd.includes('-XX:+UseG1GC') && cmd.includes('@libraries/net/minecraftforge/forge/1.20.1-47.3.0/win_args.txt') && cmd[cmd.length - 1] === 'nogui', cmd);
  const v = run.commandOf({ launch: { jar: 'server.jar' }, memory: { max: 99999999 } });
  const memory = S('memory');
  check('服务端', '内存上限：最多电脑总内存的 90%', v[0] === `-Xmx${memory.capMB()}m` && memory.capMB() <= memory.totalMB() * 0.9, { arg: v[0], total: memory.totalMB() });
  const am = (type, mods) => memory.autoMB(type, mods);
  check('服务端', '自动内存：原版 2 GB、插件服 3 GB、Mod 服按 Mod 数 4 / 6 / 8 GB、混合端多 2 GB（都不超过上限）',
    am('vanilla', 0) === Math.min(2048, memory.capMB()) && am('paper', 0) === Math.min(3072, memory.capMB()) && am('fabric', 10) === Math.min(4096, memory.capMB()) && am('forge', 50) === Math.min(6144, memory.capMB()) && am('neoforge', 200) === Math.min(8192, memory.capMB()) && am('mohist', 10) === Math.min(6144, memory.capMB()),
    [am('vanilla', 0), am('paper', 0), am('fabric', 10), am('forge', 50), am('neoforge', 200), am('mohist', 10)]);
  check('服务端', '自动内存：开服时按 mods 文件夹里的数量算', run.commandOf({ launch: { jar: 'server.jar' }, type: 'forge', memory: { auto: true }, dir: path.join(H.BASE, 'nope') })[0] === `-Xmx${am('forge', 0)}m`);
  const plan = memory.plan('fabric', 40);
  check('服务端', '内存滑动条：上限、自动值、电脑内存偏小（不到 8 GB）要提醒', plan.cap === memory.capMB() && plan.auto === am('fabric', 40) && plan.low === (memory.totalMB() < 8192), plan);
  await adminTests(servers);
  await pluginTests(servers);
  let noLaunch = '';
  try { run.commandOf({ memory: {} }); } catch (e) { noLaunch = e.message; }
  check('服务端', '服务端程序没装好：说清楚', /重新安装/.test(noLaunch));
  // 没同意 EULA 不开服
  const { id: id2 } = await servers.createDir('没同意的服');
  await servers.writeMeta(id2, { type: 'vanilla', mc: '1.21.1', launch: { jar: 'server.jar' }, memory: { max: 1024 } });
  let eula = '';
  try { await run.start(id2); } catch (e) { eula = e.message; }
  check('服务端', '没同意 EULA：不开服，告诉玩家去勾选', /EULA/.test(eula), eula);
  await hangAfterSave(servers, run);
  afterLaunchTests();
  const install = S('install');
  const fdir = path.join(servers.dirOf(id), 'forge-like');
  fs.mkdirSync(fdir, { recursive: true });
  fs.writeFileSync(path.join(fdir, 'run.bat'), '@echo off\r\nREM\r\njava @user_jvm_args.txt @libraries/net/neoforged/neoforge/21.1.77/win_args.txt %*\r\npause\r\n');
  const fl = await install.detectForgeLaunch(fdir);
  check('服务端', '认出 NeoForge / 新版 Forge 的参数文件（run.bat 里）', fl.argsFile === 'libraries/net/neoforged/neoforge/21.1.77/win_args.txt', fl);

  // ── 一键检查 Mod：判断规则 ──
  const mcheck = S('modcheck');
  const sm = S('servermods');
  const J = (m, mr) => mcheck.judge(m, mr).verdict;
  check('检查 Mod', 'Mod 自己写 environment = client：不放', J({ env: 'client', loader: 'fabric' }) === 'client');
  check('检查 Mod', 'Forge 写了 clientSideOnly：不放', J({ forgeSide: 'client', loader: 'forge' }) === 'client');
  check('检查 Mod', 'Modrinth 上标了服务端不支持：不放', J({ env: '*', loader: 'fabric' }, { serverSide: 'unsupported', clientSide: 'required' }) === 'client');
  check('检查 Mod', 'Modrinth 上标了服务端需要 / 可选：放', J({ env: '*' }, { serverSide: 'required' }) === 'server' && J({ env: '*' }, { serverSide: 'optional', clientSide: 'required' }) === 'server');
  check('检查 Mod', '常见的客户端 Mod（按 Mod ID，比如 sodium、iris、xaerominimap）：不放', ['sodium', 'iris', 'xaerominimap'].every((id) => J({ id, ids: [id], loader: 'fabric' }) === 'client'));
  const hint = mcheck.judge({ forgeSide: 'client-hint', loader: 'forge' }, null);
  check('检查 Mod', 'Forge 只写了 displayTest：判断不了，默认不放（多半客户端），交给玩家', hint.verdict === 'unknown' && hint.hint === 'client');
  const none = mcheck.judge({ loader: 'forge' }, null);
  check('检查 Mod', '什么线索都没有：判断不了，默认放', none.verdict === 'unknown' && none.hint === 'server');
  check('检查 Mod', 'Mod 自己写的优先于 Modrinth（写了 client 就算 Modrinth 说服务端要也不放）', J({ env: 'client' }, { serverSide: 'required' }) === 'client');
  // 真的 Mod 文件：Forge 的 clientSideOnly、displayTest，Quilt 的 environment 都读得出来
  const { ZipWriter: ZW } = H.core('zip');
  const mods2 = H.core('mods');
  const jarOf = async (name, files) => { const f = path.join(H.BASE, 'p2p-unit', `${name}.jar`); const z = await ZW.create(f); for (const [n, c] of Object.entries(files)) await z.addBuffer(n, Buffer.from(c)); await z.close(); return f; };
  const fc = await mods2.readModMeta(await jarOf('forge-client', { 'META-INF/mods.toml': 'modLoader="javafml"\nloaderVersion="[47,)"\nclientSideOnly=true\n[[mods]]\nmodId="fcm"\nversion="1.0"\n' }));
  const fh = await mods2.readModMeta(await jarOf('forge-hint', { 'META-INF/mods.toml': 'modLoader="javafml"\nloaderVersion="[47,)"\n[[mods]]\nmodId="fhm"\nversion="1.0"\ndisplayTest="IGNORE_SERVER_VERSION"\n' }));
  const qc = await mods2.readModMeta(await jarOf('quilt-client', { 'quilt.mod.json': JSON.stringify({ schema_version: 1, quilt_loader: { id: 'qcm', version: '1.0' }, minecraft: { environment: 'client' } }) }));
  check('检查 Mod', '读 Mod 文件：Forge clientSideOnly、displayTest、Quilt environment', fc && fc.forgeSide === 'client' && fh && fh.forgeSide === 'client-hint' && qc && qc.env === 'client', { fc: fc && fc.forgeSide, fh: fh && fh.forgeSide, qc: qc && qc.env });
  // 玩家的选择：服务端记着的选择优先
  const el2 = await sm.eligible('HostFab', { mini: true, b: false });
  check('检查 Mod', '玩家的选择优先（客户端 Mod 勾上就放、两边都要的取消就不放）', el2.keep.map((m) => m.file).sort().join(',') === 'a-1.0.jar,mini-1.0.jar', el2.keep.map((m) => m.file));
  const cc = require(path.join(H.REPO, 'src', 'main', 'core', 'server', 'create')).cleanChoices({ ok: true, Bad: false, '../x': true, n: 'yes' });
  check('检查 Mod', '别人传来的选择只留合法的键和布尔值', JSON.stringify(cc) === JSON.stringify({ ok: true, bad: false }), cc);

  // ── TPS 和地址 ──
  const rr = S('run');
  check('服务端', '认出 TPS：Paper（带颜色）、Forge、原版 tick query', rr.parseTps('§6TPS from last 1m, 5m, 15m: §a*20.0, §a19.8, §a19.9') === 20 && rr.parseTps('Overall: Mean tick time: 2.345 ms. Mean TPS: 19.500') === 19.5 && rr.parseTps('Average time per tick: 100.0ms (Target: 50.0ms)') === 10 && rr.parseTps('[Server] hello') === null);
  // 服务端矩阵查出来的：Purpur 多一个 5s、老 Forge 的「Overall :」冒号前有空格、老 Paper 的进服消息带 §e
  check('服务端', '认出 TPS：Purpur（TPS from last 5s, 1m…）、老 Forge（Overall : …）', rr.parseTps('[10:00:00 INFO]: §6TPS from last 5s, 1m, 5m, 15m: §a19.5, §a20.0, §a20.0, §a20.0') === 19.5 && rr.parseTps('[10:00:00] [Server thread/INFO]: Overall : Mean tick time: 10.148 ms. Mean TPS: 20.000') === 20 && rr.parseTps('[14:59:40] [Server thread/INFO]: Overall \\: Mean tick time\\: 21.609 ms. Mean TPS\\: 19.900') === 19.9,
    [rr.parseTps('TPS from last 5s, 1m, 5m, 15m: 19.5, 20.0'), rr.parseTps('Overall : Mean tick time: 10.148 ms. Mean TPS: 20.000')]);
  check('服务端', '老 Paper 带 §e 的进出也认得出', JSON.stringify(rr.playerEvent('[10:57:38 INFO]: §eSteve joined the game')) === '{"join":"Steve"}' && JSON.stringify(rr.playerEvent('[10:57:38 INFO]: §eSteve left the game')) === '{"leave":"Steve"}' && rr.cleanLine('§eSteve§r hi') === 'Steve hi');
  check('服务端', '不打「joined the game」的服务端（Arclight、老 Paper）：logged in / lost connection 也认，聊天里的不算',
    JSON.stringify(rr.playerEvent('[14:06:30] [Server thread/INFO] [minecraft/PlayerList]: AuroraTester[/127.0.0.1:9687] logged in with entity id 161 at (-1.5, 63.0, 2.5)')) === '{"join":"AuroraTester"}'
    && JSON.stringify(rr.playerEvent('[14:06:38] [Server thread/INFO]: AuroraTester lost connection: Disconnected')) === '{"leave":"AuroraTester"}'
    && rr.playerEvent('[14:06:38] [Server thread/INFO]: <Steve> Bob[/1.2.3.4:5] logged in with entity id 1') === null && rr.playerEvent('[14:06:38] [Server thread/INFO]: <Steve> Bob lost connection: x') === null);
  const inst = S('install');
  check('服务端', 'class file version → 至少要的 Java（55 → 11、61 → 17、65 → 21）', inst.javaFromClassVersion('55.0') === 11 && inst.javaFromClassVersion(61) === 17 && inst.javaFromClassVersion('65.0') === 21 && inst.javaFromClassVersion('x') === 0);
  await rules26(servers);
  await translateTests();
  check('服务端', '查 TPS 的命令按类型选（原版 1.20.3 以前没有）', rr.tpsCommand({ type: 'paper', mc: '1.21.1' }) === 'tps' && rr.tpsCommand({ type: 'forge', mc: '1.20.1' }) === 'forge tps' && rr.tpsCommand({ type: 'fabric', mc: '1.21.1' }) === 'tick query' && rr.tpsCommand({ type: 'vanilla', mc: '1.20.1' }) === '' && rr.tpsCommand({ type: 'vanilla', mc: '26.1' }) === 'tick query');
  const ad = rr.addresses(25565);
  check('服务端', '地址：第一个是本机，局域网的不含代理的虚拟网卡（198.18）和没拿到地址的（169.254）', ad[0].address === '127.0.0.1:25565' && ad.every((x) => !/^(198\.1[89]|169\.254)\./.test(x.address)), ad);

  // ── 服务端路径代码页拦截 ──
  const blocks = require(path.join(H.REPO, 'src', 'main', 'engine', 'procenc')).unencodable('😀').length > 0;
  let srvEncErr = '';
  try { inst.assertServerEncodable('Serv😀', [path.join(H.BASE, 'Serv😀'), 'C:\\Java\\java.exe']); } catch (e) { srvEncErr = `${e.reason && e.reason.code}:${e.message}`; }
  let srvOkErr = '';
  try { inst.assertServerEncodable('PlainSrv', [path.join(H.BASE, 'PlainSrv'), 'C:\\Java\\java.exe']); } catch (e) { srvOkErr = e.message; }
  check('服务端', `服务端路径代码页拦截：${blocks ? '带 emoji 抛 PATH_ENCODING，正常路径放行' : '这台电脑代码页拿不准，均放行'}`,
    !srvOkErr && (blocks ? /^PATH_ENCODING:.*Serv😀/.test(srvEncErr) : !srvEncErr), { blocks, srvEncErr, srvOkErr });

  // ── 密钥加密存储与旧明文自动迁移 ──
  const sec = require(path.join(H.REPO, 'src', 'main', 'engine', 'secret'));
  const cfg = H.core('config');
  const cfgFile = path.join(H.core('paths').dataDir(), 'config.json');
  const bakFile = `${cfgFile}.bak`;
  const plainCf = 'cf-plain-secret-key-987654321';
  const plainTl = 'tl-plain-secret-key-abcdef:fx';
  cfg.set({ curseforge: { apiKey: plainCf }, translate: { engine: 'deepl', keys: { deepl: { key: plainTl } } } });
  await cfg.flush();
  const afterSetRaw = fs.readFileSync(cfgFile, 'utf8');
  const setEncOk = !afterSetRaw.includes(plainCf) && !afterSetRaw.includes(plainTl) && /(enc:|raw:)/.test(afterSetRaw);
  // 写回旧版明文 config + .bak，模拟老版本升级启动：load + flush 后内存中可读、硬盘与 .bak 均不再留明文
  const legacyObj = JSON.parse(afterSetRaw);
  legacyObj.curseforge.apiKey = plainCf;
  legacyObj.translate.keys.deepl.key = plainTl;
  fs.writeFileSync(cfgFile, JSON.stringify(legacyObj, null, 2), 'utf8');
  fs.writeFileSync(bakFile, JSON.stringify(legacyObj, null, 2), 'utf8');
  cfg.load();
  const inMemOk = cfg.get().curseforge.apiKey === plainCf && cfg.get().translate.keys.deepl.key === plainTl;
  await cfg.flush();
  const diskMigrated = fs.readFileSync(cfgFile, 'utf8');
  const bakMigrated = fs.existsSync(bakFile) ? fs.readFileSync(bakFile, 'utf8') : '';
  const badDec = sec.decrypt('enc:AAAA');
  check('密钥加密', '密钥写入时用 safeStorage 加密、旧版明文 load 后自动迁出且不留在 config.json/.bak、坏密文安全返回空串',
    setEncOk && inMemOk && !diskMigrated.includes(plainCf) && !diskMigrated.includes(plainTl) && !bakMigrated.includes(plainCf) && !bakMigrated.includes(plainTl) && badDec === '',
    { setEncOk, inMemOk, badDec, encAvail: sec.available() });
  // 清掉测试密钥，免得影响后续用例
  cfg.set({ curseforge: { apiKey: '' }, translate: { engine: 'google', keys: {} } });
  await cfg.flush();

  // ── 服务端路径含 ! / +（Paper / Spigot / CraftBukkit 等禁这两个符号） ──
  const cleanOk = servers.sanitizeName('1.21.1 纯净版+') === '1.21.1 纯净版Plus'
    && servers.sanitizeName('My!Pack+2') === 'MyPackPlus2'
    && servers.sanitizeName('!!!') === '服务端';
  let vPlusErr = '';
  let vBangErr = '';
  let vOkErr = '';
  try { servers.validateName('1.21.1 纯净版+-服务端'); } catch (e) { vPlusErr = e.message; }
  try { servers.validateName('bad!srv'); } catch (e) { vBangErr = e.message; }
  try { servers.validateName('1.21.1 纯净版Plus-服务端'); } catch (e) { vOkErr = e.message; }
  const pcPaperPlus = servers.pathCharProblem({ type: 'paper' }, 'C:\\srv\\1.21.1 纯净版+-服务端');
  const pcVanPlus = servers.pathCharProblem({ type: 'vanilla' }, 'C:\\dir+1\\PlainSrv');
  const pcVanBang = servers.pathCharProblem({ type: 'vanilla' }, 'C:\\dir!1\\PlainSrv');
  const cChar = S('crash').analyze('Starting org.bukkit.craftbukkit.Main\nCannot run server in a directory with ! or + in the pathname. Please rename the affected folders and try again.');
  // 模拟旧版已经建出来的带 + 的 Paper 服务端目录：start() 须在启动 Java 前报 SERVER_PATH_CHAR，一键排查须报 crit/path-char
  const badSrvId = '1.21.1 纯净版+-服务端';
  const badDir = servers.dirOf(badSrvId);
  fs.mkdirSync(badDir, { recursive: true });
  await servers.writeMeta(badSrvId, { type: 'paper', mc: '1.21.1', launch: { jar: 'server.jar' }, memory: { max: 1024 } });
  fs.writeFileSync(path.join(badDir, 'server.jar'), 'fake');
  fs.writeFileSync(path.join(badDir, 'eula.txt'), 'eula=true\n');
  let startCharCode = '';
  try { await rr.start(badSrvId); } catch (e) { startCharCode = (e.reason && e.reason.code) || e.message; }
  const diagChar = await S('troubleshoot').diagnose(badSrvId);
  const diagHit = diagChar.issues.find((x) => x.type === 'path-char');
  check('服务端路径符号', '默认名把 + 转 Plus 且去掉 !；新建校验拦截 ! / +；旧版带 + 服务端开服前报 SERVER_PATH_CHAR、崩溃分析与一键排查均认得出',
    cleanOk && /[!+]/.test(vPlusErr) && /[!+]/.test(vBangErr) && !vOkErr
    && pcPaperPlus === '+' && pcVanPlus === '' && pcVanBang === '!'
    && cChar.some((x) => x.code === 'path-char')
    && startCharCode === 'SERVER_PATH_CHAR' && !!diagHit && diagHit.severity === 'crit',
    { cleanOk, vPlusErr, vBangErr, vOkErr, pcPaperPlus, pcVanPlus, pcVanBang, cChar, startCharCode, diagHit });

  // ── 服务端控制台日志级别识别（含 Paper [HH:mm:ss WARN/ERROR] 与堆栈延续） ──
  const { tagged } = H.core('loglevel');
  const tagOk = tagged('[12:34:56 INFO]: Starting') === 'INFO'
    && tagged("[12:34:56 WARN]: Can't keep up!") === 'WARN'
    && tagged('[12:34:56 ERROR]: Boom') === 'ERROR'
    && tagged('[12:34:56] [Server thread/FATAL]: Crash') === 'FATAL'
    && tagged('[SEVERE] old error') === 'ERROR'
    && tagged('[WARNING] old warn') === 'WARN';
  const lv1 = rr.lineLevel('[12:34:56 INFO]: Done (1.2s)!', 'info', 'INFO');
  const lv2 = rr.lineLevel('[12:34:56 WARN]: Slow tick', 'info', lv1);
  const lv3 = rr.lineLevel('\tat net.example.Main.run(Main.java:10)', 'info', lv2);
  const lv4 = rr.lineLevel('java.lang.RuntimeException: fail', 'info', lv1);
  const lv5 = rr.lineLevel('\tat net.example.Main.init(Main.java:20)', 'info', lv4);
  const lv6 = rr.lineLevel('Cannot run server in a directory with ! or + in the pathname.', 'info', 'INFO');
  const lv7 = rr.lineLevel('[Aurora] 首次运行库下载完成', 'info', 'INFO');
  const lv8 = rr.lineLevel('> list', 'cmd', 'INFO');
  check('服务端日志等级', '能识别 Paper/Vanilla/老版 WARN/ERROR/FATAL 与异常堆栈延续行',
    tagOk && lv1 === 'INFO' && lv2 === 'WARN' && lv3 === 'WARN' && lv4 === 'ERROR' && lv5 === 'ERROR' && lv6 === 'ERROR' && lv7 === 'aurora' && lv8 === 'cmd',
    { tagOk, lv1, lv2, lv3, lv4, lv5, lv6, lv7, lv8 });

  // ── 插件元信息解析、冲突与版本兼容检查、插件配置文件安全扫描与双模式读写 ──
  const plug = S('plugins');
  const { ZipWriter } = H.core('zip');
  const { id: pSrv } = await servers.createDir('插件体检服');
  await servers.writeMeta(pSrv, { type: 'spigot', mc: '1.20.4', launch: { jar: 'server.jar' }, memory: { max: 1024 } });
  const pDir = path.join(servers.dirOf(pSrv), 'plugins');
  fs.mkdirSync(pDir, { recursive: true });
  const writeJar = async (name, entry, text) => {
    const z = await ZipWriter.create(path.join(pDir, name));
    await z.addBuffer(entry, Buffer.from(text, 'utf8'));
    await z.close();
  };
  await writeJar('WorldEdit.jar', 'plugin.yml', 'name: WorldEdit\nversion: 7.3.0\napi-version: 1.20\n');
  await writeJar('FAWE.jar', 'plugin.yml', 'name: FastAsyncWorldEdit\nversion: 2.11.0\n');
  await writeJar('NewOnly.jar', 'plugin.yml', 'name: FuturePlugin\nversion: 1.0\napi-version: 1.21.4\n');
  await writeJar('PaperOnly.jar', 'paper-plugin.yml', 'name: PaperMod\nversion: 1.0\ndependencies:\n  server:\n    Vault:\n      required: true\n');
  await writeJar('NeedVault.jar', 'plugin.yml', 'name: NeedVault\nversion: 1.0\ndepend: [MissingCore]\n');
  await writeJar('BlueMap.jar', 'plugin.yml', 'name: BlueMap\nversion: 5.4\n');
  fs.mkdirSync(path.join(pDir, 'bluemap'), { recursive: true });
  fs.writeFileSync(path.join(pDir, 'bluemap', 'core.conf'), 'accept-download: false\n', 'utf8');
  fs.writeFileSync(path.join(pDir, 'bluemap', 'webserver.conf'), 'port: 8100\n', 'utf8');

  const plist = await plug.list(pSrv);
  const issueTypes = new Set((plist.issues || []).map((x) => x.type));
  check('插件兼容', 'Spigot 识别为插件服，检出冲突(WE/FAWE)、api-version 过高、Paper 专用插件与缺少前置 depend',
    plist.supported && issueTypes.has('plugin-conflict') && issueTypes.has('plugin-mc') && issueTypes.has('plugin-platform') && issueTypes.has('plugin-dep'),
    { supported: plist.supported, issues: (plist.issues || []).map((x) => `${x.type}:${x.title}`) });

  const diagP = await S('troubleshoot').diagnose(pSrv);
  const diagTypes = new Set(diagP.issues.map((x) => x.type));
  check('插件兼容', 'diagnose 一键排查带出插件兼容问题并能停用冲突插件',
    diagTypes.has('plugin-conflict') && diagTypes.has('plugin-mc') && diagTypes.has('plugin-platform') && diagTypes.has('plugin-dep'),
    diagP.issues.map((x) => x.type));
  await S('troubleshoot').setPlugins(pSrv, { [path.join(pDir, 'FAWE.jar')]: false });
  const afterDisable = await plug.checkInstalled(pSrv);
  check('插件兼容', 'setPlugins 停用冲突插件后 plugin-conflict 消失',
    fs.existsSync(path.join(pDir, 'FAWE.jar.disabled')) && !afterDisable.issues.some((x) => x.type === 'plugin-conflict'),
    afterDisable.issues.map((x) => x.type));

  const bmItem = plist.plugins.find((x) => x.name === 'BlueMap');
  const readBm = await plug.readConfig(pSrv, 'bluemap/core.conf');
  await plug.writeConfig(pSrv, 'bluemap/core.conf', 'accept-download: true\n');
  const plist2 = await plug.list(pSrv);
  const bmAfter = plist2.plugins.find((x) => x.name === 'BlueMap');
  const travErr = await plug.readConfig(pSrv, '../../aurora-server.json').then(() => 'ok', (e) => e.message);
  const jarErr = await plug.readConfig(pSrv, 'BlueMap.jar').then(() => 'ok', (e) => e.message);
  const sysPath = await plug.configPath(pSrv, 'bluemap/webserver.conf', 'file');
  const sysDir = await plug.configPath(pSrv, 'bluemap', 'dir');
  check('插件配置', 'BlueMap 未配置识别为 needsSetup，编辑改为 true 并留 .aurora.bak 备份后消除提醒；拒绝穿越和 .jar 读取',
    bmItem && bmItem.config && bmItem.config.needsSetup && /accept-download:\s*false/.test(readBm.content)
    && fs.existsSync(path.join(pDir, 'bluemap', 'core.conf.aurora.bak'))
    && bmAfter && bmAfter.config && !bmAfter.config.needsSetup
    && travErr !== 'ok' && jarErr !== 'ok' && sysPath.endsWith('webserver.conf') && sysDir.endsWith('bluemap'),
    { bmBefore: bmItem && bmItem.config, bmAfter: bmAfter && bmAfter.config, travErr, jarErr, sysPath, sysDir });

  // ── 账户预填服主兜底（serverafter 与 fromplan 自动带出活跃账户） ──
  const accs = H.core('auth/accounts');
  await accs.addOffline('BossOwner');
  const curAcc = accs.find();
  const fromplan = S('fromplan');
  const srvCreate = S('create');
  const loaders = H.core('loaders');
  const origCreate = srvCreate.create;
  const origLoaderList = loaders.list;
  let capturedOwner = '';
  srvCreate.create = async (opts) => { capturedOwner = opts.owner; return { id: opts.name, port: 25565 }; };
  loaders.list = async () => [{ version: '0.16.9', recommended: true }];
  try {
    await fromplan.createFromPlan({ name: '规划服主测', plan: { loader: 'fabric', mc: '1.21.1' }, resolved: { items: [] } });
  } finally {
    srvCreate.create = origCreate;
    loaders.list = origLoaderList;
  }
  const bus = H.ipc();
  const afterRes = await bus.call('servers:list');
  check('服主', 'addOffline 后活跃账户为 BossOwner，且 Mod 配置器建服务端自动带出 owner',
    !!curAcc && curAcc.name === 'BossOwner' && capturedOwner === 'BossOwner' && afterRes.ok,
    { curAcc, capturedOwner, afterOk: afterRes.ok });

  // ── 服务端插件更新检测 / 安全替换 / 停服二次删除 ──
  const util = require('../../src/main/engine/util');
  const weSha = await util.hashFile(path.join(pDir, 'WorldEdit.jar'), 'sha1');
  const faweSha = await util.hashFile(path.join(pDir, 'FAWE.jar.disabled'), 'sha1');
  const nvSha = await util.hashFile(path.join(pDir, 'NeedVault.jar'), 'sha1');
  await servers.update(pSrv, (m) => ({
    ...m,
    pluginSources: { 'NewOnly.jar': { source: 'spigot', key: '99999' } },
  }));
  const mockMr = {
    identify: async (hashes) => {
      const m = {};
      if (hashes.includes(weSha)) m[weSha] = { id: 'v1', projectId: 'pWE', number: '7.3.0', published: '2026-01-01T00:00:00Z' };
      if (hashes.includes(faweSha)) m[faweSha] = { id: 'vf1', projectId: 'pFAWE', number: '2.11.0', published: '2026-01-01T00:00:00Z' };
      if (hashes.includes(nvSha)) m[nvSha] = { id: 'vn1', projectId: 'pNV', number: '1.0', published: '2026-01-01T00:00:00Z' };
      return m;
    },
    updates: async (hashes) => ({
      [weSha]: { id: 'v2', projectId: 'pWE', number: '7.3.5', published: '2026-06-01T00:00:00Z', files: [{ primary: true, filename: 'WorldEdit-7.3.5.jar', url: 'https://example.invalid/we.jar', sha1: 'a'.repeat(40), size: 123 }] },
      [faweSha]: { id: 'vf2', projectId: 'pFAWE', number: '2.12.0', published: '2026-06-01T00:00:00Z', files: [{ primary: true, filename: 'FAWE-2.12.0.jar', url: 'https://example.invalid/fawe.jar', sha1: 'b'.repeat(40), size: 123 }] },
      [nvSha]: { id: 'vn1', projectId: 'pNV', number: '1.0', published: '2026-01-01T00:00:00Z', files: [{ primary: true, filename: 'NeedVault.jar', url: 'https://example.invalid/nv.jar' }] },
    }),
  };
  const mockHub = {
    LOADERS: { spigot: ['spigot', 'bukkit'] },
    resolveOne: async (p) => (p.id === 'bluemap' ? { source: 'hangar', version: '5.6.0', file: 'BlueMap-5.6.0.jar', url: 'https://example.invalid/bm.jar', page: 'https://hangar.papermc.io/BlueMap' } : null),
    fromSpigot: async () => ({ source: 'spigot', manual: true, version: '2.0.0', page: 'https://www.spigotmc.org/resources/99999/' }),
  };

  const verOk = plug.isNewerVersion('2.20.1', '2.21.0')
    && !plug.isNewerVersion('5.4', '5.4.0')
    && !plug.isNewerVersion('2.21.0', '2.20.1')
    && plug.isNewerVersion('1.2.3-SNAPSHOT', '1.2.3')
    && !plug.isNewerVersion('1.2.3', '1.2.3-SNAPSHOT')
    && plug.isNewerVersion('5.4.145-dev+100', '5.4.145-dev+115')
    && !plug.isNewerVersion('', '1.0');

  const chkUpd = await plug.checkUpdates(pSrv, { deps: { modrinth: mockMr, pluginhub: mockHub } });
  const updFiles = new Set((chkUpd.updates || []).map((u) => u.file));
  const manualErr = await plug.applyUpdates(pSrv, ['NewOnly.jar'], null, { deps: {} }).then(() => 'ok', (e) => e.message);
  const applied = await plug.applyUpdates(pSrv, ['WorldEdit.jar', 'FAWE.jar.disabled'], null, {
    deps: {
      downloadFile: async ({ path: dest }) => {
        const name = /FAWE/i.test(dest) ? 'FastAsyncWorldEdit' : 'WorldEdit';
        const ver = /FAWE/i.test(dest) ? '2.12.0' : '7.3.5';
        const z = await ZipWriter.create(dest);
        await z.addBuffer('plugin.yml', Buffer.from(`name: ${name}\nversion: ${ver}\n`, 'utf8'));
        await z.close();
      },
      safeTrash: (f) => fs.promises.rm(f, { force: true }),
    },
  });
  const srvMetaAfterUpd = await servers.get(pSrv);
  check('插件更新与删除', '版本号比较准确；Modrinth 哈希与目录回退检出更新；替换新版保留 .disabled 且拒绝未授权/手动链接',
    verOk
    && updFiles.has('WorldEdit.jar') && updFiles.has('FAWE.jar.disabled') && updFiles.has('BlueMap.jar') && updFiles.has('NewOnly.jar') && !updFiles.has('NeedVault.jar')
    && manualErr !== 'ok'
    && applied.updated.length === 2
    && fs.existsSync(path.join(pDir, 'WorldEdit-7.3.5.jar')) && !fs.existsSync(path.join(pDir, 'WorldEdit.jar'))
    && fs.existsSync(path.join(pDir, 'FAWE-2.12.0.jar.disabled')) && !fs.existsSync(path.join(pDir, 'FAWE.jar.disabled'))
    && srvMetaAfterUpd.pluginSources && srvMetaAfterUpd.pluginSources['WorldEdit-7.3.5.jar'],
    { verOk, updFiles: [...updFiles], manualErr, applied });

  const srvRun = S('run');
  const origIsRunning = srvRun.isRunning;
  // 测试运行中状态禁止删插件
  let runDelErr = '';
  const origDesc = Object.getOwnPropertyDescriptor(srvRun, 'isRunning');
  srvRun.isRunning = (x) => x === pSrv;
  try {
    runDelErr = await plug.removePlugin(pSrv, 'BlueMap.jar').then(() => 'ok', (e) => e.message);
  } finally {
    if (origDesc) Object.defineProperty(srvRun, 'isRunning', origDesc);
    else srvRun.isRunning = origIsRunning;
  }
  const travDelErr = await plug.removePlugin(pSrv, '../server.properties').then(() => 'ok', (e) => e.message);
  const nonJarDelErr = await plug.removePlugin(pSrv, 'bluemap/core.conf').then(() => 'ok', (e) => e.message);
  await plug.removePlugin(pSrv, 'BlueMap.jar', { deps: { safeTrash: (f) => fs.promises.rm(f, { force: true }) } });
  check('插件更新与删除', '运行中禁止删插件；拒绝穿越与非 jar；关服删除只移走 jar 且保留配置文件夹',
    runDelErr !== 'ok' && travDelErr !== 'ok' && nonJarDelErr !== 'ok'
    && !fs.existsSync(path.join(pDir, 'BlueMap.jar'))
    && fs.existsSync(path.join(pDir, 'bluemap', 'core.conf')),
    { runDelErr, travDelErr, nonJarDelErr });

  // ── 日志分块（按时间戳与异常堆栈聚合） ──
  const logblocks = require('../../src/renderer/js/logblocks');
  const sampleLog = [
    { text: '[23:05:46] [Render thread/WARN]: Failed to resolve uniform', level: 'WARN' },
    { text: 'java.lang.RuntimeException: Unknown variable: BIOME_PALE_GARDEN', level: 'ERROR' },
    { text: '\tat knot//kroppeb.stareval.ExpressionResolver.resolve(ExpressionResolver.java:225)', level: 'ERROR' },
    { text: 'Caused by: java.lang.IllegalStateException: detail', level: 'ERROR' },
    { text: '[23:05:47] [Render thread/INFO]: Done', level: 'INFO' },
    { text: '> help', level: 'cmd' },
    { text: '[Aurora] 服务端正在保存', level: 'aurora' },
  ];
  const logGroupBlocks = logblocks.groupLines(sampleLog);
  check('日志分块', '异常与堆栈聚成同一块，新时间戳 / 命令 / Aurora 单独成块',
    logGroupBlocks.length === 4 && logGroupBlocks[0].lines.length === 4 && logGroupBlocks[1].lines.length === 1 && logGroupBlocks[2].lines.length === 1 && logGroupBlocks[3].lines.length === 1,
    logGroupBlocks.map((b) => b.lines.length));

  // ── 服务端控制台编码（UTF-8 全参数 + lineDecoder 自动处理跨分片 UTF-8 与 GBK 中文） ──
  const { lineDecoder } = require('../../src/main/engine/procenc');
  const cmdFlags = srvRun.commandOf({ launch: { jar: 'paper.jar' }, memory: { max: 1024 } });
  const hasUtfFlags = ['-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8', '-Dstdin.encoding=UTF-8', '-Dsun.stdout.encoding=UTF-8', '-Dsun.stderr.encoding=UTF-8', '-Dconsole.encoding=UTF-8']
    .every((f) => cmdFlags.includes(f));
  const decOut = [];
  const dec = lineDecoder((s) => decOut.push(s));
  const utfLine = Buffer.from('玩家：测试中文消息\n', 'utf8');
  dec.write(utfLine.subarray(0, 7));
  dec.write(utfLine.subarray(7));
  dec.write(Buffer.from([0xB7, 0xFE, 0xCE, 0xF1, 0xB6, 0xCB, 0x0A])); // GBK "服务端\n"
  dec.end();
  check('服务端控制台编码', '启动命令带齐 UTF-8 编码参数；lineDecoder 正确解开分片 UTF-8 与回落 GBK 中文',
    hasUtfFlags && decOut.length === 2 && decOut[0] === '玩家：测试中文消息\n' && decOut[1] === '服务端\n',
    { hasUtfFlags, decOut });

  // ── 服务端 Mod 必需前置闭包 & mods.toml serverDeps & 加载器版本过旧崩溃诊断 ──
  const modsCore = H.core('mods');
  const modcheck = S('modcheck');
  const crashMod = S('crash');
  const { withZip: withZipFn } = require('../../src/main/engine/zip');
  const jeiJar = path.join(servers.dirOf(pSrv), 'jei-test.jar');
  const jz = await ZipWriter.create(jeiJar);
  await jz.addBuffer('META-INF/mods.toml', Buffer.from([
    'modLoader="javafml"',
    'loaderVersion="[47,)"',
    '[[mods]]',
    'modId="jei"',
    'version="15.75.0"',
    'displayName="JEI"',
    '[[dependencies.jei]]',
    'modId="mezz_config"',
    'mandatory=true',
    'versionRange="[0.6.10,1.0.0)"',
    'side="BOTH"',
    '[[dependencies.jei]]',
    'modId="mezz_config_gui"',
    'mandatory=true',
    'versionRange="[0.7.0,)"',
    'side="CLIENT"',
    '[[dependencies.jei]]',
    'modId="srv_helper"',
    'mandatory=true',
    'versionRange="[1.0,)"',
    'side="SERVER"',
  ].join('\n'), 'utf8'));
  await jz.close();
  const jeiMeta = await withZipFn(jeiJar, (z) => modsCore.metaFromZip(z));
  const fSec = jeiMeta && jeiMeta.byLoader && jeiMeta.byLoader.forge;
  const tomlDepsOk = !!(fSec && fSec.deps && fSec.deps.mezz_config && fSec.deps.mezz_config_gui && !fSec.deps.srv_helper
    && fSec.serverDeps && fSec.serverDeps.mezz_config && fSec.serverDeps.srv_helper && !fSec.serverDeps.mezz_config_gui);

  const closureEntries = [
    { m: jeiMeta, key: 'jei', verdict: 'unknown', hint: 'server', reasons: ['ok'], auto: true, include: true, chosen: false },
    {
      m: { id: 'mezz_config', ids: ['mezz_config'], name: 'MezzConfig', forgeSide: 'client-hint', byLoader: { forge: { serverDeps: { chain_lib: ['[1.0,)'] }, deps: { chain_lib: ['[1.0,)'] } } } },
      key: 'mezz_config', verdict: 'unknown', hint: 'client', reasons: ['hint'], auto: false, include: false, chosen: false,
    },
    { m: { id: 'chain_lib', ids: ['chain_lib'], name: 'ChainLib', forgeSide: 'client-hint', byLoader: {} }, key: 'chain_lib', verdict: 'unknown', hint: 'client', reasons: ['hint'], auto: false, include: false, chosen: false },
    { m: { id: 'mezz_config_gui', ids: ['mezz_config_gui'], name: 'MezzGui', forgeSide: 'client-hint', byLoader: {} }, key: 'mezz_config_gui', verdict: 'unknown', hint: 'client', reasons: ['hint'], auto: false, include: false, chosen: false },
    { m: { id: 'srv_helper', ids: ['srv_helper'], name: 'SrvHelper', env: 'client', byLoader: {} }, key: 'srv_helper', verdict: 'client', hint: '', reasons: ['client'], auto: false, include: false, chosen: false },
  ];
  modcheck.expandRequiredDeps(closureEntries);
  const byKey = Object.fromEntries(closureEntries.map((x) => [x.key, x]));
  const respectChoiceEntries = [
    { m: jeiMeta, key: 'jei', verdict: 'unknown', hint: 'server', reasons: ['ok'], auto: true, include: true, chosen: false },
    { m: { id: 'mezz_config', ids: ['mezz_config'], name: 'MezzConfig', forgeSide: 'client-hint', byLoader: {} }, key: 'mezz_config', verdict: 'unknown', hint: 'client', reasons: ['off'], auto: false, include: false, chosen: true },
  ];
  modcheck.expandRequiredDeps(respectChoiceEntries);
  const closureOk = byKey.mezz_config.include === true
    && byKey.mezz_config.reasons.some((x) => /JEI/.test(x) && /自动保留/.test(x))
    && byKey.chain_lib.include === true
    && byKey.mezz_config_gui.include === false
    && byKey.srv_helper.include === false
    && respectChoiceEntries[1].include === false;
  check('服务端 Mod 闭包', 'serverDeps 区分 BOTH/SERVER/CLIENT；必需前置传递保留且尊重用户关闭和硬客户端标记',
    tomlDepsOk && closureOk,
    { tomlDepsOk, mezz: byKey.mezz_config.include, chain: byKey.chain_lib.include, gui: byKey.mezz_config_gui.include, srvHelper: byKey.srv_helper.include });

  const cOnlyLoader = crashMod.analyze([
    'Missing or unsupported mandatory dependencies:',
    "\tMod ID: 'forge', Requested by: 'irons_spellbooks', Expected range: '[47.4.0,)', Actual version: '47.3.22'",
  ].join('\n')).map((x) => x.code);
  const cBothLoaderAndDep = crashMod.analyze([
    'Missing or unsupported mandatory dependencies:',
    "\tMod ID: 'forge', Requested by: 'irons_spellbooks', Expected range: '[47.4.0,)', Actual version: '47.3.22'",
    "\tMod ID: 'mezz_config', Requested by: 'jei', Expected range: '[0.6.10,1.0.0)', Actual version: '[MISSING]'",
  ].join('\n')).map((x) => x.code);
  check('服务端崩溃诊断', '仅加载器版本过旧时只报 loader-ver；同时缺 Mod 前置时 loader-ver 排在 deps 前',
    cOnlyLoader.join(',') === 'loader-ver' && cBothLoaderAndDep.join(',') === 'loader-ver,deps',
    { cOnlyLoader, cBothLoaderAndDep });

  // ── 服务端 Debug 反向推荐回配置降级 Mod ──
  const tsSrv = S('troubleshoot');
  const arclightLog = [
    'Missing or unsupported mandatory dependencies:',
    "\tMod ID: 'forge', Requested by: 'irons_spellbooks', Expected range: '[47.4.0,)', Actual version: '47.3.22'",
    "\tMod ID: 'forge', Requested by: 'jamlib', Expected range: '[47.4.0,)', Actual version: '47.3.22'",
  ].join('\n');
  const parsedMm = crashMod.parseLoaderMismatches(arclightLog);
  const analyzedMm = crashMod.analyze(arclightLog);
  const recRes = await tsSrv.recommendDowngrades(pSrv, {
    deps: {
      servers: {
        get: async () => ({ id: pSrv, type: 'arclight', loaderType: 'forge', mc: '1.20.1', fromProfile: 'MockProf' }),
        dirOf: () => servers.dirOf(pSrv),
      },
      run: {
        status: () => ({ state: 'crashed', crash: { reasons: analyzedMm, tail: [] } }),
        lines: () => ({ lines: [{ text: arclightLog }] }),
      },
      mods: {
        listMods: async () => ({
          mods: [
            { file: 'irons-3.16.jar', path: 'C:\\mock\\irons-3.16.jar', name: "Iron's Spells", version: '3.16.4', enabled: true, ids: ['irons_spellbooks'] },
            { file: 'jamlib-1.3.jar', path: 'C:\\mock\\jamlib-1.3.jar', name: 'JamLib', version: '1.3.6', enabled: true, ids: ['jamlib'] },
          ],
        }),
        listVersions: async (_p, f) => (/irons/.test(f)
          ? {
            source: 'modrinth',
            currentVersion: '3.16.4',
            versions: [
              { id: 'vNew', number: '3.16.4', current: true, file: { url: 'https://x/new.jar' }, raw: { id: 'vNew' } },
              { id: 'vBad', number: '3.15.0', current: false, file: { url: 'https://x/bad.jar' }, raw: { id: 'vBad' } },
              { id: 'vGood', number: '3.4.0', current: false, type: 'release', published: '2024-12-01T00:00:00Z', file: { url: 'https://x/good.jar' }, raw: { id: 'vGood' } },
            ],
          }
          : {
            source: 'modrinth',
            currentVersion: '1.3.6',
            versions: [
              { id: 'jCur', number: '1.3.6', current: true, file: { url: 'https://x/jcur.jar' }, raw: { id: 'jCur' } },
              { id: 'jNo', number: '1.2.0', current: false, file: { url: 'https://x/jno.jar' }, raw: { id: 'jNo' } },
            ],
          }),
      },
      jarcheck: {
        remoteMeta: async (file) => {
          if (file.url.endsWith('bad.jar') || file.url.endsWith('jno.jar')) {
            return { byLoader: { forge: { kind: 'maven', deps: { forge: ['[47.4.0,)'] } } } };
          }
          return { byLoader: { forge: { kind: 'maven', deps: { forge: ['[47.2.0,)'] } } } };
        },
      },
    },
  });
  const ironRec = recRes.items.find((x) => x.modId === 'irons_spellbooks');
  const jamRec = recRes.items.find((x) => x.modId === 'jamlib');
  check('服务端反向降级', 'parseLoaderMismatches 提取缺失明细；recommendDowngrades 过滤 jar 依赖区间命中兼容旧版且标出无解项',
    parsedMm.length === 2
    && recRes.ok
    && ironRec && ironRec.status === 'found' && ironRec.recommended && ironRec.recommended.number === '3.4.0'
    && jamRec && jamRec.status === 'not-found',
    { parsedMm, ironRec, jamRec });

  // ── 服务端完整备份与恢复（多世界/权限组/网页地图瓦片过滤/回滚前自动备份/单服与全局上限） ──
  const sb = S('serverbackup');
  const modrevs = H.core('modrevs');
  const { id: sbSrv } = await servers.createDir('服务端完整备份服');
  await servers.writeMeta(sbSrv, { type: 'paper', mc: '1.20.4', launch: { jar: 'paper.jar' }, memory: { max: 1024 } });
  const sbDir = servers.dirOf(sbSrv);
  const wmkdir = (rel) => fs.mkdirSync(path.join(sbDir, rel), { recursive: true });
  const wfile = (rel, content) => {
    const abs = path.join(sbDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  };
  wfile('server.properties', 'level-name=myworld\nmotd=orig\n');
  wfile('bukkit.yml', 'settings:\n  world-container: worlds_box\n');
  wfile('ops.json', '[{"uuid":"00000000-0000-0000-0000-000000000001","name":"Owner","level":4}]');
  wfile('worlds_box/myworld/level.dat', 'WORLD_ORIG_DATA_1');
  wfile('worlds_box/myworld/session.lock', 'LOCK');
  wfile('worlds_box/myworld_nether/level.dat', 'NETHER_ORIG');
  wfile('worlds_box/skyblock/level.dat', 'SKY_ORIG');
  wfile('loose_custom/level.dat', 'LOOSE_ORIG');
  wfile('plugins/Multiverse-Core/worlds.yml', 'worlds:\n  skyblock:\n    environment: NORMAL\n');
  wfile('plugins/LuckPerms/config.yml', 'storage-method: mysql\n');
  wfile('plugins/LuckPerms/luckperms-h2.mv.db', 'H2DB');
  wfile('plugins/GroupManager/worlds/world/groups.yml', 'groups:\n  Admin: {}\n');
  wfile('plugins/BlueMap/web/tile.png', 'KEEP_WEB_TILE_DATA');
  wfile('plugins/Essentials/config.yml', 'kit-delay: 600\n');
  wfile('mods/test-mod.jar', 'MOD_BIN');
  wfile('plugins/essentials.jar', 'PLUG_BIN');

  const wdInfo = await sb.discoverWorlds(sbSrv);
  const permInfo = await sb.inspectPerms(sbSrv);
  const cfgInfo = await sb.inspectConfigs(sbSrv);
  const worldNames = new Set(wdInfo.worlds.map((w) => w.name));

  // 运行中禁止创建备份
  srvRun.isRunning = (x) => x === sbSrv;
  let runBkErr = '';
  try {
    runBkErr = await sb.create(sbSrv, {}).then(() => 'ok', (e) => e.message);
  } finally {
    if (origDesc) Object.defineProperty(srvRun, 'isRunning', origDesc);
    else srvRun.isRunning = origIsRunning;
  }

  const manualBk = await sb.create(sbSrv, { note: '手动快照', includeMods: true });
  // 校验压缩包里排除了 session.lock 与 BlueMap/web，且含 worlds.yml 与 Essentials/config.yml
  const { ZipReader } = H.core('zip');
  const zr = await ZipReader.open(manualBk.file);
  const zNames = zr.entries.map((e) => e.name);
  await zr.close();

  // 破坏现网文件后再恢复，检查恢复前自动备份、文件回滚以及 BlueMap/web 缓存不被误删
  wfile('worlds_box/myworld/level.dat', 'WORLD_BROKEN');
  wfile('plugins/Multiverse-Core/worlds.yml', 'BROKEN_YML');
  wfile('ops.json', '[]');
  wfile('plugins/Essentials/config.yml', 'kit-delay: 0\n');
  const restoreRes = await sb.restore(sbSrv, manualBk.file);
  const afterWorld = fs.readFileSync(path.join(sbDir, 'worlds_box/myworld/level.dat'), 'utf8');
  const afterMv = fs.readFileSync(path.join(sbDir, 'plugins/Multiverse-Core/worlds.yml'), 'utf8');
  const afterOps = fs.readFileSync(path.join(sbDir, 'ops.json'), 'utf8');
  const afterEss = fs.readFileSync(path.join(sbDir, 'plugins/Essentials/config.yml'), 'utf8');
  const webTileIntact = fs.readFileSync(path.join(sbDir, 'plugins/BlueMap/web/tile.png'), 'utf8') === 'KEEP_WEB_TILE_DATA';

  // 再生成 3 个 sync 自动备份测试按份数修剪、单服上限与全局上限清理（且手动备份绝不被删）
  for (let i = 0; i < 3; i++) {
    await sleep(15); // pitfall-ok：确保多次测试备份的毫秒级时间戳严格递增以验证按时间先后淘汰
    await sb.create(sbSrv, { auto: 'sync', parts: ['perms'], note: `auto-${i}` });
  }
  const beforePruneAutos = (await sb.list(sbSrv)).filter((e) => e.auto);
  await sb.pruneServer(sbSrv, { keepAuto: 2 });
  const afterCountPrune = await sb.list(sbSrv);

  // 构造一条单 Mod 旧版回滚文件并用 maxBytes 测试跨池全局清理
  const fakeOldJar = path.join(sbDir, 'temp-old-mod.jar');
  fs.writeFileSync(fakeOldJar, 'OLD_MOD_BYTES_1234567890');
  await modrevs.saveRevision('SbRevProf', { filePath: fakeOldJar, modKey: 'test:mod', name: 'TestMod', version: '1.0.0' });
  await sb.pruneGlobalTotal({ maxBytes: 10 });
  const afterGlobalPrune = await sb.list(sbSrv);
  const afterGlobalRevs = await modrevs.listRevisions('SbRevProf');

  check('服务端完整备份与恢复',
    '多世界/bukkit container/Multiverse 识别、外部数据库检测、排除网页瓦片与 session.lock、恢复还原文件并保留撤销备份、按份数和全局上限淘汰自动备份且永不删手动备份',
    worldNames.has('myworld') && worldNames.has('myworld_nether') && worldNames.has('skyblock') && worldNames.has('loose_custom')
    && wdInfo.registries.includes('plugins/Multiverse-Core/worlds.yml')
    && permInfo.luckperms.present && permInfo.hasExternalDb && permInfo.luckperms.method === 'mysql' && permInfo.groupmanager.present
    && cfgInfo.mapTiles.some((t) => t.rel === 'plugins/BlueMap/web') && cfgInfo.pluginDirs.includes('plugins/Essentials')
    && /先停服/.test(runBkErr)
    && !zNames.some((n) => /session\.lock$/i.test(n)) && !zNames.some((n) => n.startsWith('data/plugins/BlueMap/web/'))
    && zNames.includes('data/plugins/Multiverse-Core/worlds.yml') && zNames.includes('data/plugins/Essentials/config.yml')
    && restoreRes.undo && afterWorld === 'WORLD_ORIG_DATA_1' && /skyblock/.test(afterMv) && /Owner/.test(afterOps) && /600/.test(afterEss) && webTileIntact
    && beforePruneAutos.length === 4
    && afterCountPrune.filter((e) => e.auto).length === 2
    && afterCountPrune.some((e) => e.file === manualBk.file)
    && afterGlobalPrune.filter((e) => e.auto).length === 0
    && afterGlobalRevs.length === 0
    && fs.existsSync(manualBk.file),
    {
      worldNames: [...worldNames],
      regOk: wdInfo.registries.includes('plugins/Multiverse-Core/worlds.yml'),
      permOk: { lp: permInfo.luckperms, ext: permInfo.hasExternalDb, gm: permInfo.groupmanager },
      cfgOk: { mapTiles: cfgInfo.mapTiles, pluginDirs: cfgInfo.pluginDirs },
      zipOk: { noLock: !zNames.some((n) => /session\.lock$/i.test(n)), noTile: !zNames.some((n) => n.startsWith('data/plugins/BlueMap/web/')), mv: zNames.includes('data/plugins/Multiverse-Core/worlds.yml'), ess: zNames.includes('data/plugins/Essentials/config.yml') },
      resOk: { undo: restoreRes.undo, afterMv, afterOps, afterEss },
      runBkErr, afterWorld, webTileIntact,
      beforeAuto: beforePruneAutos.length,
      afterCountAuto: afterCountPrune.filter((e) => e.auto).length,
      manualInCount: afterCountPrune.some((e) => e.file === manualBk.file),
      afterGlobalAuto: afterGlobalPrune.filter((e) => e.auto).length,
      afterGlobalRevs: afterGlobalRevs.length,
      manualExists: fs.existsSync(manualBk.file),
    });

  // ── Sponge 服务端与插件（SpongeVanilla / SpongeForge / SpongeNeo + Modrinth sponge 生态） ──
  const phub = S('pluginhub');
  const spTypesOk = ['spongevanilla', 'spongeforge', 'spongeneo'].every((t) => servers.TYPES[t] && servers.TYPES[t].sponge && servers.TYPES[t].extended && servers.TYPES[t].plugins)
    && !servers.TYPES.spongevanilla.mods && servers.TYPES.spongeforge.mods && servers.TYPES.spongeneo.mods;
  const spDirOk = servers.pluginDirRel('1.21.1', 'spongevanilla') === 'plugins'
    && servers.pluginDirRel('1.12.2', 'spongevanilla') === 'mods'
    && servers.pluginDirRel('1.20.1', 'spongeforge') === 'mods'
    && servers.pluginDirRel('1.21.1', 'spongeneo') === 'mods';
  const spLoaderOk = ['spongevanilla', 'spongeforge', 'spongeneo'].every((t) => Array.isArray(phub.LOADERS[t]) && phub.LOADERS[t].join() === 'sponge');

  const writeZipAt = async (fullPath, entryName, content) => {
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    const z = await ZipWriter.create(fullPath);
    await z.addBuffer(entryName, Buffer.from(content, 'utf8'));
    await z.close();
  };

  const { id: svSrv } = await servers.createDir('SpongeVanilla测');
  await servers.writeMeta(svSrv, { type: 'spongevanilla', mc: '1.21.1', launch: { jar: 'server.jar' }, memory: { max: 2048 } });
  const svPlug = path.join(servers.dirOf(svSrv), 'plugins');
  await writeZipAt(path.join(svPlug, 'TabSponge.jar'), 'META-INF/sponge_plugins.json', JSON.stringify({
    loader: { name: 'java_plain', version: '1.0' },
    plugins: [{ id: 'tab', name: 'TAB', version: '5.0.0', description: 'Sponge tablist', contributors: [{ name: 'NEZNAMY' }] }],
  }));
  await writeZipAt(path.join(svPlug, 'WrongBukkit.jar'), 'plugin.yml', 'name: WrongPaperPlugin\nversion: 1.0\n');
  const svList = await plug.list(svSrv);

  const { id: sfSrv } = await servers.createDir('SpongeForge测');
  await servers.writeMeta(sfSrv, { type: 'spongeforge', mc: '1.20.1', launch: { jar: 'server.jar' }, memory: { max: 4096 } });
  const sfMods = path.join(servers.dirOf(sfSrv), 'mods');
  await writeZipAt(path.join(sfMods, 'spongeforge-1.20.1-universal.jar'), 'META-INF/mods.toml', 'modLoader="javafml"');
  await writeZipAt(path.join(sfMods, 'CreateMod.jar'), 'META-INF/mods.toml', 'modLoader="javafml"\n[[mods]]\nmodId="create"\n');
  await writeZipAt(path.join(sfMods, 'PlainOldForgeMod.jar'), 'mcmod.info', JSON.stringify([{ modid: 'oldforge', name: 'OldForge', version: '1.0', requiredMods: ['Forge'] }]));
  await writeZipAt(path.join(sfMods, 'SpongeApi7.jar'), 'mcmod.info', JSON.stringify([{ modid: 'lp7', name: 'LuckPermsSponge', version: '5.4', requiredMods: ['spongeapi'] }]));
  await writeZipAt(path.join(sfMods, 'SpongeApi11.jar'), 'META-INF/sponge_plugins.json', JSON.stringify({
    plugins: [{ id: 'nucleus', name: 'Nucleus', version: '3.0.0', dependencies: [{ id: 'spongeapi', optional: false }] }],
  }));
  const sfList = await plug.list(sfSrv);

  check('Sponge 服务端与插件',
    '三款 Sponge 类型、1.16+ plugins 与 <1.16 / Forge / Neo 放 mods 规则、sponge_plugins.json / API7 mcmod.info 解析、跳过普通 Forge Mod 及 core jar、Bukkit 插件报不兼容',
    spTypesOk && spDirOk && spLoaderOk
    && svList.supported && svList.plugins.some((x) => x.name === 'TAB' && x.sponge)
    && svList.issues.some((i) => i.type === 'plugin-platform' && /Bukkit/.test(i.title))
    && sfList.supported && sfList.plugins.length === 2
    && sfList.plugins.some((x) => x.name === 'Nucleus') && sfList.plugins.some((x) => x.name === 'LuckPermsSponge')
    && !sfList.plugins.some((x) => /Create|OldForge|spongeforge/i.test(x.name))
    && sfList.issues.length === 0,
    {
      spTypesOk, spDirOk, spLoaderOk,
      svNames: svList.plugins.map((x) => x.name),
      svIssues: svList.issues.map((i) => ({ type: i.type, title: i.title })),
      sfNames: sfList.plugins.map((x) => x.name),
      sfIssues: sfList.issues,
    });

  // ── 反馈迭代验证：未知本地 Mod 的 projectUrl 为空、自动备份 live 实时指令与 lock 跳过、插件目录 slot 同类切换 ──
  const modsMod = H.core('mods');
  const versionsCore = H.core('versions');
  const urlVDir = versionsCore.versionDir('UrlProf');
  fs.mkdirSync(urlVDir, { recursive: true });
  fs.writeFileSync(path.join(urlVDir, 'UrlProf.json'), JSON.stringify({ id: 'UrlProf', inheritsFrom: '1.20.1', type: 'release' }));
  const urlModDir = path.join(versionsCore.gameDirFor('UrlProf', { id: 'UrlProf', inheritsFrom: '1.20.1', type: 'release' }), 'mods');
  fs.mkdirSync(urlModDir, { recursive: true });
  fs.writeFileSync(path.join(urlModDir, 'CustomLocalOnly.jar'), 'LOCAL_MOD_NO_META');
  const lvLocal = await modsMod.listVersions('UrlProf', 'CustomLocalOnly.jar');

  const abNorm = sb.normalizeAutoBackup({ onStop: true, intervalMin: 30, parts: ['worlds', 'perms', 'invalid-part'], includeMapTiles: false });
  const abBadInterval = sb.normalizeAutoBackup({ intervalMin: 999999 });
  fs.mkdirSync(path.join(sbDir, 'worlds', 'myworld'), { recursive: true });
  fs.writeFileSync(path.join(sbDir, 'worlds', 'myworld', 'write.lock'), 'ACTIVE_LOCK');
  const cmds = [];
  let liveBk;
  {
    const rm = S('run');
    const rOrigRun = rm.isRunning;
    const rOrigStat = rm.status;
    const rOrigQuery = rm.query;
    const rOrigCmd = rm.command;
    try {
      rm.isRunning = () => true;
      rm.status = () => ({ ready: true });
      rm.query = async (_id, c) => { cmds.push(...[].concat(c)); };
      rm.command = (_id, c) => { cmds.push(c); };
      liveBk = await sb.create(sbSrv, {
        auto: 'schedule',
        parts: ['worlds'],
        live: true,
        note: 'live-interval',
      });
    } finally {
      rm.isRunning = rOrigRun;
      rm.status = rOrigStat;
      rm.query = rOrigQuery;
      rm.command = rOrigCmd;
    }
  }
  const liveZr = await ZipReader.open(liveBk.file);
  const liveZipNames = liveZr.entries.map((e) => e.name);
  await liveZr.close();

  const catalog = require(path.join(H.REPO, 'src', 'main', 'core', 'server', 'plugincatalog'));
  const hasPermAlts = ['luckperms', 'groupmanager', 'permissionsex'].every((id) => catalog.PLUGINS.some((p) => p.id === id && p.slot === 'perm'));
  const hasAllSlots = ['perm', 'core', 'claim', 'build', 'map'].every((k) => catalog.SLOTS && catalog.SLOTS[k]);
  const hasMorePlugins = ['sunlight', 'residence', 'squaremap', 'dynmap', 'pl3xmap', 'spark'].every((id) => catalog.PLUGINS.some((p) => p.id === id));

  check('反馈迭代回归校验',
    '本地无记录 Mod 的 projectUrl 为空、自动备份配置规范化与边界回退、live 在线备份依次发 save-off/save-all flush/save-on 并跳过 .lock、插件目录支持多权限及核心/领地/地图 slot 切换',
    lvLocal.projectUrl === '' && lvLocal.source === null
    && abNorm.onStop === true && abNorm.intervalMin === 30 && abNorm.parts.join(',') === 'worlds,perms'
    && abBadInterval.intervalMin === 0
    && cmds[0] === 'save-off' && cmds[1] === 'save-all flush' && cmds[2] === 'save-on'
    && !liveZipNames.some((n) => /\.lock$/i.test(n))
    && hasPermAlts && hasAllSlots && hasMorePlugins,
    { projectUrl: lvLocal.projectUrl, abNorm, abBadInterval, cmds, hasPermAlts, hasAllSlots, hasMorePlugins });

  // ── 2.4.0 扩展回归：Modrinth 混合端/Sponge 映射 + 纯 Mod 端工具 Mod 推荐目录与权限库识别 ──
  const mr = H.core('modrinth');
  const mapOk = mr.loaderList('arclight').join(',') === 'spigot,bukkit,paper'
    && mr.loaderList('mohist').join(',') === 'spigot,bukkit,paper'
    && mr.loaderList('catserver').join(',') === 'spigot,bukkit'
    && ['spongevanilla', 'spongeforge', 'spongeneo'].every((t) => mr.loaderList(t).join(',') === 'sponge');

  const modplug = S('modplugins');
  const mpCatalogOk = ['luckperms', 'ftbranks', 'essentialcommands', 'ftbessentials', 'flan', 'opac', 'ftbchunks', 'ledger', 'spark', 'bluemap'].every((id) => modplug.byId.has(id))
    && ['perm', 'core', 'claim', 'map'].every((sk) => modplug.SLOTS && modplug.SLOTS[sk])
    && modplug.byId.get('flan').side === 'server' && modplug.byId.get('ftbchunks').side === 'both';

  const cmdlib = S('cmdlib');
  const modKeyOk = cmdlib.keyOf('FTB Essentials 2001') === 'ftbessentials'
    && cmdlib.keyOf('essential-commands-0.36.0') === 'essentialcommands'
    && cmdlib.keyOf('flan-1.20.1') === 'flan'
    && cmdlib.keyOf('ledger-1.3.0') === 'ledger';

  const { id: modSrv } = await servers.createDir('纯Mod工具测');
  await servers.writeMeta(modSrv, { type: 'forge', mc: '1.20.1', launch: { jar: 'server.jar' }, memory: { max: 4096 } });
  const modSrvMods = path.join(servers.dirOf(modSrv), 'mods');
  fs.mkdirSync(modSrvMods, { recursive: true });
  for (const fn of ['LuckPerms-Forge-5.4.jar', 'ftb-essentials-forge-2001.jar', 'worldedit-forge-mc1.20.1.jar']) {
    fs.writeFileSync(path.join(modSrvMods, fn), 'FAKE_MOD_JAR');
  }
  const permsCore = S('perms');
  const modPermsInfo = await permsCore.info(modSrv);
  const libKeys = modPermsInfo.libs.map((x) => x.key);

  check('Mod版插件与混合端映射',
    'Modrinth loaderList 正确展开 arclight/mohist/catserver/sponge*、modplugins 目录完整并区分仅服务端/双端、纯 Mod 端识别 LuckPerms + FTB Essentials + WorldEdit 命令库',
    mapOk && mpCatalogOk && modKeyOk && modPermsInfo.plugin === 'luckperms' && modPermsInfo.kind === 'mod'
    && libKeys.includes('luckperms') && libKeys.includes('ftbessentials') && libKeys.includes('worldedit'),
    { mapOk, mpCatalogOk, modKeyOk, modPluginDetected: modPermsInfo.plugin, modKind: modPermsInfo.kind, libKeys });

  // ── 多天定时自动备份与日志分片翻译校验 ──
  const dayIntervals = [2880, 4320, 7200, 10080, 20160, 43200];
  const dayNormOk = dayIntervals.every((iv) => sb.normalizeAutoBackup({ intervalMin: iv }).intervalMin === iv);
  const fakeNow = 1733000000000;
  const thirtyDaysMs = 43200 * 60 * 1000;
  const dueFresh = sb.computeNextDue({ intervalMin: 43200, now: fakeNow, lastBackupAt: 0 });
  const dueRecent = sb.computeNextDue({ intervalMin: 43200, now: fakeNow, lastBackupAt: fakeNow - 2 * 86400 * 1000 });
  const dueExpired = sb.computeNextDue({ intervalMin: 43200, now: fakeNow, lastBackupAt: fakeNow - 35 * 86400 * 1000 });
  const lb = require(path.join(H.REPO, 'src', 'renderer', 'js', 'logblocks'));
  const sampleLines = Array.from({ length: 120 }, (_, i) => `[12:00:00 INFO] Line ${i} ` + 'x'.repeat(80)).join('\n');
  const chunks = lb.splitChunksForTranslate(sampleLines, 3800);
  const longSingle = lb.splitChunksForTranslate('A'.repeat(8000), 3800);

  check('多天自动备份与日志分片翻译',
    'normalizeAutoBackup 支持每 2/3/5/7/14/30 天周期、computeNextDue 跨重开服计算下次到期且无 32 位溢出、logBlocks 按行切分长日志不超单次字数上限',
    dayNormOk
    && dueFresh === fakeNow + thirtyDaysMs
    && dueRecent === fakeNow + 28 * 86400 * 1000
    && dueExpired === fakeNow + 60 * 1000
    && chunks.length >= 3 && chunks.every((c) => c.length <= 3800) && chunks.join('\n') === sampleLines
    && longSingle.length === 3 && longSingle.every((c) => c.length <= 3800),
    { dayNormOk, dueFreshDeltaDays: (dueFresh - fakeNow) / 86400000, dueRecentDeltaDays: (dueRecent - fakeNow) / 86400000, dueExpiredDeltaSec: (dueExpired - fakeNow) / 1000, chunksLen: chunks.length, longSingleLens: longSingle.map((c) => c.length) });
}
