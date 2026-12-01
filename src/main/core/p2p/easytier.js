'use strict';
/**
 * EasyTier（LGPL-3.0，单独的程序，不链接）：第一次用联机时下载固定版本，按写死的 SHA-256 和大小校验。
 * 只用 --no-tun：不建虚拟网卡，不用管理员权限，不装驱动，不改系统的网络设置。
 * 进程由启动器按 PID 管：退出时关掉；启动器被强杀留下的，下次启动时按记下的 PID 清理（只清 easytier-core）。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const net = require('net');
const { spawn, execFile } = require('child_process');

const paths = require('../../engine/paths');
const mirrors = require('../../engine/mirrors');
const { downloadFile } = require('../../engine/downloader');
const { withZip } = require('../../engine/zip');
const { exists, rmrf, renameRetry, systemArch, readJson, writeJson } = require('../../engine/util');

const VERSION = '2.6.4';
// 官方 GitHub Releases 的文件；Gitee 上是 EasyTier 官方的镜像（同一个文件，校验值一样）
const ASSETS = {
  x64: { name: `easytier-windows-x86_64-v${VERSION}.zip`, size: 32657720, sha256: '27af91e270e554709b048bd32327fefd2dfce5062ae1e8701af7550c6f525f84' },
  arm64: { name: `easytier-windows-arm64-v${VERSION}.zip`, size: 30136892, sha256: '37023f8a3451c9234b17ee2089a03dc344ce90d803b5b359cb6c46682b0549b4' },
};
// 只要这几个：core（组网）、cli（查节点、加转发）、两个 dll；网页版和 WinDivert 驱动不要
const KEEP = ['easytier-core.exe', 'easytier-cli.exe', 'Packet.dll', 'wintun.dll'];

const baseDir = () => process.env.AURORA_EASYTIER_DIR || path.join(paths.runtimeDir(), 'easytier');
const binDir = () => path.join(baseDir(), `v${VERSION}`);
const coreExe = () => path.join(binDir(), 'easytier-core.exe');
const cliExe = () => path.join(binDir(), 'easytier-cli.exe');
const pidFile = () => path.join(paths.runtimeDir(), 'easytier', 'running.json'); // 跟着数据目录（程序目录可以被测试指到别处）

function asset() {
  if (process.platform !== 'win32') return null;
  return ASSETS[systemArch()] || null;
}

async function installed() {
  if (!(await exists(path.join(binDir(), '.complete')))) return false;
  for (const f of ['easytier-core.exe', 'easytier-cli.exe']) if (!(await exists(path.join(binDir(), f)))) return false;
  return true;
}

let installing = null;
/** 没装就下载、校验、解压。task 可选（下载进度） */
function ensure(task) {
  if (!installing) installing = doEnsure(task).finally(() => { installing = null; });
  return installing;
}

async function doEnsure(task) {
  if (await installed()) return binDir();
  const a = asset();
  if (!a) throw Object.assign(new Error(`联机组件不支持这台电脑（${process.platform} / ${systemArch()}）`), { reason: { code: 'P2P_UNSUPPORTED', message: '系统不支持', hint: '一键联机目前只支持 64 位的 Windows 10 / 11' } });
  const gh = `https://github.com/EasyTier/EasyTier/releases/download/v${VERSION}/${a.name}`;
  const gitee = `https://gitee.com/easytier/EasyTier/releases/download/v${VERSION}/${a.name}`;
  const urls = mirrors.preferMirror() ? [gitee, gh] : [gh, gitee];
  const archive = path.join(paths.cacheDir(), 'easytier', a.name);
  await downloadFile({ urls, path: archive, sha256: a.sha256, size: a.size }, { task, label: `下载联机组件 EasyTier ${VERSION}` });
  if (task) task.update({ detail: '解压联机组件…', progress: -1, speed: 0 });
  const tmp = `${binDir()}.partial`;
  await rmrf(tmp); // pitfall-ok：启动器自己的程序目录（上次没解压完的）
  await fsp.mkdir(tmp, { recursive: true });
  try {
    await withZip(archive, (z) => z.extractAll(tmp, {
      filter: (e) => !e.isDirectory && KEEP.includes(path.basename(e.name.replace(/\\/g, '/'))),
      map: (e) => path.basename(e.name.replace(/\\/g, '/')),
    }));
    for (const f of ['easytier-core.exe', 'easytier-cli.exe']) if (!(await exists(path.join(tmp, f)))) throw new Error(`联机组件的压缩包里没有 ${f}`);
    await fsp.writeFile(path.join(tmp, '.complete'), JSON.stringify({ version: VERSION, sha256: a.sha256, at: Date.now() })); // pitfall-ok：临时目录里的标记，整个目录好了才换过去
    await rmrf(binDir()); // pitfall-ok：启动器自己的程序目录（不完整的旧版）
    await renameRetry(tmp, binDir());
  } catch (e) {
    await rmrf(tmp).catch(() => {}); // pitfall-ok：清自己的临时目录，清不掉下次解压前还会清
    throw e;
  }
  await fsp.rm(archive, { force: true }).catch(() => {}); // pitfall-ok：下载缓存，删不掉只是多占点空间
  return binDir();
}

