'use strict';
/**
 * 窗口记住上次的大小、位置和最大化（真打开启动器量窗口）
 *   node scripts/regress/winstate-ui.js
 * 一、上次存的位置和大小，打开时原样放回
 * 二、最大化以后退出，记下的是「最大化」和还原以后的大小；再打开还是最大化
 * 三、上次的位置现在看不见了（副屏拔掉、换了分辨率）：放回主屏里面，不落在屏幕外
 */
const fs = require('fs');
const path = require('path');
const { start } = require('./robust-ui');
const { guard, ready, until } = require('./cdp');

const results = [];
guard(results, 'winstate-ui');
function check(id, name, ok, detail = '') {
  const d = typeof detail === 'string' ? detail : JSON.stringify(detail);
  results.push({ id, name, ok: !!ok, detail: d });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${id}] ${name}${d ? ` — ${d.slice(0, 700)}` : ''}`);
}
const near = (a, b) => Math.abs(a - b) <= 2;
// Windows 的窗口左右和下边各有一条看不见的 8 像素拖动边框，outerWidth、screenX 都把它算进去了：按内容区量（缩放是 1 倍时内容区就是窗口大小）
const MEASURE = '({ x: window.screenX + (window.outerWidth - window.innerWidth) / 2, y: window.screenY, w: window.innerWidth, h: window.innerHeight, ax: screen.availLeft, ay: screen.availTop, aw: screen.availWidth, ah: screen.availHeight })';
const stateFile = (a) => path.join(a.data, 'window-state.json');
const readState = (a) => { try { return JSON.parse(fs.readFileSync(stateFile(a), 'utf8')); } catch { return null; } };

(async () => {
  // 先量一下主屏的工作区，下面的位置都按它算
  let a = await start('winstate');
  if (a.startError) { check('启动', '能打开', false, a.startError); process.exit(1); }
  await ready((c, t) => a.ev(c, t));
  const first = await a.ev(MEASURE);
  await a.stop();
  check('第一次打开', '没有记录时是默认的 1200×760，整个窗口在主屏工作区里',
    near(first.w, 1200) && near(first.h, 760) && first.x >= first.ax && first.y >= first.ay && first.x + first.w <= first.ax + first.aw && first.y + first.h <= first.ay + first.ah,
    first);
  check('第一次打开', '关掉时记下了窗口位置', !!readState(a), readState(a));

  // 一、原样放回
  const want = { x: first.ax + 130, y: first.ay + 90, width: 1111, height: 700, maximized: false };
  a = await start('winstate', { prepare: (ctx) => fs.writeFileSync(path.join(ctx.data, 'window-state.json'), JSON.stringify(want)) });
  await ready((c, t) => a.ev(c, t));
  const m1 = await a.ev(MEASURE);
  check('放回原处', '上次的位置和大小打开时原样放回', near(m1.x, want.x) && near(m1.y, want.y) && near(m1.w, want.width) && near(m1.h, want.height), { want, got: m1 });

  // 二、最大化以后退出
  await a.ev("A.api('win:maximize')");
  await until((c, t) => a.ev(c, t), "A.api('win:isMaximized')", 5000, 100).catch(() => {});
  await a.stop();
  const saved = readState(a);
  check('最大化', '最大化以后退出：记下「最大化」，还原以后的大小还是原来的',
    saved && saved.maximized === true && near(saved.width, want.width) && near(saved.height, want.height) && near(saved.x, want.x), saved);
  a = await start('winstate', { keepData: true });
  await ready((c, t) => a.ev(c, t));
  const isMax = await a.ev("A.api('win:isMaximized')");
  await a.ev("A.api('win:maximize')");
  await until((c, t) => a.ev(c, t), "A.api('win:isMaximized').then((m) => !m)", 5000, 100).catch(() => {});
  const m2 = await a.ev(MEASURE);
  await a.stop();
  check('最大化', '再打开还是最大化；点还原回到原来的大小和位置', isMax === true && near(m2.w, want.width) && near(m2.h, want.height) && near(m2.x, want.x), { isMax, restored: m2 });

  // 三、看不见的位置
  const lost = { x: first.ax - 40000, y: first.ay - 30000, width: 1100, height: 700, maximized: false };
  a = await start('winstate', { prepare: (ctx) => fs.writeFileSync(path.join(ctx.data, 'window-state.json'), JSON.stringify(lost)) });
  await ready((c, t) => a.ev(c, t));
  const m3 = await a.ev(MEASURE);
  await a.stop();
  check('屏幕变了', '上次的位置现在看不见：挪回主屏，整个窗口在工作区里，大小照旧',
    m3.x >= m3.ax && m3.y >= m3.ay && m3.x + m3.w <= m3.ax + m3.aw && m3.y + m3.h <= m3.ay + m3.ah && near(m3.w, 1100) && near(m3.h, 700), m3);

  // 记录坏了：照常打开，用默认大小
  a = await start('winstate', { prepare: (ctx) => fs.writeFileSync(path.join(ctx.data, 'window-state.json'), '{ 坏了') });
  await ready((c, t) => a.ev(c, t));
  const m4 = await a.ev(MEASURE);
  const errs = a.errors.slice();
  await a.stop();
  check('记录坏了', 'window-state.json 坏了照常打开，用默认大小', near(m4.w, 1200) && near(m4.h, 760) && !errs.length, { m4, errs });

  if (process.env.AURORA_REGRESS_OUT) fs.appendFileSync(process.env.AURORA_REGRESS_OUT, `${results.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
  const bad = results.filter((r) => !r.ok);
  console.log(`\n共 ${results.length} 项，通过 ${results.length - bad.length}，失败 ${bad.length}`);
  process.exit(bad.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
