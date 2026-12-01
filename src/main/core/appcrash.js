'use strict';
/**
 * 启动器自身崩溃检测、报告保存与意外退出兜底：
 * 捕获主进程未捕获异常、未处理 Promise 拒绝、渲染/子进程崩溃、渲染层全局脚本错误，
 * 以及结合 recover.markRunning() 在下次启动时发现「上次未正常退出」的痕迹。
 * 报告存在 <dataDir>/logs/app/ 下，遵循 logs.keepDays 保存天数，并在写入和导出前自动脱敏。
 */
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { app } = require('electron');
const paths = require('../engine/paths');
const config = require('../engine/config');
const store = require('../engine/jsonstore');
const edition = require('../engine/edition');
const { writeFileSafe } = require('../engine/fileops');
const { totalMemMB, freeMemMB } = require('../engine/util');
const gamelogs = require('./gamelogs');
const { redactText } = require('./logredact');

const DAY = 86400000;
const IDX = { label: '启动器崩溃索引', fallback: { items: [] } };
const MAX_REPORT_BYTES = 2 * 1024 * 1024;
const SESSION_CAP = 12;
const DEDUPE_MS = 30000;

const dir = () => path.join(paths.dataDir(), 'logs', 'app');
const indexFile = () => path.join(dir(), 'index.json');
const fileOf = (it) => path.join(dir(), path.basename(String((it && it.file) || `${(it && it.id) || 'report'}.log`)));

const TITLES = {
  uncaught: '主进程异常崩溃',
  rejection: '主进程未处理的异步异常',
  renderer: '界面脚本运行出错',
  'renderer-gone': '界面渲染进程意外终止',
  'child-gone': '启动器后台子进程意外终止',
  'unexpected-exit': '启动器上次意外退出',
};

const breadcrumbs = [];
const recentKeys = new Map();
let sessionCount = 0;
let installed = false;
let emitter = () => false;

function stamp(t) {
  const d = new Date(t);
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}

function makeId(now = Date.now()) {
  return `${stamp(now)}-app-${Math.random().toString(36).slice(2, 6)}`;
}

/** 仅记录最近的操作通道名，不记参数与个人数据 */
function noteBreadcrumb(label) {
  const s = String(label || '').trim().slice(0, 80);
  if (!s) return;
  breadcrumbs.push(`${new Date().toISOString().slice(11, 19)} ${s}`);
  if (breadcrumbs.length > 20) breadcrumbs.shift();
}

function writeSyncFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8'); // pitfall-ok：主进程未捕获异常退出前必须同步落盘报告
}

function safeVer() {
  try { return app.getVersion(); } catch { return ''; }
}

function formatReport({ source, title, summary, detail, at, pid }) {
  const safeSummary = redactText(String(summary || '')).slice(0, 500);
  const safeDetail = redactText(String(detail || '')).slice(0, MAX_REPORT_BYTES);
  const lines = [
    `[Aurora] ${title || TITLES[source] || '启动器异常报告'}`,
    `[Aurora] 版本：${safeVer() || 'unknown'}（${edition.name}） · 时间：${new Date(at).toISOString()} · 来源：${source}`,
    `[Aurora] 运行环境：Electron ${process.versions.electron || '-'} · Node ${process.versions.node || '-'} · ${process.platform}-${process.arch} (${os.release()})`,
    `[Aurora] 内存：剩余 ${freeMemMB()} MB / 总计 ${totalMemMB()} MB · 运行时长：${Math.round(process.uptime())}s · PID：${pid || process.pid}`,
    ...(breadcrumbs.length ? ['[Aurora] 最近操作记录：', ...breadcrumbs.map((b) => `  - ${b}`)] : []),
    '',
    safeSummary,
    ...(safeDetail && safeDetail !== safeSummary ? ['', safeDetail] : []),
  ];
  return `${lines.join('\n').trimEnd()}\n`;
}

function isDuplicate(source, summary) {
  if (sessionCount >= SESSION_CAP) return true;
  const key = `${source}|${String(summary || '').slice(0, 160)}`;
  const now = Date.now();
  const prev = recentKeys.get(key) || 0;
  if (now - prev < DEDUPE_MS) return true;
  recentKeys.set(key, now);
  sessionCount++;
  return false;
}

