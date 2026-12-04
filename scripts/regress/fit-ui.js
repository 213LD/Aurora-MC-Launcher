'use strict';
/**
 * 窗口大小、宽度变了以后排版还对：字不被挤没、截掉的字指上去能看全文、同一行的控件一样高、大窗口下一段字不拉太长
 *   node scripts/regress/fit-ui.js [--quick]
 * 名字故意取得很长。量的是 DOM，不看截图。外观：极光 / 像素 / 紧凑、深浅色、1.5 倍、高对比度、英文；窗口 1000×660、1200×760、1920×1040
 */
const fs = require('fs');
const path = require('path');
const { start, BASE_CONFIG, fakeVersion } = require('./robust-ui');
const { guard, ready, calm, until } = require('./cdp');

const results = [];
guard(results, 'fit-ui');
function check(id, name, ok, detail = '') {
  const d = typeof detail === 'string' ? detail : JSON.stringify(detail);
  results.push({ id, name, ok: !!ok, detail: d });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${id}] ${name}${d ? ` — ${d.slice(0, 600)}` : ''}`);
}
const QUICK = process.argv.includes('--quick');
const LONG = '光影生存 1.21.1 一个特别特别长的配置名字';

const LOOKS = [
  ['极光-深', {}], ['像素-深', { ui: { style: 'pixel' } }], ['紧凑-浅', { ui: { style: 'compact' }, theme: 'light' }],
  ['极光-1.5倍', { a11y: { zoom: 1.5 } }], ['极光-高对比', { a11y: { contrast: 'on' } }], ['极光-英文', { language: 'en' }],
].filter((x, i) => !QUICK || i === 0 || i === 4);
const SIZES = QUICK ? [[1200, 760]] : [[1000, 660], [1200, 760], [1920, 1040]];

function prepare({ data, game }) {
  const v = fakeVersion(game, LONG, { libraries: [{ name: 'net.fabricmc:fabric-loader:0.16.5' }], inheritsFrom: '1.21.1' });
  fs.mkdirSync(path.join(v, 'saves', 'World'), { recursive: true });
  fs.writeFileSync(path.join(v, 'saves', 'World', 'level.dat'), 'x');
  fs.writeFileSync(path.join(data, 'accounts.json'), JSON.stringify({ selected: 'a1', accounts: [{ id: 'a1', type: 'offline', name: 'AuroraPlayerWithLongName', uuid: '00000000000000000000000000000001' }] }));
  const srv = path.join(data, 'servers', 'Survival');
  fs.mkdirSync(srv, { recursive: true });
  fs.writeFileSync(path.join(srv, 'aurora-server.json'), JSON.stringify({ name: 'Survival', type: 'paper', mc: '1.21.1', launch: { jar: 'server.jar' }, createdAt: 1700000000000, memory: { auto: true }, everReady: true, firstSetupDone: true }));
  fs.writeFileSync(path.join(srv, 'server.properties'), 'server-port=25565\nmax-players=20\n');
  fs.writeFileSync(path.join(srv, 'ops.json'), '[]');
}

// 一块里同一行、看得出框的控件（有边框或有底色：输入框、下拉、按钮）高度差多少；透明的图标按钮看不出高矮，不算
const ROW_HEIGHTS = `((sel) => [...document.querySelectorAll(sel)].filter((r) => r.getBoundingClientRect().width > 0).map((row) => {
  const clear = (v) => v === 'transparent' || v.replace(/ /g, '').endsWith(',0)'); const box = (c) => { const cs = getComputedStyle(c); return (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none' && !clear(cs.borderTopColor)) || !clear(cs.backgroundColor) || cs.backgroundImage !== 'none'; };
  const cs = [...row.children].filter((c) => c.getBoundingClientRect().width > 0 && c.matches('button, input, .select-btn') && box(c));
  let worst = 0;
  for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) {
    const a = cs[i].getBoundingClientRect(); const b = cs[j].getBoundingClientRect();
    if (Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) < Math.min(a.height, b.height) / 2) continue;
    worst = Math.max(worst, Math.abs(a.height - b.height));
  }
  return worst;
}))`;

(async () => {
  for (const [look, cfg] of LOOKS) {
    const a = await start(`fit-${look}`, { config: (game) => ({ ...BASE_CONFIG(game), selectedVersion: LONG, migrateAsk: false, background: { type: 'gradient' }, ...cfg }), prepare });
    if (a.startError) { check(look, '能打开', false, a.startError); continue; }
    const ev = (c, t = 60000) => a.ev(c, t);
    await ready(ev);
    for (const [w, h] of SIZES) {
      const tag = `${look} ${w}×${h}`;
      await a.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
      await ev("(() => { document.querySelectorAll('.modal-back').forEach((m) => m.remove()); A.go('home'); return 1; })()");
      await calm(ev);

      // 主页：高对比度下问候语那块不被拉高（它有底色，拉高了是一大块空框）
      const greet = await ev("(() => { const g = document.querySelector('.greet'); const r = g.getBoundingClientRect(); let b = r.top; for (const c of g.children) { const q = c.getBoundingClientRect(); if (q.height && getComputedStyle(c).position !== 'absolute') b = Math.max(b, q.bottom); } return { h: Math.round(r.height), content: Math.round(b - r.top) }; })()");
      check('主页', `${tag}：问候语那块只有内容那么高`, greet.h <= greet.content + 40, greet);

      // 截掉的字指上去看全文：主页底栏的配置名
      const hover = await ev(`(async () => {
        const el = document.querySelector('.dock-pick .d-title');
        if (!el) return { none: true };
        const cut = el.scrollWidth > el.clientWidth + 1;
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: r.left + 5, clientY: r.top + 5 }));
        await new Promise((res) => setTimeout(res, 600));
        const tip = document.querySelector('.tooltip');
        const text = tip ? tip.textContent : '';
        document.dispatchEvent(new MouseEvent('mousedown'));
        return { cut, text };
      })()`);
      check('截掉的字', `${tag}：配置名被「…」截掉时，指上去显示全文`, hover.none ? false : (!hover.cut || hover.text.includes(LONG)), hover);

      // 服务端：控制台标题不被工具按钮挤没；玩家页、设置页的一行控件一样高
      await ev("(async () => { A.go('servers'); await new Promise((r) => setTimeout(r, 600)); if (!document.querySelector('.srv-detail')) { const c = document.querySelector('.srv-card'); if (c) c.click(); } return 1; })()");
      await until(ev, "!!document.getElementById('srv-tab-console')", 8000, 100).catch(() => {});
      await ev("(() => { const t = document.getElementById('srv-tab-console'); if (t) t.click(); return 1; })()");
      await calm(ev);
      const title = await ev("(() => { const s = document.querySelector('.srv-console-head .srv-card-title > span'); return s ? { w: s.clientWidth, need: s.scrollWidth } : null; })()");
      check('服务端', `${tag}：控制台卡片的标题完整显示`, title && title.need <= title.w + 1, title);
      await ev("(() => { const t = document.getElementById('srv-tab-players'); if (t) t.click(); return 1; })()");
      await until(ev, "!!document.querySelector('.srv-admin-add')", 8000, 100).catch(() => {});
      const pl = await ev(`${ROW_HEIGHTS}('.srv-admin-add')`);
      await ev("(() => { const t = document.getElementById('srv-tab-settings'); if (t) t.click(); return 1; })()");
      await until(ev, "!!document.querySelector('.srv-save-bar')", 8000, 100).catch(() => {});
      const sb = await ev(`${ROW_HEIGHTS}('.srv-save-bar')`);
      check('服务端', `${tag}：「管理员和封禁」那一行、设置页底下的保存栏，带边框的控件一样高（差不超过 2 像素）`, pl.length && sb.length && Math.max(...pl, ...sb) <= 2, { players: pl, saveBar: sb });

      // 设置：一行里的输入框、下拉和按钮一样高
      await ev("A.go('settings'), 1");
      const rows = [];
      for (const c of ['general', 'game', 'download', 'data']) {
        await ev(`(() => { const b = document.querySelector('#page-settings .set-cat[data-cat=${c}]'); if (b) b.click(); return 1; })()`);
        await calm(ev);
        rows.push(...(await ev(`${ROW_HEIGHTS}('#page-settings .s-ctrl, #page-settings .s-ctrl > .input-group, #page-settings .s-ctrl > .row')`)));
      }
      check('设置', `${tag}：设置页每一行带边框的控件一样高（差不超过 2 像素）`, rows.length && Math.max(...rows) <= 2, { worst: Math.max(...rows), rows: rows.length });

      // Java：版本和厂商不被截断（窄的卡片换行）
      await ev("A.go('java'), 1");
      await calm(ev);
      const js = await ev("[...document.querySelectorAll('.java-card .j-sub')].map((x) => ({ w: x.clientWidth, need: x.scrollWidth, t: x.textContent }))");
      check('Java', `${tag}：Java 卡片的版本和厂商完整显示`, js.every((x) => x.need <= x.w + 1), js.filter((x) => x.need > x.w + 1));

      // 大窗口：页面开头的说明一行不超过 860 像素
      if (w >= 1920) {
        const lens = await ev("(async () => { const out = {}; for (const p of ['repair', 'tasks', 'multiplayer']) { A.go(p); await new Promise((r) => setTimeout(r, 400)); out[p] = Math.max(0, ...[...document.querySelectorAll('.page.active .page-head p, .page.active .p2p-about-text')].map((x) => Math.round(x.getBoundingClientRect().width))); } return out; })()");
        check('大窗口', `${tag}：页面开头的说明、一键联机的介绍一行不超过 860 像素`, Object.values(lens).every((x) => x <= 861), lens);
      }
    }
    if (a.errors.length) check(look, '没有界面报错', false, a.errors.slice(0, 3));
    await a.stop();
  }
  if (process.env.AURORA_REGRESS_OUT) fs.appendFileSync(process.env.AURORA_REGRESS_OUT, `${results.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
  const bad = results.filter((r) => !r.ok);
  console.log(`\n共 ${results.length} 项，通过 ${results.length - bad.length}，失败 ${bad.length}`);
  process.exit(bad.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
