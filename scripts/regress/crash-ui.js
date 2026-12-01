'use strict';
/**
 * 日志中心三页签、启动器崩溃提示与反馈入口界面测试（2.3.3）：
 *   node scripts/regress/crash-ui.js [--quick]
 */
const fs = require('fs');
const path = require('path');
const { start, BASE_CONFIG, lookShown } = require('./robust-ui');
const { guard, until, ready, calm, FIX_WORLD } = require('./cdp');

const results = [];
guard(results, 'crash-ui');
function check(id, name, ok, detail = '') {
  const d = typeof detail === 'string' ? detail : JSON.stringify(detail);
  results.push({ id, name, ok: !!ok, detail: d });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${id}] ${name}${d ? ` — ${d.slice(0, 600)}` : ''}`);
}
const CLEAN = "document.querySelectorAll('.modal-back').forEach((m) => m.remove()); document.querySelectorAll('.toast').forEach((t) => t.remove()); A.closePopover && A.closePopover();";

function prepareData(data) {
  const now = Date.now();
  const gdir = path.join(data, 'logs', 'games');
  fs.mkdirSync(gdir, { recursive: true });
  fs.writeFileSync(path.join(gdir, 'client-1.log'), [
    '[23:05:36] [main/INFO]: Setting user: Steve',
    '[23:05:46] [Render thread/INFO]: Creating pipeline for dimension minecraft:overworld',
    '[23:05:46] [Render thread/WARN]: Failed to resolve uniform inPaleGarden, reason: Unknown variable: BIOME_PALE_GARDEN',
    'java.lang.RuntimeException: Unknown variable: BIOME_PALE_GARDEN',
    '\tat knot//net.irisshaders.iris.pipeline.IrisRenderingPipeline.<init>(IrisRenderingPipeline.java:282)',
  ].join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(gdir, 'srv-1.log'), '[10:05:00] [Server thread/ERROR]: FAILED TO BIND TO PORT\n', 'utf8');
  fs.writeFileSync(path.join(gdir, 'index.json'), JSON.stringify({
    items: [
      { id: 'client-1', file: 'client-1.log', versionId: 'Plain', startedAt: now - 3600000, endedAt: now - 3500000, state: 'exited', exitCode: 0, test: false },
      { id: 'srv-1', file: 'srv-1.log', versionId: '[服务端] TestSrv', kind: 'server', server: 'TestSrv', startedAt: now - 1800000, endedAt: now - 1790000, state: 'exited', exitCode: 1, crash: { reasons: ['端口被占用了'], reportPath: null } },
    ],
  }), 'utf8');

  const adir = path.join(data, 'logs', 'app');
  fs.mkdirSync(adir, { recursive: true });
  fs.writeFileSync(path.join(adir, 'app-crash-1.log'), '[Aurora] 主进程异常崩溃\nError: synthetic main error\n    at fn (main.js:1:1)\n', 'utf8');
  fs.writeFileSync(path.join(adir, 'app-unexp-2.log'), '[Aurora] 启动器上次意外退出\n[Aurora] 版本：test\n', 'utf8');
  fs.writeFileSync(path.join(adir, 'index.json'), JSON.stringify({
    items: [
      { id: 'app-crash-1', file: 'app-crash-1.log', source: 'uncaught', kind: 'crash', title: '主进程异常崩溃', summary: 'synthetic main error', startedAt: now - 900000, bytes: 96, seen: true },
      { id: 'app-unexp-2', file: 'app-unexp-2.log', source: 'unexpected-exit', kind: 'unexpected-exit', title: '启动器上次意外退出', summary: '上次未正常退出', startedAt: now - 300000, bytes: 64, seen: false },
    ],
  }), 'utf8');
}

async function functional() {
  const a = await start('crash-ui', {
    prepare: ({ data }) => prepareData(data),
    config: (game) => ({ ...BASE_CONFIG(game), background: { type: 'gradient' }, logs: { keepDays: 0 } }),
  });
  if (a.startError) { check('启动', '能打开', false, a.startError); return; }
  const ev = (code, t = 30000) => a.ev(code, t);
  await ready(ev);
  await ev(FIX_WORLD);

  // 未读启动器异常会在启动时弹出带「查看报告」和「反馈问题」的提示
  await until(ev, "[...document.querySelectorAll('.toast .btn')].some((b) => /查看报告/.test(b.textContent))", 15000);
  let o = await ev(`(async () => {
    const btns = [...document.querySelectorAll('.toast .btn')];
    const viewBtn = btns.find((b) => /查看报告/.test(b.textContent));
    const reportBtn = btns.find((b) => /反馈问题/.test(b.textContent));
    if (viewBtn) viewBtn.click();
    return { hasView: !!viewBtn, hasReport: !!reportBtn };
  })()`);
  await until(ev, "A.state.page === 'logs' && document.querySelectorAll('.lc-log .log-line').length > 0", 15000);
  const landed = await ev(`(() => ({
    page: A.state.page,
    tab: document.querySelector('.lc-tabs .tab.on')?.dataset.tab,
    sel: document.querySelector('.lc-item.on')?.dataset.log,
    items: [...document.querySelectorAll('.lc-item')].map((x) => x.dataset.log),
    headBtns: [...document.querySelectorAll('.lc-head .btn')].map((b) => b.textContent.trim()).filter(Boolean),
  }))()`);
  check('开机异常提示', '未读意外退出启动即提示，点「查看报告」直达启动器页签并选中该报告',
    o.hasView && o.hasReport && landed.page === 'logs' && landed.tab === 'launcher' && landed.sel === 'app-unexp-2'
    && landed.items.length === 2 && landed.headBtns.includes('导出报告') && landed.headBtns.includes('反馈问题'),
    { o, landed });

  // 启动器子筛选：异常崩溃 vs 意外退出
  o = await ev(`(async () => {
    const segs = [...document.querySelectorAll('.lc-filter .seg button')];
    segs.find((b) => b.textContent === '异常崩溃').click();
    return { items: [...document.querySelectorAll('.lc-item')].map((x) => x.dataset.log) };
  })()`);
  check('启动器页签', '按「异常崩溃」筛选只留异常崩溃记录', o.items.length === 1 && o.items[0] === 'app-crash-1', o);

  // 切到服务端页签：只有服务端日志
  await ev("document.querySelector('.lc-tabs [data-tab=\"server\"]').click()");
  await until(ev, "document.querySelectorAll('.lc-log .log-line').length > 0", 10000);
  o = await ev(`(() => ({
    tab: document.querySelector('.lc-tabs .tab.on')?.dataset.tab,
    items: [...document.querySelectorAll('.lc-item')].map((x) => x.dataset.log),
    hasCrashBtn: [...document.querySelectorAll('.lc-head .btn')].some((b) => /崩溃分析/.test(b.textContent)),
    hasIssueBtn: [...document.querySelectorAll('.lc-head .btn')].some((b) => /反馈问题/.test(b.textContent)),
  }))()`);
  check('服务端页签', '只列服务端日志，保留崩溃分析并带反馈问题按钮',
    o.tab === 'server' && o.items.length === 1 && o.items[0] === 'srv-1' && o.hasCrashBtn && o.hasIssueBtn, o);

  // 切回客户端页签：只有客户端日志，且正常退出局带「分析日志」按钮、点击检出 Iris 光影线索
  await ev("document.querySelector('.lc-tabs [data-tab=\"client\"]').click()");
  await until(ev, "document.querySelectorAll('.lc-log .log-line').length > 0", 10000);
  o = await ev(`(async () => {
    const out = {
      tab: document.querySelector('.lc-tabs .tab.on')?.dataset.tab,
      items: [...document.querySelectorAll('.lc-item')].map((x) => x.dataset.log),
      hasAnalyze: [...document.querySelectorAll('.lc-head .btn')].some((b) => /分析日志/.test(b.textContent)),
    };
    const ab = [...document.querySelectorAll('.lc-head .btn')].find((b) => /分析日志/.test(b.textContent));
    if (ab) ab.click();
    return out;
  })()`);
  await until(ev, "[...document.querySelectorAll('.modal')].some((m) => /日志分析/.test(m.innerText))", 10000);
  const modalText = await ev(`(() => { const m = [...document.querySelectorAll('.modal')].find((x) => /日志分析/.test(x.innerText)); const t = m ? m.innerText : ''; A.closeTopModal(); return t; })()`);
  const issueUrl = await ev("A.api('logs:issueUrl', 'crash')");
  check('客户端页签', '只列客户端日志、带「分析日志」识别 Iris 光影线索，且 feedback URL 指向崩溃表单',
    o.tab === 'client' && o.items.length === 1 && o.items[0] === 'client-1' && o.hasAnalyze && /Iris|光影/.test(modalText) && /退出代码为 0/.test(modalText) && /template=1-crash\.yml$/.test(issueUrl), { o, modalText: modalText.slice(0, 300), issueUrl });

  check('页面', '功能检查全程没有页面错误', a.errors.length === 0, a.errors.slice(0, 3));
  await a.stop();
}

const LOOKS = [
  ['极光-深', {}], ['像素-深', { ui: { style: 'pixel' }, theme: 'dark' }], ['紧凑-浅', { ui: { style: 'compact' }, theme: 'light' }],
  ['极光-1.5倍', { a11y: { zoom: 1.5 } }], ['极光-高对比', { a11y: { contrast: 'on' } }], ['极光-英文', { language: 'en' }],
];

async function looks() {
  let n = 0;
  for (const [name, cfg] of LOOKS) {
    const a = await start(`crash-look-${n++}`, {
      prepare: ({ data }) => {
        prepareData(data);
        // 清成已读，外观巡检不受开机提醒干扰
        const idxFile = path.join(data, 'logs', 'app', 'index.json');
        const d = JSON.parse(fs.readFileSync(idxFile, 'utf8'));
        for (const it of d.items) it.seen = true;
        fs.writeFileSync(idxFile, JSON.stringify(d));
      },
      config: (game) => ({ ...BASE_CONFIG(game), background: { type: 'gradient' }, logs: { keepDays: 0 }, ...cfg }),
    });
    if (a.startError) { check('外观', `${name}：能打开`, false, a.startError); continue; }
    const ev = (code, t = 30000) => a.ev(code, t);
    await ready(ev);
    const lk = await lookShown(a, cfg);
    check('外观', `${name}：外观换上了`, !lk, lk);
    await ev(`(async () => { ${CLEAN} await A.go('logs'); })()`);
    await until(ev, "document.querySelectorAll('.lc-tabs .tab').length === 3", 10000);
    await calm(ev);
    const tabBad = [];
    for (const tabId of ['client', 'server', 'launcher']) {
      await ev(`document.querySelector('.lc-tabs [data-tab="${tabId}"]').click()`);
      await until(ev, "document.querySelectorAll('.lc-log .log-line').length > 0", 10000);
      await calm(ev);
      const m = await ev(`(() => {
        const page = document.querySelector('#page-logs').getBoundingClientRect();
        const main = document.querySelector('.lc-main').getBoundingClientRect();
        const tabs = document.querySelector('.lc-tabs').getBoundingClientRect();
        const overHead = [...document.querySelectorAll('.lc-head .btn, .lc-head input')].filter((b) => b.getBoundingClientRect().right > main.right + 1 || b.getBoundingClientRect().left < main.left - 1).length;
        const overTabs = [...document.querySelectorAll('.lc-tabs .tab')].filter((b) => b.getBoundingClientRect().right > tabs.right + 1).length;
        return { overHead, overTabs, mainIn: main.right <= page.right + 1, lines: document.querySelectorAll('.lc-log .log-line').length };
      })()`);
      if (m.overHead || m.overTabs || !m.mainIn || !m.lines) tabBad.push({ tabId, ...m });
    }
    check('外观', `${name}：日志中心三个页签按钮与列表都不出界、内容正常显示`, tabBad.length === 0, tabBad);
    check('外观', `${name}：没有页面错误`, a.errors.length === 0, a.errors.slice(0, 3));
    await a.stop();
  }
}

(async () => {
  await functional();
  if (!process.argv.includes('--quick')) await looks();
  if (process.env.AURORA_REGRESS_OUT) fs.appendFileSync(process.env.AURORA_REGRESS_OUT, `${results.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
  const bad = results.filter((r) => !r.ok).length;
  console.log(`\n共 ${results.length} 项，通过 ${results.length - bad}，失败 ${bad}`);
  process.exit(bad ? 1 : 0);
})();