/** 同步落盘：用于主进程 uncaughtException，防止进程立刻结束时异步写入丢失 */
function recordSync({ source = 'uncaught', kind = 'crash', title, summary, detail, at = Date.now(), seen = false }) {
  const id = makeId(at);
  const file = `${id}.log`;
  const text = formatReport({ source, title, summary, detail, at, pid: process.pid });
  const item = {
    id, file, source, kind,
    title: title || TITLES[source] || '启动器异常',
    summary: redactText(String(summary || '')).split(/\r?\n/)[0].slice(0, 160),
    startedAt: at,
    uptimeMs: Math.round(process.uptime() * 1000),
    bytes: Buffer.byteLength(text, 'utf8'),
    pid: process.pid,
    seen: !!seen,
  };
  writeSyncFile(fileOf(item), text);
  let idx = { items: [] };
  try { idx = JSON.parse(fs.readFileSync(indexFile(), 'utf8')); } catch { idx = { items: [] }; }
  if (!idx || !Array.isArray(idx.items)) idx = { items: [] };
  idx.items.push(item);
  writeSyncFile(indexFile(), JSON.stringify(idx, null, 2));
  return item;
}

/** 异步记录一条启动器异常或意外退出报告 */
async function record({ source = 'renderer', kind = 'crash', title, summary, detail, at = Date.now(), pid = process.pid, seen = false, force = false } = {}) {
  if (!force && isDuplicate(source, summary)) return null;
  const id = makeId(at);
  const file = `${id}.log`;
  const text = formatReport({ source, title, summary, detail, at, pid });
  const item = {
    id, file, source, kind,
    title: title || TITLES[source] || '启动器异常',
    summary: redactText(String(summary || '')).split(/\r?\n/)[0].slice(0, 160),
    startedAt: at,
    uptimeMs: Math.round(process.uptime() * 1000),
    bytes: Buffer.byteLength(text, 'utf8'),
    pid,
    seen: !!seen,
  };
  await fsp.mkdir(dir(), { recursive: true });
  await writeFileSafe(fileOf(item), text, 'utf8');
  await store.update(indexFile(), (idx) => {
    idx.items = (idx.items || []).filter((x) => x.id !== id);
    idx.items.push(item);
    return idx;
  }, IDX).catch((e) => console.warn('[appcrash]', e && e.message));
  return item;
}

async function list() {
  let idx = { items: [] };
  try { idx = await store.read(indexFile(), IDX.fallback, IDX); } catch (e) { console.warn('[appcrash]', e && e.message); }
  const out = [];
  for (const it of idx.items || []) {
    if (!it || typeof it !== 'object' || !it.id) continue;
    let size = it.bytes || 0;
    try { size = (await fsp.stat(fileOf(it))).size; } catch { continue; }
    out.push({ ...it, bytes: size });
  }
  return out.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
}

async function read(id, { tail = 3000, before = 0 } = {}) {
  const it = (await list()).find((x) => x.id === String(id || ''));
  if (!it) throw new Error('这份崩溃报告已经不在了');
  const text = await fsp.readFile(fileOf(it), 'utf8');
  const all = text.replace(/\r/g, '').split('\n');
  if (all.length && all[all.length - 1] === '') all.pop();
  const end = Math.max(0, all.length - Math.max(0, before));
  const start = Math.max(0, end - Math.max(1, Math.min(20000, tail)));
  return { lines: gamelogs.levels(all.slice(start, end)), total: all.length, start, item: it };
}

async function exportTo(id, dest) {
  const it = (await list()).find((x) => x.id === String(id || ''));
  if (!it) throw new Error('这份崩溃报告已经不在了');
  const raw = await fsp.readFile(fileOf(it), 'utf8');
  await writeFileSafe(dest, redactText(raw), 'utf8');
  return dest;
}

async function remove(id) {
  const it = (await list()).find((x) => x.id === String(id || ''));
  if (it) await fsp.rm(fileOf(it), { force: true });
  await store.update(indexFile(), (idx) => {
    idx.items = (idx.items || []).filter((x) => x.id !== String(id || ''));
    return idx;
  }, IDX);
}