// ───────────────────────── 进程 ─────────────────────────

const children = new Set();

/** 找一个本机空闲的 TCP 端口 */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

async function rememberPids() {
  const list = [...children].map((c) => ({ pid: c.pid, at: c.at }));
  await fsp.mkdir(path.dirname(pidFile()), { recursive: true }).catch(() => {}); // pitfall-ok：下一行写失败会记日志
  await writeJson(pidFile(), list).catch((e) => console.warn('[p2p] 记不下联机进程的 PID（被强杀后要手动关）', e.message));
}

/** 进程还在、而且确实是 easytier-core 才关（PID 可能被别的程序重用了） */
function isEasyTier(pid) {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 5000 }, (err, out) => {
      resolve(!err && /^"easytier-core\.exe"/i.test(String(out).trim()));
    });
  });
}

/** 启动器上次被强杀时留下的 easytier-core：按记下的 PID 关掉 */
async function cleanupOrphans() {
  const list = await readJson(pidFile(), []);
  if (!Array.isArray(list) || !list.length) return 0;
  let n = 0;
  for (const it of list) {
    const pid = Number(it && it.pid);
    if (!pid || [...children].some((c) => c.pid === pid)) continue;
    if (await isEasyTier(pid)) { try { process.kill(pid); n++; } catch { /* 已经没了 */ } }
  }
  await rememberPids();
  return n;
}

/** 日志里会打出配置（含网络密钥），存下来、显示之前换成星号 */
function masker(secrets) {
  const list = secrets.filter(Boolean);
  return (s) => list.reduce((acc, x) => acc.split(x).join('***'), s);
}

/**
 * 启动一个 easytier-core。opts：
 *   networkName、secret、hostname、ipv4（房主固定地址）或 dhcp、peers（节点地址数组）、
 *   tcpWhitelist / udpWhitelist（端口数组，['0'] = 一个都不放）、upnp（默认开）、machineId、instance
 * 返回 { pid, rpc, cli(args), stop(), exited（Promise）, logs() }
 */
