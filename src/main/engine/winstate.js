'use strict';
/**
 * 记住主窗口上次的大小、位置和是不是最大化，下次打开放回原处。
 * 存在数据目录的 window-state.json（不放进设置：拖窗口时会频繁写，设置每次保存都要通知界面）。
 * 放回去之前要对照现在的屏幕：拔了副屏、改了分辨率或缩放，窗口不能落在看不见的地方。
 */
const path = require('path');
const paths = require('./paths');
const store = require('./jsonstore');

const OPTS = { label: '窗口位置' };
const fileOf = () => path.join(paths.dataDir(), 'window-state.json');
/** 窗口至少要有这么多露在某块屏幕的工作区里，才算「还看得见」，否则挪回主屏中间 */
const MIN_VISIBLE = { w: 160, h: 80 };

const num = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);

function overlap(a, b) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? { w, h, area: w * h } : { w: 0, h: 0, area: 0 };
}

/**
 * 算出这次开窗口用的位置和大小（纯函数，测试直接调）。
 * saved：上次存的 { x, y, width, height, maximized }；areas：每块屏幕的工作区 [{ x, y, width, height }]，第一块是主屏；
 * min / def：最小尺寸和默认尺寸 { width, height }。
 * 返回 { bounds: { x?, y?, width, height }, maximized }：没有可用的位置时不给 x、y（交给系统居中）
 */
function fit(saved, areas, { min, def }) {
  const list = (areas || []).filter((a) => a && a.width > 0 && a.height > 0);
  const primary = list[0] || null;
  const s = saved && typeof saved === 'object' ? saved : {};
  const maximized = s.maximized === true;
  let width = num(s.width);
  let height = num(s.height);
  if (!width || !height || width <= 0 || height <= 0) { width = def.width; height = def.height; }
  const x = num(s.x);
  const y = num(s.y);
  if (x === null || y === null || !primary) {
    return { bounds: clampSize({ width, height }, primary, min), maximized };
  }
  // 落在哪块屏幕：和窗口重叠最多的那块；露出来的太少就当看不见了
  let best = null;
  let bestOv = { area: 0 };
  for (const a of list) {
    const ov = overlap({ x, y, width, height }, a);
    if (ov.area > bestOv.area) { best = a; bestOv = ov; }
  }
  const visible = best && bestOv.w >= Math.min(MIN_VISIBLE.w, width) && bestOv.h >= Math.min(MIN_VISIBLE.h, height);
  const area = visible ? best : primary;
  const size = clampSize({ width, height }, area, min);
  if (!visible) {
    // 看不见了：大小照旧（放得下的话），挪到主屏中间
    return {
      bounds: { ...size, x: Math.round(area.x + (area.width - size.width) / 2), y: Math.round(area.y + (area.height - size.height) / 2) },
      maximized,
    };
  }
  // 看得见：整个窗口收进这块屏幕的工作区里（顶栏不能跑到屏幕外面去，否则拖不回来）
  const nx = Math.min(Math.max(x, area.x), area.x + area.width - size.width);
  const ny = Math.min(Math.max(y, area.y), area.y + area.height - size.height);
  return { bounds: { ...size, x: nx, y: ny }, maximized };
}

/** 大小夹在「最小尺寸」和「这块屏幕的工作区」之间（屏幕比最小尺寸还小时以屏幕为准） */
function clampSize({ width, height }, area, min) {
  const maxW = area ? area.width : Infinity;
  const maxH = area ? area.height : Infinity;
  return {
    width: Math.min(Math.max(width, Math.min(min.width, maxW)), maxW),
    height: Math.min(Math.max(height, Math.min(min.height, maxH)), maxH),
  };
}

function load() {
  try {
    const r = store.loadSync(fileOf(), OPTS);
    return r.status === 'ok' || r.status === 'recovered' ? r.data : null;
  } catch {
    return null;
  }
}

/** 跟着窗口记位置：拖动、改大小停下来半秒后写一次，关窗口时再写一次 */
function track(win) {
  let timer = null;
  let last = '';
  const snapshot = () => {
    if (!win || win.isDestroyed()) return null;
    // 最小化、全屏时记的是还原以后的位置；全屏当成最大化
    const b = win.getNormalBounds();
    return { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() || win.isFullScreen() };
  };
  const save = () => {
    clearTimeout(timer);
    timer = null;
    const s = snapshot();
    if (!s) return Promise.resolve();
    const key = JSON.stringify(s);
    if (key === last) return Promise.resolve();
    last = key;
    return store.write(fileOf(), s, OPTS).catch((e) => console.warn('[winstate] 记不下窗口位置', e.message));
  };
  const later = () => { clearTimeout(timer); timer = setTimeout(save, 500); };
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(ev, later);
  win.on('close', save);
  // 从托盘、「启动后关闭」退出时先走 before-quit，窗口那时还在：在那儿写，退出会等它写完
  require('./shutdown').onQuit(save);
  return { save };
}

module.exports = { fit, load, track, fileOf };