async function clear() {
  const items = await list();
  let n = 0;
  for (const it of items) {
    try { await fsp.rm(fileOf(it), { force: true }); n++; } catch (e) { console.warn('[appcrash]', e && e.message); }
  }
  await store.update(indexFile(), (idx) => { idx.items = []; return idx; }, IDX);
  return n;
}

async function prune() {
  const days = Number((config.get().logs || {}).keepDays ?? 30);
  const items = await list();
  const old = days > 0 ? items.filter((x) => Date.now() - (x.startedAt || 0) > days * DAY) : [];
  for (const it of old) {
    try { await fsp.rm(fileOf(it), { force: true }); } catch (e) { console.warn('[appcrash]', e && e.message); }
  }
  const known = new Set(items.map((x) => x.file));
  const gone = new Set(old.map((x) => x.id));
  let files = [];
  if (fs.existsSync(dir())) {
    try { files = await fsp.readdir(dir()); } catch (e) { console.warn('[appcrash]', e && e.message); }
  }
  for (const f of files) {
    if (!/\.log$/.test(f) || known.has(f)) continue;
    const p = path.join(dir(), f);
    try { const st = await fsp.stat(p); if (days > 0 && Date.now() - st.mtimeMs > days * DAY) await fsp.rm(p, { force: true }); } catch { /* ignore */ }
  }
  const shown = new Set(items.map((x) => x.id));
  const keep = (x) => !gone.has(x.id) && shown.has(x.id);
  let raw = { items: [] };
  try { raw = await store.read(indexFile(), IDX.fallback, IDX); } catch (e) { console.warn('[appcrash]', e && e.message); }
  if ((raw.items || []).some((x) => !keep(x))) {
    await store.update(indexFile(), (idx) => { idx.items = (idx.items || []).filter(keep); return idx; }, IDX).catch((e) => console.warn('[appcrash]', e && e.message));
  }
  return gone.size;
}

async function usage() {
  const items = await list();
  return { count: items.length, bytes: items.reduce((s, x) => s + (x.bytes || 0), 0), dir: dir() };
}

/** 界面打开后取走还没提示过的启动器崩溃 / 意外退出记录，并标成已读 */
async function drainPending() {
  const items = await list();
  const unseen = items.filter((x) => !x.seen);
  if (!unseen.length) return [];
  const ids = new Set(unseen.map((x) => x.id));
  await store.update(indexFile(), (idx) => {
    for (const it of idx.items || []) if (ids.has(it.id)) it.seen = true;
    return idx;
  }, IDX).catch((e) => console.warn('[appcrash]', e && e.message));
  return unseen;
}

/** 启动阶段联动 recover.markRunning：上次非正常退出且未留下最近异常报告时补记一条意外退出 */
async function onStartup(dirty, dirtyInfo) {
  if (!dirty) return null;
  const info = dirtyInfo && typeof dirtyInfo === 'object' ? dirtyInfo : {};
  const items = await list();
  const prevAt = Number(info.prevAt) || Date.now();
  const prevPid = Number(info.prevPid) || null;
  const covered = items.some((x) => (prevPid && x.pid === prevPid) || Math.abs((x.startedAt || 0) - prevAt) < 120000);
  if (covered) return null;
  return record({
    source: 'unexpected-exit',
    kind: 'unexpected-exit',
    title: TITLES['unexpected-exit'],
    summary: '启动器上一次运行没有正常退出（可能是原生闪退、被强行结束或系统断电）',
    detail: `上一次进程 PID：${prevPid || '未知'} · 最后活跃时间：${info.prevAt ? new Date(info.prevAt).toISOString() : '未知'}。\n启动器已在打开窗口前自动检查并收拾未完成的文件操作。`,
    at: Date.now(),
    pid: prevPid || process.pid,
    seen: false,
    force: true,
  });
}

