'use strict';
/**
 * 运行服务端：开 Java 进程、收控制台输出（界面实时显示，同时写进日志中心）、发命令、停服、玩家列表、崩溃排查。
 * 停服先发 stop 命令（服务端会存世界再退出），等 60 秒还不退出才强行结束。
 * 启动前检查：EULA 同意了没有、端口有没有被占（被占就自动换一个并说清楚）、同时开着的服务端多了提醒内存。
 */
const fs = require('fs');
const { spawn, execFile } = require('child_process');

const { freeMemMB, splitArgs } = require('../../engine/util');
const { lineDecoder } = require('../../engine/procenc');
const { nm } = require('../../../shared/i18n');
const gamelogs = require('../gamelogs');
const { tagged } = require('../loglevel');
const servers = require('./servers');
const install = require('./install');
const crash = require('./crash');
const memory = require('./memory');

const MAX_LINES = 5000;
const running = new Map(); // id → { child, lines, players, startedAt, state, log, ... }
// 世界存完以后等进程自己退的时间（测试里改短）
const LOGIN_IP_RE = /([A-Za-z0-9_]{1,16}) ?\[\/\[?([0-9a-fA-F.:]+?)\]?:\d+\] logged in/;
const timing = { savedGrace: 15000, tpsFirst: 5000, tpsEvery: 30000 };
// 终端颜色、光标控制（ESC [ … 字母），还有 jline 的 ESC ] … BEL
// 老 Paper / Spigot 的颜色代码（§e 之类）
const SECTION_RE = /§[0-9a-fk-orx]/gi;
const ANSI_RE =/\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07]*\x07/g;

let emit = () => {};
function setEmitter(fn) { emit = fn; }
// 开服开好（Done）以后要做的事（权限组：排着的命令、第一次开服、服主设管理员），由别的模块登记
const readyHooks = [];
function onReady(fn) { readyHooks.push(fn); }
const joinHooks = [];
function onJoin(fn) { joinHooks.push(fn); }
const exitHooks = [];
function onExit(fn) { exitHooks.push(fn); }

const pub = (r) => r && {
  id: r.id, state: r.state, pid: r.child ? r.child.pid : 0, startedAt: r.startedAt, port: r.port, players: [...r.players], ips: Object.fromEntries(r.ips || []), memory: r.memory,
  exitCode: r.exitCode, crash: r.crash, ready: !!r.ready, notes: r.notes || [], lag: r.lag || 0, lagAt: r.lagAt || 0, tps: r.tps || null, forcedAfterSave: !!r.forcedAfterSave, tpsError: r.tpsError || '',
};

function status(id) {
  const r = running.get(id);
  return r ? pub(r) : { id, state: 'stopped', players: [] };
}
const all = () => [...running.values()].filter((r) => r.state !== 'stopped' && r.state !== 'crashed').map(pub);

function lines(id, { after = 0 } = {}) {
  const r = running.get(id);
  if (!r) return { lines: [], seq: 0 };
  return { lines: r.lines.filter((l) => l.seq > after), seq: r.seq };
}

/** 这一行是玩家进出吗（原版和常见服务端的写法） */
function playerEvent(raw) {
  const text = String(raw).replace(ANSI_RE, '').replace(SECTION_RE, '');
  let m = /:\s*([A-Za-z0-9_]{1,16})(?:\[[^\]]*\])? joined the game/.exec(text);
  if (m) return { join: m[1] };
  m = /:\s*([A-Za-z0-9_]{1,16}) left the game/.exec(text);
  if (m) return { leave: m[1] };
  // 有的服务端（Arclight、老 Paper 和 Mohist）不打「joined the game」：所有版本都有的这两行也算
  m = /:\s*([A-Za-z0-9_]{1,16}) ?\[\/[^\]]+\] logged in with entity id/.exec(text);
  if (m) return { join: m[1] };
  m = /:\s*([A-Za-z0-9_]{1,16}) lost connection:/.exec(text);
  if (m) return { leave: m[1] };
  return null;
}