async function start(opts) {
  await ensure(opts.task);
  const rpcPort = await freePort();
  const rpc = `127.0.0.1:${rpcPort}`;
  const args = ['--no-tun', '--network-name', opts.networkName, '--hostname', opts.hostname,
    '--rpc-portal', rpc, '--rpc-portal-whitelist', '127.0.0.1/32',
    '--machine-id', opts.machineId, '-m', opts.instance || `aurora-${process.pid}-${rpcPort}`,
    '--console-log-level', 'info'];
  if (opts.ipv4) args.push('-i', opts.ipv4); else args.push('-d');
  // 和陶瓦联机（HMCL 用的）一样的参数，两边才谈得拢：压缩、多线程、低延迟优先、KCP、只走直连。
  // 公共节点只负责让两边找到对方，不转发游戏数据（实测也是这样），所以要 p2p-only + 自己的监听端口（随机端口）打洞；
  // 第一次运行 Windows 可能会问要不要允许它访问网络
  args.push('--compression=zstd', '--multi-thread', '--latency-first', '--enable-kcp-proxy', '--p2p-only');
  args.push('-l', 'udp://0.0.0.0:0', '-l', 'tcp://0.0.0.0:0');
  if (opts.upnp === false) args.push('--disable-upnp');
  for (const p of opts.peers || []) args.push('-p', p);
  for (const p of opts.tcpWhitelist || []) args.push('--tcp-whitelist', String(p));
  for (const p of opts.udpWhitelist || []) args.push('--udp-whitelist', String(p));

  // 别把玩家环境里的 ET_* 带进去（会改掉我们的配置）；密钥用环境变量传，不出现在命令行里
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^ET_/i.test(k)) env[k] = v;
  env.ET_NETWORK_SECRET = opts.secret;

  const mask = masker([opts.secret]);
  const lines = [];
  const push = (d) => {
    for (const l of mask(String(d)).split(/\r?\n/)) if (l.trim()) { lines.push(l.slice(0, 2000)); if (lines.length > 600) lines.shift(); }
  };
  const child = spawn(coreExe(), args, { env, cwd: binDir(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.at = Date.now();
  children.add(child);
  child.stdout.on('data', push);
  child.stderr.on('data', push);
  const exited = new Promise((resolve) => {
    child.on('error', (e) => { push(`启动失败：${e.message}`); children.delete(child); rememberPids(); resolve({ code: -1, error: e }); });
    child.on('exit', (code, signal) => { children.delete(child); rememberPids(); resolve({ code, signal }); });
  });
  await rememberPids();

  const handle = {
    pid: child.pid,
    rpc,
    exited,
    get running() { return children.has(child); },
    logs: () => lines.slice(),
    cli: (a, t) => cli(rpc, a, t),
    async stop() {
      if (!children.has(child)) return;
      try { child.kill(); } catch { /* 已经退出 */ }
      const r = await Promise.race([exited, new Promise((res) => setTimeout(() => res(null), 3000))]);
      if (!r && child.pid) await new Promise((res) => execFile('taskkill', ['/PID', String(child.pid), '/F'], { windowsHide: true }, () => res()));
    },
  };
  // 等 rpc 能用（最多 15 秒）；进程先退出了就报错
  const t0 = Date.now();
  for (;;) {
    if (!children.has(child)) throw Object.assign(new Error('联机组件启动后马上退出了'), { logs: lines.slice(-20) });
    try { await cli(rpc, ['node', 'info'], 3000); break; } catch { /* 还没好 */ }
    if (Date.now() - t0 > 15000) { await handle.stop(); throw Object.assign(new Error('联机组件启动超时'), { logs: lines.slice(-20) }); }
    await new Promise((r) => setTimeout(r, 300));
  }
  return handle;
}

/** 调 easytier-cli（JSON 输出） */
function cli(rpc, args, timeout = 5000) {
  return new Promise((resolve, reject) => {
    execFile(cliExe(), ['-p', rpc, '-o', 'json', ...args], { windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024 }, (err, out, errOut) => {
      if (err) { reject(new Error(String(errOut || err.message).trim().split('\n')[0] || 'easytier-cli 出错')); return; }
      const s = String(out).trim();
      if (!s) { resolve(null); return; }
      try { resolve(JSON.parse(s)); } catch { resolve(s); }
    });
  });
}

/** 节点列表：[{ hostname, ipv4, cost（Local / p2p / relay(n)）, latency, nat, proto, version }] */
async function peers(h) {
  const arr = await h.cli(['peer', 'list']);
  if (!Array.isArray(arr)) return [];
  return arr.map((p) => ({
    hostname: String(p.hostname || ''),
    ipv4: String(p.ipv4 || '').split('/')[0],
    cost: String(p.cost || ''),
    latency: Number.parseFloat(p.lat_ms) || 0,
    loss: String(p.loss_rate || ''),
    nat: String(p.nat_type || ''),
    proto: String(p.tunnel_proto || ''),
    version: String(p.version || ''),
    id: String(p.id || ''),
  }));
}

// 转发只绑 127.0.0.1：只给这台电脑上的游戏用，局域网里的别人连不进来（陶瓦绑的是 0.0.0.0）
const addForward = (h, bind, dst, proto = 'tcp') => h.cli(['port-forward', 'add', proto, bind, dst]);
const removeForward = (h, bind, proto = 'tcp') => h.cli(['port-forward', 'remove', proto, bind]);
const setTcpWhitelist = (h, ports) => h.cli(['whitelist', 'set-tcp', ports.map(String).join(',')]);
const setUdpWhitelist = (h, ports) => h.cli(['whitelist', 'set-udp', ports.map(String).join(',')]);

async function stopAll() {
  await Promise.all([...children].map((c) => new Promise((res) => {
    try { c.kill(); } catch { /* 已经退出 */ }
    setTimeout(res, 200);
  })));
  children.clear();
  await rememberPids();
}
require('../../engine/shutdown').onQuit(stopAll);

module.exports = { VERSION, ASSETS, ensure, installed, start, cli, peers, addForward, removeForward, setTcpWhitelist, setUdpWhitelist, stopAll, cleanupOrphans, freePort, binDir, asset, masker };