async function recordRendererError(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('无效的错误报告');
  const message = typeof payload.message === 'string' ? payload.message.trim() : '';
  if (!message) return null;
  if (/ResizeObserver loop/i.test(message)) return null;
  const where = typeof payload.where === 'string' ? payload.where.trim().slice(0, 300) : '';
  const stack = typeof payload.stack === 'string' ? payload.stack.trim().slice(0, 16000) : '';
  const source = 'renderer';
  if (isDuplicate(source, message)) return null;
  const detail = [where ? `位置：${where}` : '', stack || message].filter(Boolean).join('\n');
  return record({
    source,
    kind: 'crash',
    title: payload.unhandledRejection ? '界面异步请求未处理异常' : TITLES.renderer,
    summary: message.slice(0, 160),
    detail,
    seen: true, // 当前正发到实时弹窗（或主动上报）
    force: true,
  });
}

function attachWindow(win) {
  if (!win || !win.webContents) return;
  win.webContents.on('render-process-gone', (_e, details) => {
    if (!details || details.reason === 'clean-exit') return;
    const summary = `渲染进程终止：${details.reason || 'unknown'}（退出代码 ${details.exitCode ?? '?'}）`;
    record({
      source: 'renderer-gone',
      kind: 'crash',
      title: TITLES['renderer-gone'],
      summary,
      detail: `${summary}\n退出代码：${details.exitCode ?? '?'}\n原因：${details.reason || 'unknown'}`,
      seen: false,
    }).catch((e) => console.warn('[appcrash]', e && e.message));
  });
}

function install({ send } = {}) {
  if (typeof send === 'function') emitter = send;
  if (installed) return;
  installed = true;

  process.on('uncaughtException', (err) => {
    if (err && err.code === 'EPIPE') return;
    const msg = (err && err.message) || String(err || '未知异常');
    const stack = (err && err.stack) || msg;
    console.error('[appcrash:uncaughtException]', stack);
    let sent = false;
    try {
      const item = recordSync({ source: 'uncaught', kind: 'crash', title: TITLES.uncaught, summary: msg, detail: stack, seen: false });
      sent = !!emitter('app:crash', item);
      if (sent) {
        try {
          const idx = JSON.parse(fs.readFileSync(indexFile(), 'utf8'));
          const hit = idx && Array.isArray(idx.items) && idx.items.find((x) => x.id === item.id);
          if (hit) { hit.seen = true; writeSyncFile(indexFile(), JSON.stringify(idx, null, 2)); }
        } catch { /* ignore */ }
      }
    } catch { /* 尽量不二次崩溃 */ }
    if (!sent) process.exit(1);
  });

  process.on('unhandledRejection', (reason) => {
    const err = reason instanceof Error ? reason : null;
    const msg = err ? err.message : String(reason || '未知异步异常');
    const stack = err && err.stack ? err.stack : msg;
    console.error('[appcrash:unhandledRejection]', stack);
    if (isDuplicate('rejection', msg)) return;
    record({ source: 'rejection', kind: 'crash', title: TITLES.rejection, summary: msg, detail: stack, seen: false, force: true })
      .then((item) => { if (item && emitter('app:crash', item)) return drainOne(item.id); })
      .catch((e) => console.warn('[appcrash]', e && e.message));
  });

  app.on('child-process-gone', (_e, details) => {
    if (!details || details.reason === 'clean-exit') return;
    const summary = `子进程（${details.type || 'unknown'}）终止：${details.reason || 'unknown'}（代码 ${details.exitCode ?? '?'}）`;
    record({
      source: 'child-gone',
      kind: 'crash',
      title: TITLES['child-gone'],
      summary,
      detail: `${summary}\n服务名：${details.serviceName || '-'} · 名称：${details.name || '-'}`,
      seen: false,
    }).catch((e) => console.warn('[appcrash]', e && e.message));
  });
}

async function drainOne(id) {
  await store.update(indexFile(), (idx) => {
    const it = (idx.items || []).find((x) => x.id === id);
    if (it) it.seen = true;
    return idx;
  }, IDX).catch((e) => console.warn('[appcrash]', e && e.message));
}

module.exports = {
  install,
  attachWindow,
  onStartup,
  record,
  recordRendererError,
  noteBreadcrumb,
  list,
  read,
  remove,
  clear,
  prune,
  usage,
  exportTo,
  drainPending,
  dir,
};