function memArgs(meta) {
  const max = memory.effective(meta); // 玩家定的（最多总内存的 90%），或者「自动」按类型和 Mod 数算
  return [`-Xmx${max}m`, `-Xms${Math.min(1024, max)}m`];
}

/** 启动命令：java [内存] [玩家加的参数] (-jar 文件 | @参数文件) nogui */
function commandOf(meta) {
  const l = meta.launch || {};
  const extra = splitArgs(meta.jvmArgs || '');
  // 控制台与输入统一按 UTF-8（Java 19+ stdout/stderr 默认随系统代码页，旧插件也可能打 GBK）
  const base = [
    ...memArgs(meta),
    ...extra,
    '-Dfile.encoding=UTF-8',
    '-Dstdout.encoding=UTF-8',
    '-Dstderr.encoding=UTF-8',
    '-Dstdin.encoding=UTF-8',
    '-Dsun.stdout.encoding=UTF-8',
    '-Dsun.stderr.encoding=UTF-8',
    '-Dconsole.encoding=UTF-8',
    '-Dlog4j2.formatMsgNoLookups=true',
  ];
  if (l.argsFile) return [...base, `@${l.argsFile}`, 'nogui'];
  if (l.jar) return [...base, '-jar', l.jar, 'nogui'];
  throw new Error('不知道怎么启动这个服务端（服务端程序没装好），重新安装一次服务端程序');
}

/** 认出服务端控制台一行的日志级别，用于客户端控制台和日志区分重要级别 */
function lineLevel(text, streamLevel = 'INFO', prevLevel = 'INFO') {
  const t = String(text || '');
  if (streamLevel === 'cmd' || streamLevel === 'aurora') return streamLevel;
  if (/^\[Aurora\]/.test(t)) {
    if (streamLevel === 'error' || streamLevel === 'ERROR') return 'ERROR';
    return /警告|无法|失败/.test(t) ? 'WARN' : 'aurora';
  }
  const tag = tagged(t);
  if (tag) return tag;
  if (/^\s+at |^Caused by:|^\s+\.\.\. \d+ more/.test(t)) return ['WARN', 'ERROR', 'FATAL'].includes(prevLevel) ? prevLevel : 'ERROR';
  if (/\w*(?:Exception|Error):|^Cannot run server\b/.test(t)) return 'ERROR';
  if (streamLevel === 'error' || streamLevel === 'ERROR') return 'ERROR';
  return 'INFO';
}

async function start(id, task, opts = {}) {
  const cur = running.get(id);
  if (!(opts && opts._afterSetup) && cur && (cur.state === 'starting' || cur.state === 'running' || cur.state === 'stopping')) throw new Error('这个服务端已经开着了');
  const meta = await servers.get(id);
  if (!(await servers.eulaAccepted(id))) {
    throw Object.assign(new Error('还没有同意 Minecraft 最终用户许可协议（EULA）：在服务端页面勾选同意后再启动'), { reason: { code: 'SERVER_EULA', message: '没有同意 EULA', hint: '勾选「我同意 Minecraft EULA」' } });
  }
  const notes = [];
  // 端口：被占了就换一个空的，并告诉玩家（朋友要连新端口）
  const { map } = await servers.readProps(id);
  let port = Number(map['server-port']) || 25565;
  if (!(await servers.portFree(port))) {
    const np = await servers.pickPort(id);
    await servers.writeProps(id, { 'server-port': np });
    notes.push(`端口 ${port} 被别的程序占着，这次改成了 ${np}`);
    port = np;
  }
  // 内存：几个服务端一起开、加上这个超过电脑剩余内存就提醒（不挡）
  const want = memory.effective(meta);
  const others = all().length;
  if (others && want > freeMemMB() - 1024) notes.push(`已经有 ${others} 个服务端开着，电脑剩余内存可能不够（还剩约 ${Math.round(freeMemMB() / 1024)} GB）`);

  if (task) task.update({ detail: '选择 Java…', progress: -1 });
  const java = meta.java && meta.java !== 'auto' && fs.existsSync(meta.java) ? { path: meta.java } : await install.javaFor(meta.mc, task, meta.javaMin || 0);
  const exe = java.path.replace(/javaw\.exe$/i, 'java.exe'); // 控制台要输出，用 java.exe
  const args = commandOf(meta);
  const dir = servers.dirOf(id);
  install.assertServerEncodable(id, [dir, exe, ...args]);
  const badChar = servers.pathCharProblem(meta, dir);
  if (badChar) {
    const inId = /[!+]/.test(id);
    const msg = inId
      ? `服务端名「${nm(id)}」里带有不支持的符号（${badChar}），Paper / Spigot 等服务端无法在这样的文件夹里启动。打开服务端文件夹去掉名称里的 ${badChar}，或换个名字重新建一个。`
      : `服务端文件夹路径里带有不支持的符号（${badChar}）：${dir}。Paper / Spigot 等服务端无法启动，把数据目录换到不含这两个符号的位置。`;
    throw Object.assign(new Error(msg), { reason: { code: 'SERVER_PATH_CHAR', message: '服务端路径里有不支持的符号（! 或 +）', hint: inId ? '改名去掉 ! 和 + 后再开服' : '把数据目录移到不含 ! 和 + 的文件夹' } });
  }

  const child = spawn(exe, args, { cwd: dir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const r = { id, child, lines: [], seq: 0, players: new Set(), ips: new Map(), startedAt: Date.now(), state: 'starting', port, memory: want, notes, ready: false, exitCode: null, crash: null, stopTimer: null, lastLevel: 'INFO', autoRestarted: !!(opts && opts._afterSetup) };
  running.set(id, r);
  const game = { id: `server-${id}-${r.startedAt}`, versionId: `[服务端] ${id}`, startedAt: r.startedAt, account: '', test: false, kind: 'server', server: id };
  r.game = game;
  gamelogs.begin(game);
  if (r.autoRestarted) {
    r.seq++;
    r.lines.push({ seq: r.seq, text: '[Aurora] 首次运行库下载完成，正在自动重新启动服务端…', level: 'aurora' });
  }

  const push = (text, level) => {
    for (const raw of String(text).split(/\r?\n/)) {
      // 分块时 \r\n 可能被切在两块之间；Paper 系的控制台带颜色代码（ESC[38;5;11m），去掉再存、再认玩家进出
      const t = raw.replace(/\r$/, '').replace(ANSI_RE, '').replace(SECTION_RE, '');
      if (!t) continue;
      gamelogs.write(game, t);
      // 启动器自己定时查 TPS 的回显不进控制台（日志里照样有）
      if (r.hideUntil && Date.now() < r.hideUntil && (r.hideRe || TPS_REPLY_RE).test(t)) { for (const w of r.waiters || []) w(t); continue; }
      const lv = lineLevel(t, level, r.lastLevel);
      r.lastLevel = lv;
      r.seq++;
      r.lines.push({ seq: r.seq, text: t.slice(0, 4000), level: lv });
      if (r.lines.length > MAX_LINES) r.lines.shift();
      if (!r.ready && /Done \([\d.,]+s\)!|For help, type "help"/.test(t)) {
        r.ready = true; r.state = 'running'; emit('server:state', pub(r)); startAutoTps(r);
        for (const fn of readyHooks) Promise.resolve().then(() => fn(id)).catch((e) => console.warn('[server] 开服后的处理失败', e.message));
      }
      // 停服时世界存完了却不退（Paper 偶尔停在 Closing Server）：再等 15 秒，还不退就结束进程，世界已经存好了
      if (r.state === 'stopping' && !r.saved && /Closing Server|All dimensions are saved/.test(t)) {
        r.saved = true;
        r.savedTimer = setTimeout(() => { if (alive(r)) { r.forcedAfterSave = true; kill(r); } }, timing.savedGrace);
      }
      if (/Can't keep up! Is the server overloaded\?/.test(t)) { r.lag = (r.lag || 0) + 1; r.lagAt = Date.now(); emit('server:state', pub(r)); }
      for (const w of r.waiters || []) w(t);
      const ipm = LOGIN_IP_RE.exec(t); // 「名字[/1.2.3.4:5555] logged in」：记下来，玩家菜单里「封禁 IP」用
      if (ipm) r.ips.set(ipm[1], ipm[2]);
      const ev = playerEvent(t);
      if (ev && ev.join) {
        const isNew = !r.players.has(ev.join);
        r.players.add(ev.join);
        emit('server:state', pub(r));
        if (isNew) {
          for (const fn of joinHooks) Promise.resolve().then(() => fn(id, ev.join)).catch((e) => console.warn('[server] 玩家进服处理失败', e.message));
        }
      }
      if (ev && ev.leave) { r.players.delete(ev.leave); emit('server:state', pub(r)); }
    }
    emit('server:log', { id, seq: r.seq });
  };
  const outDec = lineDecoder((s) => push(s, 'info'));
  const errDec = lineDecoder((s) => push(s, 'error'));
  child.stdout.on('data', (b) => outDec.write(b));
  child.stderr.on('data', (b) => errDec.write(b));
  child.on('error', (e) => { push(`[Aurora] 服务端启动失败：${e.message}`, 'error'); });
  child.on('exit', async (code) => {
    outDec.end();
    errDec.end();
    if (r.stopTimer) clearTimeout(r.stopTimer);
    if (r.savedTimer) clearTimeout(r.savedTimer);
    if (r.tpsTimer) clearInterval(r.tpsTimer);
    r.exited = true;
    r.exitCode = code;
    const wanted = r.state === 'stopping';
    r.players.clear();
    const text = r.lines.slice(-800).map((l) => l.text).join('\n');
    // Crucible / CatServer 第一次开服会先下载自己的运行库再退出并提示重启一次：自动帮玩家重开（最多一次）
    if (!wanted && !r.ready && !r.autoRestarted && /Crucible installed! A restart is required|only need re-run the server/i.test(text)) {
      game.exitCode = code; game.endedAt = Date.now();
      await gamelogs.finish(game).catch((e) => console.warn('[server] 日志没写完', e.message));
      r.state = 'starting';
      emit('server:state', pub(r));
      start(id, null, { _afterSetup: true }).catch((e) => {
        r.state = 'crashed';
        r.crash = { reasons: [{ code: 'first-setup', reason: '服务端运行库下好了，但自动重开失败', fix: e.message }], reportPath: null, tail: r.lines.slice(-20).map((l) => l.text), javaFixed: 0 };
        emit('server:state', pub(r));
        emit('server:exit', pub(r));
      });
      return;
    }
    // 不是玩家让它停的、退出代码不是 0，或者还没开好就自己退出了（Fabric 加载 Mod 出错时退出代码是 0）：算崩溃，排查原因
    if (!wanted && (code !== 0 || !r.ready)) {
      const rep = await crash.latestReport(dir, r.startedAt).catch(() => null); // pitfall-ok：没有崩溃报告就只看日志
      let reasons = crash.analyze(`${text}\n${rep ? rep.text : ''}`);
      // Java 太旧（服务端程序比游戏版本要的 Java 新，比如 Mohist 1.16.5 的新构建要 Java 11+）：Java 是「自动」时记下要的大版本，下次开服就用够新的
      let javaFixed = 0;
      const cv = /class file version (\d+(?:\.\d+)?)/.exec(text);
      if (cv && (!meta.java || meta.java === 'auto')) {
        const need = install.javaFromClassVersion(cv[1]);
        if (need > (meta.javaMin || 0)) {
          javaFixed = need;
          await servers.update(id, (m) => ({ ...m, javaMin: need })).catch((e) => console.warn('[server] 没记下要的 Java', e.message));
          reasons = reasons.map((x) => (x.code === 'java' ? { ...x, reason: `Java 版本不对：这个服务端程序至少要 Java ${need}`, fix: `启动器已经记下了，再点一次「开服」就会换用够新的 Java（没有会自动下载）` } : x));
        }
      }
      r.crash = { reasons, reportPath: rep ? rep.path : null, tail: r.lines.slice(-30).map((l) => l.text), javaFixed };
      r.state = 'crashed';
    } else r.state = 'stopped';
    // 日志中心的崩溃原因是一句句的话（和游戏的一样）
    game.exitCode = code; game.endedAt = Date.now(); game.killed = wanted && code !== 0 && !r.forcedAfterSave;
    game.crash = r.crash ? { reasons: r.crash.reasons.map((x) => `${x.reason}。${x.fix}`), reportPath: r.crash.reportPath } : null;
    await gamelogs.finish(game).catch((e) => console.warn('[server] 日志没写完', e.message));
    emit('server:state', pub(r));
    emit('server:exit', pub(r));
    const exitInfo = { normalStop: wanted && !r.crash, exitCode: code };
    for (const fn of exitHooks) Promise.resolve(fn(id, exitInfo)).catch((e) => console.warn('[server] 退出回调失败', e && e.message));
  });
  emit('server:state', pub(r));
  return pub(r);
}

/** 发一条控制台命令（不带开头的 /） */
function command(id, cmd) {
  const r = running.get(id);
  if (!alive(r) || r.state === 'stopped') throw new Error('服务端没开着');
  const c = String(cmd || '').replace(/[\r\n]+/g, ' ').trim().replace(/^\//, '');
  if (!c) return false;
  if (c.length > 1000) throw new Error('命令太长了');
  r.seq++;
  r.lines.push({ seq: r.seq, text: `> ${c}`, level: 'cmd' });
  emit('server:log', { id, seq: r.seq });
  // 在控制台里打 stop 和点「停服」一样：存完世界不退的会被结束
  if (/^stop$/i.test(c)) { stop(id); return true; }
  r.child.stdin.write(`${c}\n`, 'utf8');
  return true;
}

/** 查 TPS 用哪个命令：Paper 系有 tps，Forge / NeoForge 有自己的，原版 1.20.3 起有 tick query */
function tpsCommand(meta) {
  if (['paper', 'purpur', 'mohist', 'arclight'].includes(meta.type)) return 'tps';
  if (meta.type === 'forge') return 'forge tps';
  if (meta.type === 'neoforge') return 'neoforge tps';
  const m = /^1\.(\d+)(?:\.(\d+))?/.exec(meta.mc || '');
  if (!m || Number(m[1]) > 20 || (Number(m[1]) === 20 && Number(m[2] || 0) >= 3) || /^\d{2}\./.test(meta.mc)) return 'tick query';
  return '';
}

/** 从命令的回显里认出 TPS（去掉颜色代码） */
function parseTps(line) {
  const t = String(line).replace(/§./g, '');
  // Paper「TPS from last 1m, 5m, 15m: 20.0」，Purpur「TPS from last 5s, 1m, 5m, 15m: 20.0」：取第一个数（最近的）
  let m = /TPS from last [^:]*:\s*\*?([\d.]+)/.exec(t);
  if (m) return Math.min(20, Number(m[1]));
  // 老 Forge 写成「Overall : Mean tick time: … Mean TPS: 20.000」（冒号前有空格）
  // Forge 1.8.9 还把冒号写成「\:」（Overall \: Mean tick time\: … Mean TPS\: 20.000）
  m = /Overall\s*\\?:.*?Mean TPS\\?:\s*([\d.]+)/i.exec(t) || /Overall\s*\\?:\s*([\d.]+)\s*TPS/i.exec(t);
  if (m) return Math.min(20, Number(m[1]));
  m = /Average time per tick:\s*([\d.]+)\s*ms/i.exec(t);
  if (m) return Math.min(20, Math.round(1000 / Math.max(Number(m[1]), 0.001) * 10) / 10);
  return null;
}

/** 发命令查一次 TPS，等回显最多 6 秒；返回 { tps, ms } 或说明 */
async function tps(id, { silent = false } = {}) {
  const r = running.get(id);
  if (!r || !r.ready) throw new Error('服务端开好以后才能查 TPS');
  const meta = await servers.get(id);
  const cmd = tpsCommand(meta);
  if (!cmd) throw new Error(`${meta.mc} 的原版服务端没有查 TPS 的命令（1.20.3 起才有）`);
  const got = await new Promise((resolve) => {
    const t = setTimeout(() => { r.waiters = (r.waiters || []).filter((w) => w !== on); resolve(null); }, 6000);
    // 新版 Purpur 把「TPS from last 5s, 10s, 1m, 5m, 15m:」和数字分两行打：标题行后面没有数字时，取下一行的第一个数
    let pend = false;
    // 老 Forge（1.8.9 这类）只打每个维度的「Dim 0 : … Mean TPS: 20.000」、没有「Overall」：等一下还没有 Overall 就用主世界的
    let dimTimer = null;
    const on = (line) => {
      const dm = /Dim\s+0\b[^:]*:.*?Mean TPS\\?:\s*([\d.]+)/.exec(String(line));
      if (dm && !dimTimer) dimTimer = setTimeout(() => { clearTimeout(t); r.waiters = (r.waiters || []).filter((w) => w !== on); resolve(Math.min(20, Number(dm[1]))); }, 800);
      let v = parseTps(line);
      if (v != null && dimTimer) clearTimeout(dimTimer);
      if (v == null && pend) { const n = /([\d.]+)/.exec(String(line).replace(/§./g, '').replace(/^\[[^\]]*\]\s*(\[[^\]]*\]:?\s*)?/, '')); if (n) v = Math.min(20, Number(n[1])); }
      pend = v == null && /TPS from last [^:]*:\s*$/.test(String(line).replace(/§./g, ''));
      if (v != null) { clearTimeout(t); r.waiters = r.waiters.filter((w) => w !== on); resolve(v); }
    };
    r.waiters = [...(r.waiters || []), on];
    if (silent) {
      if (!alive(r)) { clearTimeout(t); resolve(null); return; }
      r.hideUntil = Date.now() + 4000;
      r.hideRe = null;
      r.child.stdin.write(`${cmd}\n`);
    } else command(id, cmd);
  });
  if (got == null) throw new Error('服务端没有回 TPS（这个服务端可能不支持这个命令）');
  r.tps = { value: got, at: Date.now() };
  r.tpsError = '';
  emit('server:state', pub(r));
  return r.tps;
}

/**
 * 启动器自己发几条命令、收回显（不进控制台）：比如查游戏规则。返回这段时间里和 re 对上的行
 * ms 内没收到就返回已收到的
 */
async function query(id, cmds, re, ms = 3000) {
  const r = running.get(id);
  if (!alive(r) || !r.ready) throw new Error('服务端开好以后才能查');
  while (r.tpsBusy || r.querying) await new Promise((res) => setTimeout(res, 200)); // pitfall-ok：等上一次查完，别混在一起
  r.querying = true;
  const got = [];
  const on = (line) => { if (re.test(line)) got.push(line); };
  try {
    r.waiters = [...(r.waiters || []), on];
    r.hideUntil = Date.now() + ms + 1000;
    r.hideRe = re;
    for (const c of cmds) r.child.stdin.write(`${String(c).replace(/[\r\n]+/g, ' ')}\n`);
    const t0 = Date.now();
    while (Date.now() - t0 < ms && got.length < cmds.length) await new Promise((res) => setTimeout(res, 100)); // pitfall-ok：等回显
    await new Promise((res) => setTimeout(res, 150)); // pitfall-ok：同一批里晚到的一两行
  } finally {
    r.waiters = (r.waiters || []).filter((w) => w !== on);
    r.querying = false;
  }
  return got;
}

// 查 TPS 那几条命令的回显（Paper 的 tps、Forge 的 forge tps、原版的 tick query）
const TPS_REPLY_RE = /TPS|[Tt]ick|Dim |Overall|Percentile|The game is running|from last|◴|Target/;

/** 开好以后每 30 秒自己查一次 TPS（界面上一直显示）；查不了的版本记下原因 */
function startAutoTps(r) {
  if (r.tpsTimer) return;
  servers.get(r.id).then((meta) => {
    if (!tpsCommand(meta)) { r.tpsError = `${meta.mc} 的原版服务端查不了 TPS（原版 1.20.3 起才有查 TPS 的命令）`; emit('server:state', pub(r)); return; }
    const once = () => {
      if (!alive(r) || r.state !== 'running' || r.tpsBusy || r.querying) return;
      r.tpsBusy = true;
      tps(r.id, { silent: true }).catch((e) => { r.tpsError = e.message; emit('server:state', pub(r)); }).finally(() => { r.tpsBusy = false; });
    };
    setTimeout(once, timing.tpsFirst);
    r.tpsTimer = setInterval(once, timing.tpsEvery);
  }).catch(() => {}); // pitfall-ok：读不到服务端信息就不自动查
}

/** 朋友连这个服务端用的地址：本机、局域网里的 IPv4 */
function addresses(port) {
  const out = [{ kind: 'local', address: `127.0.0.1:${port}` }];
  for (const list of Object.values(require('os').networkInterfaces())) {
    for (const a of list || []) {
      // 198.18.0.0/15 是代理软件的虚拟网卡（TUN），169.254 是没拿到地址的网卡，都不给
      if (a.family === 'IPv4' && !a.internal && !/^(169\.254|198\.1[89])\./.test(a.address)) out.push({ kind: 'lan', address: `${a.address}:${port}` });
    }
  }
  return out;
}

/** 停服：先 stop（存世界），60 秒还没退就强行结束 */
function stop(id, { force = false } = {}) {
  const r = running.get(id);
  if (!alive(r)) return status(id);
  if (force) { kill(r); return pub(r); }
  if (r.state === 'stopping') return pub(r);
  r.state = 'stopping';
  emit('server:state', pub(r));
  try { r.child.stdin.write('stop\n'); } catch { kill(r); }
  r.stopTimer = setTimeout(() => kill(r), 60000);
  return pub(r);
}

// 进程还在没在：被强行结束的进程 exitCode 一直是 null（只有 signalCode），不能只看 exitCode
function alive(r) {
  return !!(r && r.child && !r.exited && r.child.exitCode === null && r.child.signalCode === null);
}

function kill(r) {
  r.state = 'stopping';
  const pid = r.child && r.child.pid;
  try { r.child.kill(); } catch { /* 已退出 */ }
  if (pid && process.platform === 'win32') execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
}

/** 等它退出（同步 Mod、删服务端前用） */
function waitStopped(id, ms = 70000) {
  const r = running.get(id);
  if (!alive(r)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    r.child.once('exit', () => { clearTimeout(t); resolve(true); });
  });
}

const isRunning = (id) => alive(running.get(id));

/** 启动器退出：所有服务端都 stop（给 15 秒存世界），还没退的强行结束 */
async function stopAll() {
  const live = [...running.values()].filter(alive);
  for (const r of live) stop(r.id);
  await Promise.all(live.map((r) => waitStopped(r.id, 15000)));
  for (const r of live) if (alive(r)) kill(r);
}
require('../../engine/shutdown').onQuit(stopAll);

module.exports = { onReady, onJoin, onExit, start, stop, command, status, all, lines, isRunning, waitStopped, stopAll, setEmitter, playerEvent, lineLevel, commandOf, memArgs, tps, tpsCommand, parseTps, addresses, alive, timing, query, cleanLine: (s) => String(s).replace(ANSI_RE, '').replace(SECTION_RE, '') };
