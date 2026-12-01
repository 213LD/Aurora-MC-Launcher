'use strict';
/**
 * 一键联机页和「我的服务端」的界面测试（关在隔离层里，真实窗口，不联网）：
 * 3 种风格 × 深浅色、1.5 倍、高对比度、英文，每种都量：
 * - 还没进房间：两张卡片不溢出、按钮都有名字、房间码输入框边打边提示（字母 O、长度、抄错一个字）
 * - 房主：房间码、复制、等开局域网的说明和手动填端口、成员列表、警告；来加入的人：各阶段、连上后的地址和配置对比、出错卡片
 * - 配置不一样的三选一：三个选项都在，游戏版本不同时「在当前配置补装」是灰的
 * - 服务端：列表卡片、详情（概览卡 + 分页签：每个页签都量；放大后控制台变高、常用命令收起；方向键换页签；设置填了一半重画不丢；控制台新的行只往下加；
 *   拖窗口到 1000×660、1600×1000 时各页签不溢出、数据块一样大、卡片对齐）
 *   node scripts/regress/mp-ui.js           （--quick 只跑极光深色和像素浅色）
 */
const fs = require('fs');
const path = require('path');
const { start, BASE_CONFIG, lookShown } = require('./robust-ui');
const { guard, ready, calm } = require('./cdp');

const BASE = require('./editions').BASE;
const SHOTS = path.join(BASE, 'mp-ui');
fs.mkdirSync(SHOTS, { recursive: true });
const results = [];
guard(results, 'mp-ui');
function check(id, name, ok, detail = '') {
  const d = typeof detail === 'string' ? detail : JSON.stringify(detail);
  results.push({ id, name, ok: !!ok, detail: d });
  console.log(`${ok ? 'PASS' : 'FAIL'} [${id}] ${name}${d ? ` — ${d.slice(0, 400)}` : ''}`);
}

const LOOKS = [
  ['极光-深', {}], ['像素-浅', { ui: { style: 'pixel' }, theme: 'light' }], ['紧凑-深', { ui: { style: 'compact' }, theme: 'dark' }],
  ['极光-浅', { theme: 'light' }], ['像素-深', { ui: { style: 'pixel' }, theme: 'dark' }], ['紧凑-浅', { ui: { style: 'compact' }, theme: 'light' }],
  ['极光-1.5倍', { a11y: { zoom: 1.5 } }], ['极光-高对比', { a11y: { contrast: 'on' } }], ['极光-英文', { language: 'en' }],
];
const QUICK = process.argv.includes('--quick');

// 页面里每个看得见的元素都在页面宽度以内、按钮都有名字、没有横向溢出
const LAYOUT = (sel) => `(() => {
  const p = document.querySelector(${JSON.stringify(sel)});
  const out = [];
  if (!p) return ['找不到 ' + ${JSON.stringify(sel)}];
  if (p.scrollWidth > p.clientWidth + 1) out.push('横向溢出 ' + (p.scrollWidth - p.clientWidth));
  const P = p.getBoundingClientRect();
  for (const el of p.querySelectorAll('button, input, .select-btn, .p2p-code, .srv-console, .card')) {
    const r = el.getBoundingClientRect();
    if (!r.width || el.offsetParent === null) continue;
    if (r.right > P.right + 1 || r.left < P.left - 1) out.push('伸出页面：' + (el.className || el.tagName) + ' ' + (el.innerText || '').slice(0, 20));
  }
  for (const b of p.querySelectorAll('button')) {
    if (b.offsetParent === null) continue;
    const name = (b.getAttribute('aria-label') || b.textContent || '').trim(); // textContent：折叠起来的 <details> 里 innerText 是空的
    if (!name) out.push('按钮没有名字：' + b.outerHTML.slice(0, 80));
  }
  // 卡片里的东西不伸出卡片
  for (const c of p.querySelectorAll('.card')) {
    if (c.offsetParent === null) continue;
    const C = c.getBoundingClientRect();
    for (const el of c.querySelectorAll('button, input, .select-btn, .switch')) {
      const r = el.getBoundingClientRect();
      if (!r.width || el.offsetParent === null) continue;
      if (r.right > C.right + 1) out.push('伸出卡片：' + (el.innerText || el.className).slice(0, 20));
    }
  }
  return out.slice(0, 8);
})()`;

const HOST_STATE = { role: 'host', phase: 'waiting-game', index: 5, code: 'U/YNZE-U61D-2206-HXRG', members: [{ name: 'Steve', machine_id: 'm1', vendor: 'Aurora MC Launcher 2.3.0, EasyTier v2.6.4', kind: 'HOST' }], serverPort: 0, localPort: 0, address: '', error: null, net: { nodes: 2, guests: [] }, motd: '', versionId: 'Plain', hostProfile: null, protocols: [], warnings: ['没能放行游戏端口 25565：测试用的警告'] };
const HOST_OK = { ...HOST_STATE, phase: 'ok', serverPort: 51234, warnings: [], members: [...HOST_STATE.members, { name: 'Alex_With_A_Very_Long_Name', machine_id: 'm2', vendor: 'HMCL 3.6, Terracotta v0.4.2, EasyTier v2.5.0-terracotta.2 with a very long vendor string', kind: 'GUEST' }], net: { nodes: 2, guests: [{ hostname: 'aml-guest-1', direct: true, latency: 23 }] } };
const GUEST_OK = { role: 'guest', phase: 'ok', index: 9, code: 'U/YNZE-U61D-2206-HXRG', members: HOST_OK.members, serverPort: 51234, localPort: 51234, address: '127.0.0.1:51234', error: null, net: { nodes: 2, direct: true, latency: 31 }, motd: 'Steve 的房间', versionId: '', hostProfile: { name: 'Fab', mc: '1.21.1', loader: { type: 'fabric', version: '0.16.9' }, mods: [] }, protocols: [], warnings: [] };
const DIFF = { host: { name: 'Fab', mc: '1.21.1', loader: { type: 'fabric', version: '0.16.9' }, mods: 30 }, mine: { name: 'Plain', mc: '1.20.1', loader: null }, sameGame: false, mcDiff: true, loaderDiff: true, loaderVersionDiff: false,
  missing: Array.from({ length: 9 }, (_, i) => ({ name: `Some Mod ${i}`, file: `m${i}.jar`, env: i ? '*' : 'client' })), different: [{ host: { name: 'Sodium', file: 'sodium.jar' }, mine: { file: 'sodium-old.jar' } }], extra: [{ file: 'x.jar', name: 'X', clientOnly: false }], ok: false };
const GUEST_ERR = { role: 'guest', phase: 'error', index: 3, code: 'U/YNZE-U61D-2206-HXRG', members: [], serverPort: 0, localPort: 0, address: '', error: { kind: 'unreachable', message: '找到了房主，但连不上：两边的网络都比较严格', detail: '', logs: Array.from({ length: 40 }, (_, i) => `2026-11-27T10:00:${String(i).padStart(2, '0')} WARN easytier::connector: a very long log line that should wrap instead of stretching the card ${'x'.repeat(80)}`) }, net: null, motd: '', versionId: '', hostProfile: null, protocols: [], warnings: [] };

// 权限测试用的服务端：Paper，装了 LuckPerms、Essentials（只有 plugin.yml），第一次开好过、还没做第一次的设置，服主 Steve
let dataDir = '';
async function makePermServer(data) {
  const dir = path.join(data, 'servers', '权限服');
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'aurora-server.json'), JSON.stringify({ name: '权限服', type: 'paper', mc: '1.21.1', launch: { jar: 'server.jar' }, createdAt: Date.now(), memory: { auto: true }, owner: 'Steve', everReady: true }));
  fs.writeFileSync(path.join(dir, 'server.properties'), 'server-port=25580\nonline-mode=false\nmotd=x\n');
  fs.writeFileSync(path.join(dir, 'eula.txt'), 'eula=true\n');
  const { ZipWriter } = require(path.join(__dirname, '..', '..', 'src', 'main', 'engine', 'zip.js'));
  for (const [f, yml] of [['LuckPerms.jar', 'name: LuckPerms\nversion: 5.5\nmain: x.M\n'], ['EssentialsX.jar', 'name: Essentials\nversion: 2.21\nmain: x.M\n'], ['BlueMap.jar', 'name: BlueMap\nversion: 5.4\nmain: x.M\n']]) {
    const z = await ZipWriter.create(path.join(dir, 'plugins', f));
    await z.addBuffer('plugin.yml', Buffer.from(yml, 'utf8'));
    await z.close();
  }
  fs.mkdirSync(path.join(dir, 'plugins', 'bluemap'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugins', 'bluemap', 'core.conf'), 'accept-download: false\n', 'utf8');
}

function prepare({ data }) {
  dataDir = data;
  // 一个假的服务端：没同意 EULA、从 Plain 来
  const dir = path.join(data, 'servers', '测试服');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'aurora-server.json'), JSON.stringify({ name: '测试服', type: 'fabric', mc: '1.21.1', loader: '0.16.9', launch: { jar: 'fabric-server-launch.jar' }, fromProfile: 'Plain', createdAt: Date.now(), memory: { max: 2048 } }));
  fs.writeFileSync(path.join(dir, 'server.properties'), 'server-port=25565\nonline-mode=false\nmotd=测试服 · Aurora\nmax-players=20\ndifficulty=easy\n');
  const dir2 = path.join(data, 'servers', 'Hybrid Server With A Rather Long Name');
  fs.mkdirSync(dir2, { recursive: true });
  fs.writeFileSync(path.join(dir2, 'aurora-server.json'), JSON.stringify({ name: 'x', type: 'mohist', mc: '1.20.1', launch: { jar: 'server.jar' }, createdAt: 1, memory: { max: 4096 } }));
  fs.writeFileSync(path.join(dir2, 'eula.txt'), 'eula=true\n');
  fs.writeFileSync(path.join(dir2, 'server.properties'), 'server-port=25570\nonline-mode=false\nmotd=Hybrid\n');
  // 管理员、封禁列表和一个插件（插件页、插件命令、玩家菜单用）
  fs.writeFileSync(path.join(dir2, 'ops.json'), JSON.stringify([{ uuid: 'u1', name: 'Steve', level: 4, bypassesPlayerLimit: false }]));
  fs.writeFileSync(path.join(dir2, 'banned-players.json'), JSON.stringify([{ uuid: 'u2', name: 'Griefer_With_Long_Name', created: '2026-11-28 12:00:00 +0800', source: 'Server', expires: 'forever', reason: '炸了别人的房子'.repeat(4) }]));
  fs.writeFileSync(path.join(dir2, 'banned-ips.json'), JSON.stringify([{ ip: '10.0.0.8', created: '2026-11-28 12:00:00 +0800', source: 'Server', expires: 'forever', reason: 'Banned by an operator.' }]));
  fs.mkdirSync(path.join(dir2, 'plugins'), { recursive: true });
  fs.copyFileSync(PLUGIN_JAR, path.join(dir2, 'plugins', 'HomeTools.jar'));
}

// 插件 jar：只有一个 plugin.yml（开测前用启动器自己的 zip 写一份，prepare 里复制）
const PLUGIN_JAR = path.join(require('./editions').BASE, 'mp-ui-plugin.jar');
async function makePluginJar() {
  const { ZipWriter } = require(path.join(__dirname, '..', '..', 'src', 'main', 'engine', 'zip.js'));
  const yml = ['name: HomeTools', 'version: 1.4.2', 'author: Steve', 'website: https://example.org/hometools', `description: ${'Set homes and teleport back to them. '.repeat(6)}`,
    'commands:', '  home:', '    description: Teleport home', '    usage: /<command> [name]', '  sethome:', '    description: Save this spot', '  homes:', '    description: List homes', ''].join('\n');
  fs.mkdirSync(path.dirname(PLUGIN_JAR), { recursive: true });
  const z = await ZipWriter.create(PLUGIN_JAR);
  await z.addBuffer('plugin.yml', Buffer.from(yml, 'utf8'));
  await z.close();
}

(async () => {
  await makePluginJar();
  let n = 0;
  for (const [name, cfg] of QUICK ? LOOKS.filter(([x]) => x === '极光-深' || x === '像素-浅') : LOOKS) {
    const a = await start(`mp-ui-${n++}`, { prepare, config: (game) => ({ ...BASE_CONFIG(game), migrateAsk: false, ...cfg }) });
    if (a.startError) { check('外观', `${name}：能打开`, false, a.startError); continue; }
    try {
      await ready(a.ev);
      { const lk = await lookShown(a, cfg); check('外观', `${name}：外观真的换上了`, !lk, lk); }
      await a.ev("document.querySelectorAll('.modal-back').forEach((m) => m.remove()); document.querySelectorAll('.toast').forEach((t) => t.remove()); A.go('multiplayer'); 1");
      await calm(a.ev);
      const shot = async (tag) => { const r = await a.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, `${name}-${tag}.png`), Buffer.from(r.data, 'base64')); };

      // ── 还没进房间 ──
      const idle = await a.ev(LAYOUT('#page-multiplayer'));
      check('联机', `${name}：还没进房间——不溢出、按钮都有名字、控件在卡片里`, !idle.length, idle);
      await shot('空闲');
      const hint = await a.ev(`(async () => {
        const inp = document.querySelector('#page-multiplayer .p2p-code-input'); const out = {};
        for (const [k, v] of [['o', 'U/YNZE-U61D-22O6-HXRG'], ['len', 'U/YNZE-U61D'], ['sum', 'U/YNZE-U61D-2206-HXRH'], ['ok', 'ynze-u61d-2206-hxrg']]) {
          inp.value = v; inp.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 600));
          out[k] = document.querySelector('#page-multiplayer .p2p-hint').innerText;
        }
        return out;
      })()`, 20000);
      check('联机', `${name}：房间码边打边提示（字母 O / 长度 / 抄错 / 没问题）`, /1 和 0|1 and 0/i.test(hint.o) && /16/.test(hint.len) && /抄错|typo|wrong/i.test(hint.sum) && /没问题|fine|valid|OK/i.test(hint.ok), hint);

      // ── 房主 ──
      await a.ev(`A.pages.multiplayer.preview(${JSON.stringify(HOST_STATE)}); 1`); await calm(a.ev);
      const h1 = await a.ev(`(() => ({ lay: ${LAYOUT('#page-multiplayer')}, code: (document.querySelector('#page-multiplayer .p2p-code') || {}).innerText, manual: !!document.querySelector('#page-multiplayer .p2p-manual'), warn: document.querySelector('#page-multiplayer .p2p-alert') ? document.querySelector('#page-multiplayer .p2p-alert').innerText : '' }))()`);
      check('联机', `${name}：房主等开局域网——房间码、手动填端口、警告都在，不溢出`, !h1.lay.length && h1.code === 'U/YNZE-U61D-2206-HXRG' && h1.manual && /测试用的警告/.test(h1.warn), h1);
      await shot('房主-等游戏');
      await a.ev(`A.pages.multiplayer.preview(${JSON.stringify(HOST_OK)}); 1`); await calm(a.ev);
      const h2 = await a.ev(`(() => ({ lay: ${LAYOUT('#page-multiplayer')}, members: document.querySelectorAll('#page-multiplayer .p2p-member').length, status: document.querySelector('#page-multiplayer .p2p-status').innerText }))()`);
      check('联机', `${name}：房间开好了——两个人、长名字不撑破、状态写着端口`, !h2.lay.length && h2.members === 2 && /51234/.test(h2.status), h2);
      await shot('房主-开好');

      // ── 来加入的人 ──
      await a.ev(`A.pages.multiplayer.preview(${JSON.stringify(GUEST_OK)}, { joinVersion: 'Plain', diff: ${JSON.stringify(DIFF)} }); 1`); await calm(a.ev);
      const g1 = await a.ev(`(() => ({ lay: ${LAYOUT('#page-multiplayer')}, text: document.querySelector('#page-multiplayer .p2p-room').innerText }))()`);
      check('联机', `${name}：连上了——地址、启动按钮、和房主配置的差别（版本、加载器、缺的 Mod）`, !g1.lay.length && /127\.0\.0\.1:51234/.test(g1.text) && /1\.21\.1/.test(g1.text) && /1\.20\.1/.test(g1.text), g1);
      await shot('加入-连上');
      // 一直打不了洞：提示防火墙；直连了就不提示
      const fwText = `[...document.querySelectorAll('#page-multiplayer .p2p-small')].some((e) => /easytier-core/.test(e.textContent))`;
      const fwOff = await a.ev(fwText);
      await a.ev(`A.pages.multiplayer.preview(${JSON.stringify({ ...GUEST_OK, net: { nodes: 2, direct: false } })}, { joinVersion: 'Plain', diff: ${JSON.stringify(DIFF)} }); 1`); await calm(a.ev);
      const fwOn = await a.ev(`(() => ({ on: ${fwText}, lay: ${LAYOUT('#page-multiplayer')} }))()`);
      check('联机', `${name}：还在打洞时提示防火墙要选「允许」，直连了不提示`, !fwOff && fwOn.on && !fwOn.lay.length, { fwOff, fwOn });
      await a.ev(`A.pages.multiplayer.preview(${JSON.stringify(GUEST_OK)}, { joinVersion: 'Plain', diff: ${JSON.stringify(DIFF)} }); 1`); await calm(a.ev);
      const modal = await a.ev(`(async () => {
        A.pages.multiplayer.mismatch(${JSON.stringify(DIFF)});
        await new Promise((r) => setTimeout(r, 400));
        const m = document.querySelector('.modal');
        const ch = [...m.querySelectorAll('.choice')];
        const r = { n: ch.length, disabled: ch.map((c) => c.disabled), titles: ch.map((c) => c.querySelector('.ch-title').innerText), over: m.scrollWidth > m.clientWidth + 1 };
        A.closeTopModal();
        return r;
      })()`);
      check('联机', `${name}：配置不一样的三选一——三个选项，版本不同时「补装」是灰的`, modal.n === 3 && modal.disabled[1] === true && modal.disabled[0] === false && modal.disabled[2] === false && !modal.over, modal);
      await a.ev(`A.pages.multiplayer.preview(${JSON.stringify(GUEST_ERR)}); 1`); await calm(a.ev);
      const g2 = await a.ev(`(() => ({ lay: ${LAYOUT('#page-multiplayer')}, err: document.querySelector('#page-multiplayer .p2p-error').innerText.slice(0, 200), logs: !!document.querySelector('#page-multiplayer .p2p-logs') }))()`);
      check('联机', `${name}：没能加入——原因、办法、日志可以展开，长日志不撑破`, !g2.lay.length && /连不上/.test(g2.err) && g2.logs, g2);
      await shot('加入-出错');
      await a.ev(`A.pages.multiplayer.preview({ role: 'idle', phase: 'idle', index: 0, members: [], warnings: [] }); 1`);

      // ── 服务端（单独一页） ──
      await a.ev("A.go('servers'); 1"); await calm(a.ev);
      await a.ev('A.serverUi.refresh()', 15000); await calm(a.ev);
      const s0 = await a.ev(`(() => ({ nav: [...document.querySelectorAll('#nav .nav-item')].some((b) => /服务端|Servers/.test(b.textContent + (b.getAttribute('aria-label') || ''))), mpNoTab: !/我的服务端|My servers/.test(document.querySelector('#page-multiplayer').innerText) }))()`);
      check('服务端', `${name}：侧边栏有「服务端」，联机页不再有「我的服务端」标签`, s0.nav && s0.mpNoTab, s0);
      const s1 = await a.ev(`(async () => {
        const p = document.querySelector('#page-servers');
        const headBtns = [...p.querySelectorAll('.srv-head button')];
        const headBtn = headBtns.some((b) => /打开文件夹|Open folder/.test(b.innerText));
        const headPlugBtn = headBtns.some((b) => /插件管理|Plugin/.test(b.innerText));
        const cards = [...p.querySelectorAll('.srv-card')];
        const cardBtns = cards.map((c) => c.querySelector('button[aria-label*="打开文件夹"], button[aria-label*="Open folder"]')).filter(Boolean);
        if (cardBtns[0]) { cardBtns[0].click(); await new Promise((r) => setTimeout(r, 150)); }
        const stayedOnList = !p.querySelector('.srv-detail');
        return { lay: ${LAYOUT('#page-servers')}, cards: cards.length, headBtn, headPlugBtn, cardBtns: cardBtns.length, stayedOnList, hybrid: cards.some((c) => /混合端|Hybrid/i.test(c.innerText)) };
      })()`);
      check('服务端', `${name}：列表——两张卡片、混合端有标记、顶部和卡片都有「打开文件夹」且有「插件管理」、点卡片图标不进详情、不溢出`, !s1.lay.length && s1.cards === 2 && s1.headBtn && s1.headPlugBtn && s1.cardBtns === 2 && s1.stayedOnList && s1.hybrid, s1);
      await shot('服务端-列表');
      // 新建向导（Plain 是原版配置：原版 / Paper / Purpur）
      const wz = await a.ev(`(async () => {
        A.serverUi.createWizard({ profile: 'Plain' }); await new Promise((r) => setTimeout(r, 700));
        const m = document.querySelector('.modal'); if (!m) return { err: '没打开' };
        const r = { choices: [...m.querySelectorAll('.choice .ch-title')].filter((x) => !x.closest('details:not([open])')).map((x) => x.innerText.trim()), over: m.scrollWidth > m.clientWidth + 1, startAfter: !!m.querySelector('input[type=checkbox]'), text: m.innerText.slice(0, 200) };
        A.closeTopModal(); await new Promise((r2) => setTimeout(r2, 250));
        return r;
      })()`, 15000);
      check('服务端', `${name}：新建向导——按原版配置给原版 / Paper / Purpur、有「建好后直接开服」、不溢出`, !wz.err && wz.choices.length === 3 && wz.startAfter && !wz.over, wz);
      // 装了 Mod 的配置：还能转成不带 Mod 的插件服、保留 Mod 的混合端；内存是「自动」+ 滑动条
      const wz2 = await a.ev(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        A.state.installed.push({ id: 'FabProf', mcVersion: '1.21.1', loader: { type: 'fabric', version: '0.16.9' } });
        try {
          A.serverUi.createWizard({ profile: 'FabProf' }); await wait(900);
          const m = document.querySelector('.modal'); if (!m) return { err: '没打开' };
          const visChoices = [...m.querySelectorAll('.choice')].filter((c) => !c.closest('details:not([open])'));
          const out = { choices: visChoices.map((x) => x.querySelector('.ch-title').innerText.trim()), descs: visChoices.map((x) => x.innerText.replace(/\\s+/g, ' ')), steps: m.querySelectorAll('.msteps li').length };
          const nameIn = m.querySelector('input[aria-label="服务端名字"], input[aria-label="Server name"]');
          out.name1 = nameIn && nameIn.value;
          const range = m.querySelector('.srv-mem input[type=range]');
          const auto = m.querySelector('.srv-mem input[type=checkbox]');
          out.mem = { range: !!range, disabledWhenAuto: !!(range && range.disabled), auto: !!(auto && auto.checked), max: range && Number(range.max) };
          [...m.querySelectorAll('.choice')].find((c) => /Paper/.test(c.innerText)).click(); await wait(300);
          out.pluginNote = /转成不带 Mod|mod-free/i.test(m.innerText);
          m.querySelector('.srv-mem input[type=checkbox]').click(); await wait(300); // 选了类型以后重画过，要重新找
          const range2 = m.querySelector('.srv-mem input[type=range]');
          out.mem.enabledAfterUntick = !!(range2 && !range2.disabled);
          out.over = m.scrollWidth > m.clientWidth + 1;
          A.closeTopModal(); await wait(250);
          return out;
        } finally { A.state.installed = A.state.installed.filter((v) => v.id !== 'FabProf'); }
      })()`, 20000);
      check('服务端', `${name}：装了 Mod 的配置——直接到「服务端设置」（两步），Fabric、转成插件服（Paper / Purpur）、混合端都能选，选了插件服说清楚 Mod 不动`,
        !wz2.err && wz2.steps === 2 && /FabProf/.test(wz2.name1) && ['Fabric', 'Paper', 'Purpur', 'Arclight'].every((t) => wz2.choices.some((c) => c.startsWith(t))) && wz2.pluginNote && wz2.descs.some((d) => /转成不带 Mod|mod-free/i.test(d)) && !wz2.over, wz2);
      check('服务端', `${name}：最大内存——默认「自动」（滑动条是灰的），取消自动后能拉`, wz2.mem && wz2.mem.range && wz2.mem.auto && wz2.mem.disabledWhenAuto && wz2.mem.enabledAfterUntick && wz2.mem.max >= 1024, wz2.mem);
      // 从零开始：一步一步来（怎么建 → 游戏版本 → 玩法 → 服务端 → 名字和内存），每步量布局。
      // 当前选中的配置装了 Mod 时，插件服的说明也不能说「转成不带 Mod 的插件服」（以前从零开始还在看那个配置）；推荐的服务端有理由和「没收赞助」的声明
      const wz3 = await a.ev(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const oldSel = A.state.config.selectedVersion;
        A.state.installed.push({ id: 'FabProf', mcVersion: '1.21.1', loader: { type: 'fabric', version: '0.16.9' } });
        A.state.config.selectedVersion = 'FabProf';
        const out = { steps: [], bad: [] };
        const m = () => document.querySelector('.modal');
        const lay = (label) => {
          const M = m(); const R = M.getBoundingClientRect(); const b = M.querySelector('.modal-body');
          if (b.scrollWidth > b.clientWidth + 1) out.bad.push(label + '：横向溢出');
          for (const el of M.querySelectorAll('button, input, .choice, .vchip, .lcard, .badge, .no-sponsor')) { if (el.offsetParent === null) continue; const r = el.getBoundingClientRect(); if (r.right > R.right + 1 || r.left < R.left - 1) out.bad.push(label + '：伸出 ' + (el.innerText || el.className).slice(0, 20)); }
          for (const x of M.querySelectorAll('.badge, .ch-title, .vc-mc, .modal-foot button')) if (x.offsetParent !== null && x.scrollWidth > x.clientWidth + 2) out.bad.push(label + '：放不下 ' + x.innerText.slice(0, 16));
          out.steps.push(label + ' ' + [...M.querySelectorAll('.msteps li')].map((li) => (li.classList.contains('on') ? '*' : '') + li.innerText.replace(/\\s+/g, '')).join(','));
        };
        const pick = (sel, re) => { const el = [...m().querySelectorAll(sel)].find((x) => re.test(x.innerText)); if (!el) throw new Error('找不到 ' + re); el.click(); };
        const foot = (re) => pick('.modal-foot button', re);
        try {
          A.serverWizard.open(); await wait(700);
          lay('怎么建');
          out.howTiles = m().querySelectorAll('.choice').length;
          const until = async (fn, ms = 20000) => { for (let t = 0; t < ms && !fn(); t += 100) await wait(100); };
          pick('.choice', /从零开始|From scratch/);
          await until(() => m().querySelector('.vchip, input[aria-label="游戏版本"], input[aria-label="Game version"]'));
          lay('版本');
          out.versionUi = !!(m().querySelector('.vchip') || m().querySelector('input[aria-label="游戏版本"], input[aria-label="Game version"]'));
          foot(/下一步|Next/);
          await until(() => m().querySelector('.srv-wz-play') && !/正在查|Checking/.test(m().querySelector('.srv-wz-sub').innerText), 40000);
          lay('玩法');
          out.plays = m().querySelectorAll('.choice').length;
          pick('.choice', /装插件|plugins/i); await wait(200); foot(/下一步|Next/); await wait(500);
          lay('服务端');
          out.paperDesc = [...m().querySelectorAll('.choice')].map((c) => c.innerText.replace(/\\s+/g, ' ')).join(' | ');
          const extBox = m().querySelector('.srv-ext-box');
          out.hasExtBox = !!extBox && !extBox.open;
          if (extBox) {
            extBox.querySelector('summary').click(); await wait(200);
            out.extOpen = !!extBox.open;
            out.extHasSponge = /SpongeVanilla/.test(extBox.innerText);
            lay('拓展选项展开');
          }
          const rb = m().querySelector('.rec-badge');
          out.recTip = rb ? rb.getAttribute('data-tip') : '';
          out.noSponsor = !!m().querySelector('.no-sponsor');
          // 插件服多一步「插件」（测试环境不联网，插件清单拿不到）：跳过
          foot(/下一步|Next/); await wait(500);
          out.pluginStep = !!m().querySelector('.srv-plug');
          foot(/跳过|Skip/); await wait(500);
          lay('名字和内存');
          out.name = (m().querySelector('input[aria-label="服务端名字"], input[aria-label="Server name"]') || {}).value;
          out.summary = (m().querySelector('.plan-summary') || {}).innerText || '';
          out.create = [...m().querySelectorAll('.modal-foot button')].some((b) => /开始建|Create/.test(b.innerText));
          // 玩原版：没有「服务端」「插件」这两步
          foot(/上一步|Back/); await wait(300); foot(/上一步|Back/); await wait(300); foot(/上一步|Back/); await wait(300);
          pick('.choice', /^\\s*(原版|Vanilla)/); await wait(200); foot(/下一步|Next/); await wait(500);
          out.vanillaSteps = m().querySelectorAll('.msteps li').length;
          A.closeTopModal(); await wait(250);
        } catch (e) { out.err = e.message; while (A.closeTopModal()) { /* 关掉 */ } } finally {
          A.state.installed = A.state.installed.filter((v) => v.id !== 'FabProf'); A.state.config.selectedVersion = oldSel;
        }
        return out;
      })()`, 90000);
      check('服务端', `${name}：从零开始——插件服六步（原版四步），每步不溢出、按钮放得下；默认名不用配置名`,
        !wz3.err && !wz3.bad.length && wz3.howTiles === 2 && wz3.versionUi && wz3.plays === 4 && wz3.steps.length === 6 && wz3.hasExtBox && wz3.extOpen && wz3.extHasSponge && wz3.pluginStep && wz3.vanillaSteps === 4 && wz3.create && wz3.name && !/FabProf/.test(wz3.name), wz3);
      check('服务端', `${name}：从零开始的插件服——说明不说「转成不带 Mod 的插件服」（选中的配置装了 Mod 也一样），最后一步写清楚能不能装插件 / Mod`,
        !wz3.err && /Paper/.test(wz3.paperDesc || '') && !/转成|convert/i.test(wz3.paperDesc || '') && /插件|plugin/i.test(wz3.summary || '') && /Mod/.test(wz3.summary || ''), { desc: wz3.paperDesc, summary: wz3.summary });
      check('服务端', `${name}：推荐的服务端——「推荐」停上去有理由，底下一行「没收赞助」的声明`, /为什么|Why/i.test(wz3.recTip || '') && wz3.noSponsor, { tip: wz3.recTip, noSponsor: wz3.noSponsor });
      // 选插件这一步（测试环境不联网：直接给一份推荐清单）：分类卡片、清单、前置自动加、功能重复标出来、要自己下载的提示、推荐理由和没收赞助；
      // 带着选好的插件走到最后一步，摘要里有插件个数；「跳过」以后不带插件
      const plug = await a.ev(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const until = async (fn, ms = 15000) => { for (let t = 0; t < ms && !fn(); t += 100) await wait(100); };
        const cats = [{ id: 'base', ico: 'shield', name: '基础管理', desc: '权限分组、常用命令' }, { id: 'build', ico: 'wrench', name: '建筑工具', desc: '创世神' }, { id: 'claim', ico: 'lock', name: '领地保护', desc: '圈地' }];
        const P = (id, zh, name, cat, extra = {}) => ({ id, zh, name, cat, desc: zh + '的说明，' + 'x'.repeat(extra.long ? 120 : 6), why: '测试用的推荐理由', on: true, res: { source: 'modrinth', version: '1.0.0', page: 'https://example.org/' + id }, ...extra });
        const test = { cats, slots: { perm: { name: '权限管理方案（多选一）' } }, failed: [], items: [
          P('luckperms', '权限管理', 'LuckPerms', 'base', { slot: 'perm' }),
          P('groupmanager', 'GroupManager 权限组', 'GroupManager', 'base', { slot: 'perm', on: false }),
          P('essentialsx', '基础命令合集', 'EssentialsX', 'base', { res: { source: 'spigot', manual: true, page: 'https://example.org/ess' } }),
          P('huskhomes', '家和传送', 'HuskHomes', 'base', { on: false, conflicts: ['essentialsx'] }),
          P('worldedit', '创世神', 'WorldEdit_With_A_Really_Long_Plugin_Name_That_Should_Not_Overflow', 'build', { long: true }),
          P('worldguard', '区域保护', 'WorldGuard', 'claim', { on: false, needs: ['worldedit'] }),
          P('vaultunlocked', '经济接口（前置）', 'VaultUnlocked', 'base', { lib: true, on: false }),
          P('quickshop', '箱子商店', 'QuickShop', 'claim', { needs: ['vaultunlocked'] }),
        ], browseHits: [
          { source: 'modrinth', key: 'luckperms', name: 'LuckPerms', summary: 'Permission plugin', downloads: 999999 },
        ] };
        const out = { bad: [] };
        const m = () => document.querySelector('.modal');
        try {
          A.serverWizard.open({ testPlugins: test }); await wait(600);
          const pick = (sel, re) => { const el = [...m().querySelectorAll(sel)].find((x) => re.test(x.innerText)); if (!el) throw new Error('找不到 ' + re); el.click(); };
          const foot = (re) => pick('.modal-foot button', re);
          pick('.choice', /从零开始|From scratch/);
          await until(() => m().querySelector('.vchip, input[aria-label="游戏版本"], input[aria-label="Game version"]'));
          // 测试环境没网：版本列表拿不到时是手填的框，填一个
          const vin = m().querySelector('input[aria-label="游戏版本"], input[aria-label="Game version"]');
          if (vin) { out.prefill = vin.value; vin.value = '1.21.1'; vin.dispatchEvent(new Event('input', { bubbles: true })); }
          foot(/下一步|Next/); await until(() => m().querySelector('.srv-wz-play') && !/正在查|Checking/.test(m().querySelector('.srv-wz-sub').innerText), 40000);
          pick('.choice', /装插件|plugins/i); await wait(200); foot(/下一步|Next/); await wait(400);
          foot(/下一步|Next/); await until(() => m().querySelector('.srv-plug-cats'));
          out.steps = [...m().querySelectorAll('.msteps li')].map((li) => li.innerText.replace(/\\s+/g, ''));
          const M = m(); const R = M.getBoundingClientRect(); const b = M.querySelector('.modal-body');
          if (b.scrollWidth > b.clientWidth + 1) out.bad.push('横向溢出');
          for (const el of M.querySelectorAll('button, input, .choice, .plan-row, .badge')) { if (el.offsetParent === null) continue; const r = el.getBoundingClientRect(); if (r.right > R.right + 1) out.bad.push('伸出 ' + (el.innerText || el.className).slice(0, 20)); }
          out.cats = M.querySelectorAll('.srv-plug-cats .choice').length;
          out.rows = M.querySelectorAll('.plan-row').length;
          out.deps = [...M.querySelectorAll('.plan-group')].some((g) => /前置|dependenc/i.test(g.innerText) && /VaultUnlocked/.test(g.innerText));
          out.manual = /自己下载|download it yourself/i.test(M.innerText);
          out.recTip = (M.querySelector('.plan-row .rec-badge') || { getAttribute: () => '' }).getAttribute('data-tip');
          out.noSponsor = !!M.querySelector('.no-sponsor');
          // 切换同类权限插件（LuckPerms -> GroupManager）与浏览搜索页签
          out.slotTitleBefore = (m().querySelector('.srv-plug-slot-row .pr-title') || {}).innerText || '';
          const slotBtn = m().querySelector('.srv-plug-slot-row .select-btn');
          if (slotBtn) {
            slotBtn.click(); await wait(200);
            const gmOpt = [...document.querySelectorAll('.menu .menu-item')].find((x) => /GroupManager/.test(x.innerText));
            if (gmOpt) { gmOpt.click(); await wait(200); }
          }
          out.slotTitleAfter = (m().querySelector('.srv-plug-slot-row .pr-title') || {}).innerText || '';
          out.gmSwitched = /GroupManager/.test((m().querySelector('.srv-plug-slot-row .select-btn') || {}).innerText || '')
            && /LuckPerms/.test(out.slotTitleBefore) && /GroupManager/.test(out.slotTitleAfter);
          const brBtn = [...m().querySelectorAll('.srv-plug-topbar .seg button')].find((x) => /浏览热门|Browse/i.test(x.innerText));
          if (brBtn) { brBtn.click(); await wait(300); }
          out.hasBrowseBar = !!m().querySelector('.srv-plug-browse-bar');
          const recBtn = [...m().querySelectorAll('.srv-plug-topbar .seg button')].find((x) => /按功能推荐|Recommended/i.test(x.innerText));
          if (recBtn) { recBtn.click(); await wait(200); }
          // 勾上和 EssentialsX 功能重复的 HuskHomes：标出来并弹出兼容提醒横幅
          const hh = [...m().querySelectorAll('.plan-row')].find((r) => /HuskHomes/.test(r.innerText)); hh.querySelector('input').click(); await wait(200);
          out.clash = /功能重复|Duplicate/i.test([...m().querySelectorAll('.plan-row')].find((r) => /HuskHomes/.test(r.innerText)).innerText) && !!m().querySelector('.srv-plug-warn');
          foot(/下一步|Next/); await wait(500);
          out.summary = (m().querySelector('.plan-summary') || {}).innerText || '';
          // 回去点「跳过」：最后一步插件是 0 个
          foot(/上一步|Back/); await until(() => m().querySelector('.srv-plug-cats'));
          foot(/跳过|Skip/); await wait(500);
          out.summarySkip = (m().querySelector('.plan-summary') || {}).innerText || '';
          A.closeTopModal(); await wait(250);
        } catch (e) { out.err = e.message; while (A.closeTopModal()) { /* 关掉 */ } }
        return out;
      })()`, 90000);
      check('服务端', `${name}：选插件——插件服多一步「插件」，分类卡片/同类切换/浏览模式不溢出，前置自动加、要自己下载的有提示、推荐有理由和没收赞助的声明`,
        !plug.err && !plug.bad.length && plug.steps && plug.steps.length === 6 && plug.cats === 3 && plug.rows >= 5 && plug.deps && plug.manual && plug.gmSwitched && plug.hasBrowseBar && /为什么|Why/i.test(plug.recTip || '') && plug.noSponsor, plug);
      // 按游戏配置生成选了插件服：「服务端设置」后面接上「插件」，最后一步是「开始建」
      const plugP = await a.ev(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const test = { cats: [{ id: 'base', ico: 'shield', name: '基础管理', desc: 'x' }], failed: [], items: [{ id: 'luckperms', zh: '权限管理', name: 'LuckPerms', cat: 'base', desc: 'x', why: 'y', on: true, res: { source: 'modrinth', version: '1' } }] };
        const out = {};
        try {
          A.serverWizard.open({ profile: 'Plain', testPlugins: test }); await wait(900);
          const m = document.querySelector('.modal');
          [...m.querySelectorAll('.choice')].find((c) => /Paper/.test(c.innerText)).click(); await wait(300);
          out.steps1 = m.querySelectorAll('.msteps li').length;
          out.foot1 = [...m.querySelectorAll('.modal-foot button')].map((b) => b.innerText.trim());
          [...m.querySelectorAll('.modal-foot button')].find((b) => /下一步|Next/.test(b.innerText)).click(); await wait(500);
          out.plug = !!m.querySelector('.srv-plug-cats');
          out.foot2 = [...m.querySelectorAll('.modal-foot button')].map((b) => b.innerText.trim());
          A.closeTopModal(); await wait(250);
        } catch (e) { out.err = e.message; while (A.closeTopModal()) { /* 关掉 */ } }
        return out;
      })()`, 30000);
      check('服务端', `${name}：按游戏配置生成选了插件服——后面接上「插件」（三步），最后是「跳过」和「开始建」`,
        !plugP.err && plugP.steps1 === 3 && plugP.foot1.some((x) => /下一步|Next/.test(x)) && plugP.plug && plugP.foot2.some((x) => /跳过|Skip/.test(x)) && plugP.foot2.some((x) => /开始建|Create/.test(x)), plugP);
      // Mod 配置器建服务端（测试环境不联网：放开配置器页、给一份版本列表和算好的清单）：
      // 新建服务端选「装 Mod」→ 带着版本和加载器进配置器，预选「服务端」；第 1 步「要建什么」三张卡、玩法最后一张「全部自己挑」直接进第 2 步；
      // 第 3 步只建服务端：没有「安装位置」，有服务端名字，按钮是「建服务端并试开一次」；两个都建：能选服务端类型，选插件服提醒会丢 Mod；第 4 步试开失败时说原因、给排查
      const pl = await a.ev(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const until = async (fn, ms = 15000) => { for (let t = 0; t < ms && !fn(); t += 100) await wait(100); };
        const allows0 = A.offline.allows; const man0 = A.state.manifest;
        A.offline.allows = () => true;
        A.state.manifest = man0 || { latest: { release: '1.21.1' }, versions: [{ id: '1.21.1', type: 'release', releaseTime: '2024-08-08T00:00:00Z' }, { id: '1.20.1', type: 'release', releaseTime: '2023-06-12T00:00:00Z' }] };
        const out = { bad: [] };
        const p = () => document.querySelector('#page-planner');
        const lay = (label) => {
          const P0 = p(); const R = P0.getBoundingClientRect();
          if (P0.scrollWidth > P0.clientWidth + 1) out.bad.push(label + '：横向溢出');
          for (const el of P0.querySelectorAll('button, input, .choice, .style-card, .vchip, .lcard, .badge')) { if (el.offsetParent === null) continue; const r = el.getBoundingClientRect(); if (r.right > R.right + 1) out.bad.push(label + '：伸出 ' + (el.innerText || el.className).slice(0, 20)); }
        };
        try {
          // 新建服务端 → 从零开始 → 装 Mod → 去挑 Mod
          A.serverWizard.open(); await wait(700);
          const m = () => document.querySelector('.modal');
          const pick = (sel, re) => { const el = [...m().querySelectorAll(sel)].find((x) => re.test(x.innerText)); if (!el) throw new Error('找不到 ' + re); el.click(); };
          pick('.choice', /从零开始|From scratch/);
          await until(() => m().querySelector('.vchip, input[aria-label="游戏版本"], input[aria-label="Game version"]'));
          const vin = m().querySelector('input[aria-label="游戏版本"], input[aria-label="Game version"]');
          if (vin) { vin.value = '1.21.1'; vin.dispatchEvent(new Event('input', { bubbles: true })); } else pick('.vchip', /1\\.21\\.1/);
          pick('.modal-foot button', /下一步|Next/);
          await until(() => m().querySelector('.srv-wz-play') && !/正在查|Checking/.test(m().querySelector('.srv-wz-sub').innerText), 40000);
          pick('.choice', /装 Mod|Mods/); await wait(200); pick('.modal-foot button', /下一步|Next/); await wait(500);
          out.modSteps = [...m().querySelectorAll('.msteps li')].map((li) => li.innerText.replace(/\\s+/g, '')).join(',');
          out.goBtn = [...m().querySelectorAll('.modal-foot button')].some((b) => /去挑 Mod|Pick mods/.test(b.innerText));
          pick('.modal-foot button', /去挑 Mod|Pick mods/);
          // 配置器第一次打开时先画默认的方案，读完玩法再换成带来的（版本、加载器、服务端）
          await until(() => p() && p().querySelector('.pl-targets') && A.plannerKit.P.plan.target === 'server');
          await wait(200);
          const K = A.plannerKit;
          out.preset = { target: K.P.plan.target, mc: K.P.plan.mc, loader: K.P.plan.loader, styles: K.P.plan.styles.length };
          out.targets = [...p().querySelectorAll('.pl-targets .choice')].map((c) => c.classList.contains('on'));
          out.pickSelf = !!p().querySelector('.style-card.pick-self');
          lay('第 1 步');
          // 全部自己挑：直接进第 2 步
          p().querySelector('.style-card.pick-self').click(); await wait(500);
          out.afterPickSelf = { step: K.P.step, styles: K.P.plan.styles.length };
          await until(() => !K.P.resolving, 20000);
          // 第 3 步：只建服务端
          K.P.plan.items = [{ projectId: 'P1', slug: 'fabric-api', title: 'Fabric API', selected: true, source: 'custom' }];
          K.P.resolved = { totals: { count: 1, deps: 0, size: 1048576, errors: 0 }, items: [], conflicts: [] };
          K.goStep(3); await wait(400);
          out.s3 = { name: !!p().querySelector('input[aria-label="服务端名字"], input[aria-label="Server name"]'), noTarget: !/安装位置|Install to/.test(p().innerText), btns: [...p().querySelectorAll('.pl-foot button')].map((b) => b.innerText.trim()) };
          lay('第 3 步（服务端）');
          // 两个都建：能选服务端类型，选 Paper 提醒会丢 Mod
          K.P.plan.target = 'both'; K.goStep(3); await wait(400);
          out.both = { types: p().querySelectorAll('.pl-srv-types .choice').length, first: (p().querySelector('.pl-srv-types .choice') || {}).innerText, target: /安装位置|Install location/.test(p().innerText) };
          [...p().querySelectorAll('.pl-srv-types .choice')].find((c) => /Paper/.test(c.innerText)).click(); await wait(300);
          out.both.warn = /不会有这个配置的 Mod|won't have this profile's mods/i.test(p().innerText);
          lay('第 3 步（两个都建）');
          // 第 4 步：试开没成功
          K.P.plan.target = 'server'; K.P.plan.serverId = '测试服'; K.P.plan.clientOnly = ['Sodium', 'Iris Shaders'];
          K.P.serverTest = { ok: false, crash: { reasons: [{ reason: '缺前置 Mod：Fabric API' }] } };
          K.goStep(4); await wait(400);
          out.s4 = { reason: /缺前置 Mod/.test(p().innerText), client: /Sodium/.test(p().innerText), btns: [...p().querySelectorAll('button')].map((b) => b.innerText.trim()).filter((x) => /排查|再试|去服务端|troubleshoot|again|server/i.test(x)) };
          lay('第 4 步');
          K.P.serverTest = null; K.startNew();
        } catch (e) { out.err = e.message; while (A.closeTopModal()) { /* 关掉 */ } } finally {
          A.offline.allows = allows0; A.state.manifest = man0;
          A.go('servers');
        }
        return out;
      })()`, 120000);
      check('服务端', `${name}：新建服务端选「装 Mod」——最后一步是「去挑 Mod」，进 Mod 配置器时带着版本、加载器，「要建什么」预选服务端，不预选玩法`,
        !pl.err && /挑Mod|Pickmods/i.test(pl.modSteps || '') && pl.goBtn && pl.preset && pl.preset.target === 'server' && pl.preset.mc === '1.21.1' && pl.preset.loader && pl.preset.styles === 0 && pl.targets && pl.targets.length === 3 && pl.targets[1] === true, pl);
      check('服务端', `${name}：Mod 配置器——玩法最后一张「全部自己挑」，点了直接进第 2 步；各步不溢出`, pl.pickSelf && pl.afterPickSelf && pl.afterPickSelf.step === 2 && pl.afterPickSelf.styles === 0 && !pl.bad.length, { pickSelf: pl.pickSelf, after: pl.afterPickSelf, bad: pl.bad });
      check('服务端', `${name}：Mod 配置器只建服务端——第 3 步有服务端名字、没有「安装位置」，按钮是建服务端；两个都建能选服务端类型，选插件服提醒丢 Mod`,
        pl.s3 && pl.s3.name && pl.s3.noTarget && pl.s3.btns.some((x) => /建服务端|server/i.test(x)) && pl.both && pl.both.types >= 5 && /Mod/.test(pl.both.first || '') && pl.both.target && pl.both.warn, { s3: pl.s3, both: pl.both });
      check('服务端', `${name}：Mod 配置器第 4 步试开服务端没成功——说原因、列出没放进服务端的客户端 Mod、给排查和再试`, pl.s4 && pl.s4.reason && pl.s4.client && pl.s4.btns.length >= 2, pl.s4);
      // 新建游戏配置最后一步「同时建一个服务端」：纯净版给原版（默认）/ Paper / Purpur，没有 Mod 服；装了加载器的第一个是 Mod 服，选插件服提醒丢 Mod
      const sb = await a.ev(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const out = {};
        const types = (el) => [...el.querySelectorAll('.srv-block-types .choice .ch-title')].map((x) => x.innerText.trim());
        const v = A.serverWizard.serverBlock(() => 'vanilla'); document.body.append(v.el);
        v.el.querySelector('input[type=checkbox]').click(); await wait(100);
        out.vanilla = types(v.el); out.vanillaGet = v.get();
        v.el.remove();
        let k = 'fabric';
        const f = A.serverWizard.serverBlock(() => k); document.body.append(f.el);
        f.el.querySelector('input[type=checkbox]').click(); await wait(100);
        out.mod = types(f.el);
        [...f.el.querySelectorAll('.srv-block-types .choice')].find((c) => /Paper/.test(c.innerText)).click(); await wait(100);
        out.modWarn = /不会有这个配置的 Mod|won't have this profile's mods/i.test(f.el.innerText); out.modGet = f.get();
        k = null; f.refresh(); out.hiddenWhenNoKind = f.el.hidden && f.get() === null;
        f.el.remove();
        // 太老的版本：Alpha 没有服务端（不给勾、说明用自己的 jar）；Forge 1.5.2 没有 Forge 服和插件服只剩原版；Forge 1.6.4 有 Forge 服和原版
        const al = A.serverWizard.serverBlock(() => 'vanilla', { mcOf: () => 'a1.2.6' }); document.body.append(al.el);
        out.alphaNote = /自己的 jar|Your own jar/.test(al.el.innerText) && !al.el.querySelector('input[type=checkbox]') && al.get() === null; al.el.remove();
        const of = A.serverWizard.serverBlock(() => 'forge', { mcOf: () => '1.5.2' }); document.body.append(of.el);
        of.el.querySelector('input[type=checkbox]').click(); await wait(100);
        out.oldForge = types(of.el); out.oldForgeGet = of.get(); of.el.remove();
        const f16 = A.serverWizard.serverBlock(() => 'forge', { mcOf: () => '1.6.4' }); document.body.append(f16.el);
        f16.el.querySelector('input[type=checkbox]').click(); await wait(100);
        out.forge16 = types(f16.el); out.forge16Get = f16.get(); f16.el.remove();
        return out;
      })()`, 15000);
      check('服务端', `${name}：「同时建一个服务端」遇到太老的版本——Alpha 不给勾；Forge 1.5.2 只剩原版；Forge 1.6.4 给 Forge 服和原版`,
        sb.alphaNote && sb.oldForge && sb.oldForge.length === 1 && /原版|vanilla/i.test(sb.oldForge[0]) && sb.oldForgeGet && sb.oldForgeGet.type === 'vanilla'
        && sb.forge16 && sb.forge16.length === 2 && /Mod/.test(sb.forge16[0]) && sb.forge16Get && sb.forge16Get.type === 'forge',
        { alpha: sb.alphaNote, oldForge: sb.oldForge, forge16: sb.forge16, get: sb.forge16Get });
      check('服务端', `${name}：新建游戏配置「同时建一个服务端」——纯净版只有原版（默认）、Paper、Purpur；装了 Fabric 的第一个是 Mod 服，选 Paper 提醒丢 Mod；不能建服务端的加载器不显示`,
        sb.vanilla && sb.vanilla.length === 3 && /原版|vanilla/i.test(sb.vanilla[0]) && !sb.vanilla.some((x) => /Mod/.test(x)) && sb.vanillaGet && sb.vanillaGet.type === 'vanilla'
        && sb.mod && /Mod/.test(sb.mod[0]) && sb.mod.length >= 5 && sb.modWarn && sb.modGet && sb.modGet.type === 'paper' && sb.hiddenWhenNoKind, sb);
      // 怀旧版本（测试环境不联网：各种服务端都当能用）：插件服里有 Spigot（标「要编译」，选了说清楚要在本机编译）、CraftBukkit、Poseidon、「自己的 jar」（选了出现选文件）；
      // 原版选 1.2.4：内部版最后一步说明从 BetaCraft 存档下；公开版多一步「服务端」，原版是灰的、只能用自己的 jar
      const lg = await a.ev(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const until = async (fn, ms = 15000) => { for (let t = 0; t < ms && !fn(); t += 100) await wait(100); };
        const pub = A.state.info.edition === 'public';
        const out = { pub, bad: [] };
        const m = () => document.querySelector('.modal');
        const pick = (sel, re) => { const el = [...m().querySelectorAll(sel)].find((x) => re.test(x.innerText)); if (!el) throw new Error('找不到 ' + re); el.click(); };
        const lay = (label) => { const M = m(); const R = M.getBoundingClientRect(); for (const el of M.querySelectorAll('button, input, .choice, .badge')) { if (el.offsetParent === null) continue; const r = el.getBoundingClientRect(); if (r.right > R.right + 1) out.bad.push(label + '：伸出 ' + (el.innerText || el.className).slice(0, 20)); } };
        const toPlay = async (mc) => {
          A.serverWizard.open(); await wait(700);
          pick('.choice', /从零开始|From scratch/);
          await until(() => m().querySelector('.vchip, input[aria-label="游戏版本"], input[aria-label="Game version"]'));
          const vin = m().querySelector('input[aria-label="游戏版本"], input[aria-label="Game version"]');
          if (vin) { vin.value = mc; vin.dispatchEvent(new Event('input', { bubbles: true })); } else throw new Error('测试要手填版本');
          pick('.modal-foot button', /下一步|Next/);
          await until(() => m().querySelector('.srv-wz-play') && !/正在查|Checking/.test(m().querySelector('.srv-wz-sub').innerText), 40000);
        };
        try {
          await toPlay('1.8.8');
          pick('.choice', /装插件|plugins/i); await wait(200); pick('.modal-foot button', /下一步|Next/); await wait(500);
          out.plugTypes = [...m().querySelectorAll('.choice .ch-title')].map((x) => x.innerText.replace(/\\s+/g, ' ').trim());
          out.spigotBadge = [...m().querySelectorAll('.choice')].some((c) => /Spigot/.test(c.innerText) && /要编译|Compile/i.test(c.innerText));
          lay('插件服');
          pick('.choice', /自己的 jar|Your own jar/); await wait(300);
          out.jarField = /选文件|Choose file/.test(m().innerText);
          pick('.choice', /Spigot/); await wait(300);
          out.compileNote = /要在你电脑上编译|compile/i.test(m().innerText);
          A.closeTopModal(); await wait(300);
          await toPlay('1.2.4');
          pick('.choice', /^\\s*(原版|Vanilla)/); await wait(200); pick('.modal-foot button', /下一步|Next/); await wait(500);
          out.vanillaSteps = [...m().querySelectorAll('.msteps li')].map((li) => li.innerText.replace(/\\s+/g, '')).join(',');
          out.archiveNote = /BetaCraft/.test(m().innerText);
          out.vanillaDisabled = [...m().querySelectorAll('.choice')].some((c) => /原版|Vanilla/.test(c.innerText) && c.disabled);
          out.customOffered = [...m().querySelectorAll('.choice')].some((c) => /自己的 jar|Your own jar/.test(c.innerText));
          A.closeTopModal(); await wait(300);
        } catch (e) { out.err = e.message; while (A.closeTopModal()) { /* 关掉 */ } }
        return out;
      })()`, 120000);
      check('服务端', `${name}：怀旧——插件服里有 Spigot（标「要编译」、选了说清楚要本机编译）、CraftBukkit、Poseidon、「自己的 jar」（选了能选文件），不溢出`,
        !lg.err && ['Paper', 'Spigot', 'CraftBukkit', 'Poseidon'].every((t) => (lg.plugTypes || []).some((x) => x.startsWith(t))) && lg.plugTypes.some((x) => /自己的 jar|Your own jar/.test(x)) && lg.spigotBadge && lg.jarField && lg.compileNote && !lg.bad.length, lg);
      check('服务端', `${name}：怀旧——原版 1.2.4：${'内部版说明从 BetaCraft 存档下 / 公开版原版是灰的、只能用自己的 jar'}`,
        !lg.err && (lg.pub ? lg.vanillaDisabled && lg.customOffered && /服务端|Server/.test(lg.vanillaSteps) : lg.archiveNote && !/4服务端/.test(lg.vanillaSteps)), { pub: lg.pub, steps: lg.vanillaSteps, note: lg.archiveNote, disabled: lg.vanillaDisabled, custom: lg.customOffered });
      check('服务端', `${name}：版本列表拿不到时手填的框——不会先填上不像版本号的东西（配置名）`, plug.prefill === undefined || plug.prefill === '' || /^\d+\.\d+/.test(plug.prefill), { prefill: plug.prefill });
      check('服务端', `${name}：选插件——勾上功能重复的标出来；最后一步写着插件个数，「跳过」以后是 0 个`, plug.clash && /[1-9]\d*\s*(个插件|plugins)/.test(plug.summary) && /(^|\s)0\s*(个插件|plugins)/.test(plug.summarySkip), { clash: plug.clash, summary: plug.summary, skip: plug.summarySkip });
      // 对话框要滚动时（小窗口）：滚到下面再勾 / 取消「自动」内存、点服务端类型，对话框不会跳回最顶上
      await a.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 560, deviceScaleFactor: 1, mobile: false });
      await a.ev('new Promise((r) => setTimeout(r, 400))');
      const jump = await a.ev(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        A.state.installed.push({ id: 'FabProf', mcVersion: '1.21.1', loader: { type: 'fabric', version: '0.16.9' } });
        try {
          A.serverUi.createWizard({ profile: 'FabProf' }); await wait(900);
          const b = document.querySelector('.modal .modal-body');
          const out = { scrollable: b.scrollHeight - b.clientHeight };
          b.scrollTop = 1e6; await wait(100); out.before = b.scrollTop;
          document.querySelector('.modal .srv-mem input[type=checkbox]').click(); await wait(400); out.untick = b.scrollTop;
          document.querySelector('.modal .srv-mem input[type=checkbox]').click(); await wait(400); out.tick = b.scrollTop;
          const paper = [...document.querySelectorAll('.modal .choice')].find((c) => /Paper/.test(c.innerText));
          b.scrollTop = Math.max(0, paper.offsetTop - 30); await wait(100); out.beforeType = b.scrollTop;
          paper.click(); await wait(500); out.afterType = b.scrollTop;
          A.closeTopModal(); await wait(250);
          return out;
        } finally { A.state.installed = A.state.installed.filter((v) => v.id !== 'FabProf'); }
      })()`, 20000);
      await a.send('Emulation.clearDeviceMetricsOverride');
      await a.ev('new Promise((r) => setTimeout(r, 300))');
      check('服务端', `${name}：新建服务端（小窗口）——勾 / 取消「自动」内存、点服务端类型，对话框不跳回最顶上`,
        jump.scrollable > 20 && jump.before > 20 && jump.untick === jump.before && jump.tick === jump.before && jump.beforeType > 0 && Math.abs(jump.afterType - jump.beforeType) <= 1, jump);
      // 管理员和权限组：一个装了 LuckPerms、Essentials 的 Paper 服（第一次开好过，还没做第一次的设置）——
      // 详情顶上有「第一次开起来了」的卡片（设管理员、一键设好权限组、以后再说）；一键设好权限组：选生存服 → 四组，把 Alex 加进协管 → 应用（关着：下次开服设）；
      // 「权限」页签：四个组、协管里有 Alex、命令按插件分组有中文名和建议，改一处保存栏亮，放弃改动就回去
      await makePermServer(dataDir);
      await a.ev('A.serverUi.refresh()', 15000);
      const pm = await a.ev(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const until = async (fn, ms = 15000) => { for (let t = 0; t < ms && !fn(); t += 100) await wait(100); };
        const out = {};
        try {
          await A.serverUi.preview('权限服');
          const p = document.querySelector('#page-servers');
          await until(() => p.querySelector('.pp-first') && /一键设好权限组|Set up groups/.test(p.querySelector('.pp-first').innerText));
          const card = p.querySelector('.pp-first');
          out.card = !!card && /设为管理员|Make operator/.test(card.innerText) && !!card.querySelector('input');
          out.cardName = (card.querySelector('input') || {}).value;
          out.cardLay = ${LAYOUT('#page-servers')};
          [...card.querySelectorAll('button')].find((b) => /一键设好权限组|Set up groups/.test(b.innerText)).click();
          await until(() => document.querySelector('.modal .choices'));
          const m = () => document.querySelector('.modal');
          [...m().querySelectorAll('.choice')].find((c) => /生存服|Survival/.test(c.innerText)).click(); await wait(200);
          [...m().querySelectorAll('.modal-foot button')].find((b) => /下一步|Next/.test(b.innerText)).click();
          await until(() => m().querySelector('.pp-cols'));
          out.cols = m().querySelectorAll('.pp-col').length;
          const helperIn = [...m().querySelectorAll('.pp-col')].find((c) => /协管|Helper/.test(c.innerText)).querySelector('input');
          helperIn.value = 'Alex'; helperIn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await wait(300);
          out.alexIn = /Alex/.test([...m().querySelectorAll('.pp-col')].find((c) => /协管|Helper/.test(c.innerText)).innerText);
          out.ownerSteve = /Steve/.test([...m().querySelectorAll('.pp-col')].find((c) => /服主|Owner/.test(c.innerText)).innerText);
          const M = m(); const R = M.getBoundingClientRect(); out.wizBad = [...M.querySelectorAll('button, input, .pp-col, .pp-chip')].filter((el) => el.offsetParent !== null && el.getBoundingClientRect().right > R.right + 1).map((el) => el.className);
          [...m().querySelectorAll('.modal-foot button')].find((b) => /应用|Apply/.test(b.innerText)).click();
          await until(() => !document.querySelector('.modal'), 10000);
          await wait(800);
          out.cardGone = !p.querySelector('.pp-first');
          document.getElementById('srv-tab-perms').click();
          await until(() => p.querySelector('.pp-layout'));
          out.groups = [...p.querySelectorAll('.pp-group')].map((b) => b.innerText.split('\\n')[0]);
          [...p.querySelectorAll('.pp-group')].find((b) => /协管|Helper/.test(b.innerText)).click(); await wait(300);
          out.alexChip = [...p.querySelectorAll('.pp-chip')].some((c) => /Alex/.test(c.innerText));
          out.secs = [...p.querySelectorAll('.pp-sec-t')].map((x) => x.innerText.trim());
          out.rows = p.querySelectorAll('.pp-row').length;
          out.lay = ${LAYOUT('#page-servers')};
          const sw = [...p.querySelectorAll('.pp-row .switch input')].find((x) => !x.disabled && !x.checked);
          sw.click(); await wait(300);
          out.dirty = (p.querySelector('.srv-save-bar') || {}).innerText || '';
          [...p.querySelectorAll('.srv-save-bar button')].find((b) => /放弃改动|Discard/.test(b.innerText)).click(); await wait(300);
          out.clean = !/改了|changed/i.test((p.querySelector('.srv-save-bar') || {}).innerText || '');
          // 看用法：展开一条
          p.querySelector('.pp-row button[aria-expanded]').click(); await wait(200);
          out.more = /权限节点|Permission node/.test((p.querySelector('.pp-more') || {}).innerText || '');
          // 继承权限锁定开关：带 pp-sw-locked 和 data-tip，点了给原因；点来源按钮跳到「玩家」组
          const lockedSw = p.querySelector('.pp-row .switch.pp-sw-locked');
          out.inhLock = !!lockedSw && !!lockedSw.getAttribute('data-tip');
          if (lockedSw) { lockedSw.click(); await wait(250); }
          out.inhToast = [...document.querySelectorAll('.toast')].some((t) => /继承|inherited/i.test(t.innerText));
          const inhLink = p.querySelector('.pp-inh-link');
          if (inhLink) { inhLink.click(); await wait(250); }
          out.jumpedTo = ((p.querySelector('.pp-group.on') || {}).innerText || '').split('\\n')[0];
          // 切到「服主」组：* 全部权限也带锁定提示
          const ownBtn = [...p.querySelectorAll('.pp-group')].find((b) => /服主|Owner/.test(b.innerText));
          if (ownBtn) {
            ownBtn.click(); await wait(250);
            const wRow = [...p.querySelectorAll('.pp-row.locked')].find((r) => !r.querySelector('.pp-inh-link'));
            const wSw = wRow && wRow.querySelector('.switch.pp-sw-locked');
            if (wSw) { wSw.click(); await wait(250); }
            out.wildToast = [...document.querySelectorAll('.toast')].some((t) => /\\*/.test(t.innerText));
          }
          document.querySelectorAll('.toast').forEach((t) => t.remove());
          // 「插件」页签：BlueMap 标「需要配置」，启动器内编辑器保存为 true 后消失、产生 .aurora.bak、不溢出
          document.getElementById('srv-tab-plugins').click();
          await until(() => p.querySelector('.srv-plugin') && /BlueMap/.test(p.innerText), 10000);
          out.plugLay = ${LAYOUT('#page-servers')};
          const bmCard = () => [...p.querySelectorAll('.srv-plugin')].find((c) => /BlueMap/.test(c.innerText));
          out.bmNeedsSetup = !!(bmCard() && /需要配置|Needs setup/i.test(bmCard().innerText));
          out.bmSysBtn = !!(bmCard() && [...bmCard().querySelectorAll('button')].some((b) => /系统编辑器|System editor/i.test(b.innerText)));
          const editBtn = bmCard() && [...bmCard().querySelectorAll('button')].find((b) => /编辑配置|Edit config/i.test(b.innerText));
          if (editBtn) {
            editBtn.click();
            await until(() => document.querySelector('.modal .srv-cfg-editor') && /accept-download/.test(document.querySelector('.modal .srv-cfg-editor').value), 10000);
            const mEd = document.querySelector('.modal');
            out.edOver = mEd.scrollWidth > mEd.clientWidth + 1;
            const ta = mEd.querySelector('.srv-cfg-editor');
            ta.value = 'accept-download: true\\n';
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            await wait(150);
            const saveBtn = [...mEd.querySelectorAll('.modal-foot button')].find((b) => /保存配置|Save config/i.test(b.innerText));
            if (saveBtn) saveBtn.click();
            await until(() => /已保存|Saved/i.test((mEd.querySelector('.srv-cfg-state') || {}).innerText || ''), 10000);
            A.closeTopModal();
            await wait(600);
            out.bmAfterSaveNeeds = !!(bmCard() && /需要配置|Needs setup/i.test(bmCard().innerText));
          }
          document.getElementById('srv-tab-console').click(); await wait(200);
        } catch (e) { out.err = e.message; while (A.closeTopModal()) { /* 关掉 */ } }
        return out;
      })()`, 60000);
      check('服务端', `${name}：第一次开服后的卡片——设管理员（默认填服主）、一键设好权限组，不溢出`, !pm.err && pm.card && pm.cardName === 'Steve' && !(pm.cardLay || []).length, { card: pm.card, name: pm.cardName, lay: pm.cardLay, err: pm.err });
      check('服务端', `${name}：一键设好权限组——生存服四组、服主是 Steve、能把 Alex 放进协管；应用后卡片收起`, pm.cols === 4 && pm.ownerSteve && pm.alexIn && !(pm.wizBad || []).length && pm.cardGone, { cols: pm.cols, steve: pm.ownerSteve, alex: pm.alexIn, bad: pm.wizBad, gone: pm.cardGone });
      check('服务端', `${name}：「权限」页签——四个组、协管里有 Alex，命令按原版 / LuckPerms / EssentialsX 分组；改一处保存栏亮、放弃改动回去；能看用法；不溢出`,
        (pm.groups || []).length === 4 && pm.alexChip && pm.secs && pm.secs.length >= 3 && pm.rows > 10 && /改了|change/i.test(pm.dirty || '') && pm.clean && pm.more && !(pm.lay || []).length, { groups: pm.groups, secs: pm.secs, rows: pm.rows, dirty: pm.dirty, clean: pm.clean, more: pm.more, lay: pm.lay });
      check('服务端', `${name}：权限面板锁定开关——继承项与服主 * 均带锁和提示，点击弹说明，点来源按钮直达「玩家」组`,
        pm.inhLock && pm.inhToast && /玩家|Player/i.test(pm.jumpedTo || '') && pm.wildToast, { inhLock: pm.inhLock, inhToast: pm.inhToast, jumpedTo: pm.jumpedTo, wildToast: pm.wildToast });
      const bmSavedOk = fs.existsSync(path.join(dataDir, 'servers', '权限服', 'plugins', 'bluemap', 'core.conf.aurora.bak'))
        && /accept-download:\s*true/.test(fs.readFileSync(path.join(dataDir, 'servers', '权限服', 'plugins', 'bluemap', 'core.conf'), 'utf8'));
      check('服务端', `${name}：插件配置双入口——BlueMap 认出「需要配置」，支持系统编辑器和启动器内编辑保存、生成 .aurora.bak 后提示消失，不溢出`,
        !(pm.plugLay || []).length && pm.bmNeedsSetup && pm.bmSysBtn && !pm.edOver && pm.bmAfterSaveNeeds === false && bmSavedOk,
        { plugLay: pm.plugLay, bmNeedsSetup: pm.bmNeedsSetup, bmSysBtn: pm.bmSysBtn, edOver: pm.edOver, bmAfterSaveNeeds: pm.bmAfterSaveNeeds, bmSavedOk });
      // 检查 Mod 的对话框
      const mc = await a.ev(`(async () => {
        const mk = (v, i, extra = {}) => ({ file: v + i + '.jar', name: v + ' mod ' + i + (i === 0 ? ' with a really long name that should wrap nicely' : ''), id: v + i, key: v + i, verdict: v, reasons: ['原因 ' + v], hint: '', auto: v !== 'client', include: v !== 'client', ...extra });
        const res = { online: true, counts: { server: 3, client: 2, unknown: 2 }, mods: [mk('server', 0), mk('server', 1), mk('server', 2), mk('client', 0), mk('client', 1), mk('unknown', 0), mk('unknown', 1, { hint: 'client', auto: false, include: false })] };
        const p = A.serverUi.modCheckModal(res, '测试'); await new Promise((r) => setTimeout(r, 500));
        const m = document.querySelector('.modal');
        const out = { groups: m.querySelectorAll('.srv-check-group').length, boxes: m.querySelectorAll('.srv-check-row input').length, checked: m.querySelectorAll('.srv-check-row input:checked').length, over: m.scrollWidth > m.clientWidth + 1 };
        m.querySelector('.srv-check-row input').click();
        [...m.querySelectorAll('.modal-foot button')].find((b) => /就这样|OK|Done/i.test(b.innerText)).click();
        const r = await p;
        out.changed = r && r.mods.filter((x) => x.include).length;
        return out;
      })()`, 15000);
      check('服务端', `${name}：检查 Mod——三组、每个都能勾、默认勾对（客户端的和「多半客户端」的不勾）、改了能带回去`, mc.groups === 3 && mc.boxes === 7 && mc.checked === 4 && !mc.over && mc.changed === 5, mc);
      // 打包对话框（服务端没开）
      await a.ev(`A.serverUi.preview('测试服')`, 15000); await calm(a.ev);
      const ex = await a.ev(`(async () => {
        const btn = [...document.querySelectorAll('#page-servers .srv-hero button')].find((b) => /更多操作|More actions/.test(b.getAttribute('aria-label') || ''));
        if (!btn) return { err: '找不到更多操作' };
        btn.click(); await new Promise((r) => setTimeout(r, 300));
        const it = [...document.querySelectorAll('.menu .menu-item')].find((x) => /打包服务端|Pack/.test(x.innerText));
        if (!it) return { err: '菜单里没有打包', items: [...document.querySelectorAll('.menu .menu-item')].map((x) => x.innerText) };
        it.click(); await new Promise((r) => setTimeout(r, 900));
        const m = document.querySelector('.modal'); if (!m) return { err: '没弹打包对话框' };
        const r = { items: m.querySelectorAll('.srv-pack-list li').length, world: !!m.querySelector('input[type=checkbox]'), over: m.scrollWidth > m.clientWidth + 1 };
        A.closeTopModal(); await new Promise((r2) => setTimeout(r2, 250));
        return r;
      })()`, 15000);
      check('服务端', `${name}：打包——先说清楚包里有什么（4 条）、可以不带世界`, !ex.err && ex.items === 4 && ex.world && !ex.over, ex);
      // 一键排查（假服务端：没有服务端程序、没同意 EULA）
      const ts = await a.ev(`(async () => {
        const btn = [...document.querySelectorAll('#page-servers .srv-hero button')].find((b) => /一键排查|Troubleshoot/.test(b.innerText));
        if (!btn) return { err: '找不到一键排查' };
        btn.click(); await new Promise((r) => setTimeout(r, 1500));
        const m = document.querySelector('.modal'); if (!m) return { err: '没弹排查对话框' };
        const r = { items: [...m.querySelectorAll('.srv-ts-item .p2p-title')].map((x) => x.innerText), btns: [...m.querySelectorAll('.srv-ts-item button')].map((b) => b.innerText), over: m.scrollWidth > m.clientWidth + 1 };
        A.closeTopModal(); await new Promise((r2) => setTimeout(r2, 250));
        return r;
      })()`, 20000);
      check('服务端', `${name}：一键排查——认出服务端程序不完整、没同意 EULA，带处理按钮，不溢出`, !ts.err && ts.items.some((x) => /服务端程序不完整|incomplete/i.test(x)) && ts.items.some((x) => /EULA/.test(x)) && ts.btns.length >= 2 && !ts.over, ts);
      // 一键开服：Plain 已经有服务端（测试服），没同意 EULA → 弹同意对话框，没勾时「同意并开服」是灰的
      const qs = await a.ev(`(async () => {
        A.serverUi.quickStart('Plain'); await new Promise((r) => setTimeout(r, 1200));
        const m = document.querySelector('.modal'); if (!m) return { err: '没弹 EULA 对话框' };
        const ok = [...m.querySelectorAll('.modal-foot button')].find((b) => /同意并开服|Agree/.test(b.innerText));
        const r = { disabled: !!(ok && ok.disabled) };
        m.querySelector('input[type=checkbox]').click(); await new Promise((r2) => setTimeout(r2, 100));
        r.enabledAfter = !!(ok && !ok.disabled);
        A.closeTopModal(); await new Promise((r2) => setTimeout(r2, 250));
        return r;
      })()`, 20000);
      check('服务端', `${name}：一键开服——已有服务端时直接开，没同意 EULA 先弹对话框，勾了才能点「同意并开服」`, !qs.err && qs.disabled === true && qs.enabledAfter === true, qs);
      const RUNNING = { id: '测试服', state: 'running', ready: true, port: 25565, players: ['Steve', 'Alex_With_A_Long_Name'], lag: 3, tps: { value: 19.6, at: Date.now() }, notes: ['端口 25565 被别的程序占着，这次改成了 25566'] };
      const ADDRS = [{ kind: 'local', address: '127.0.0.1:25565' }, { kind: 'lan', address: '192.168.1.23:25565' }, { kind: 'lan', address: '10.0.0.8:25565' }];
      const LINES = Array.from({ length: 200 }, (_, i) => (
        i === 0 ? '[12:00:00 INFO]: Done (1.2s)! For help, type "help"'
        : i === 1 ? "[12:00:01 WARN]: Can't keep up! Is the server overloaded?"
        : i === 2 ? '[12:00:02 ERROR]: java.lang.RuntimeException: test error'
        : i === 3 ? '[12:00:03] [Server thread/DEBUG]: debug sample'
        : `[12:00:${String(i % 60).padStart(2, '0')}] [Server thread/INFO]: line ${i} ${'很长的一行'.repeat(i % 7 ? 1 : 30)}`
      ));
      await a.ev(`A.serverUi.preview('测试服', ${JSON.stringify(LINES)}, { status: ${JSON.stringify(RUNNING)}, addrs: ${JSON.stringify(ADDRS)} })`, 15000);
      await calm(a.ev);
      // 详情是「概览卡 + 分页签」：每一项到它所在的页签里量
      const GO = `const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const p = document.querySelector('#page-servers');
        const go = async (k) => { const b = p.querySelector('#srv-tab-' + k); if (!b) return false; b.click(); await wait(400); return true; };`;
      const s2 = await a.ev(`(async () => {
        ${GO}
        const out = { tabs: [...p.querySelectorAll('.srv-tabs [role=tab]')].map((b) => b.id.replace('srv-tab-', '')) };
        await go('console');
        const con = p.querySelector('.srv-console');
        out.lay = ${LAYOUT('#page-servers')};
        out.lines = p.querySelectorAll('.srv-line').length; out.conW = con.scrollWidth - con.clientWidth;
        const col = (el) => (el ? getComputedStyle(el).color : '');
        const infoRow = p.querySelector('.srv-line.INFO:not(.ok)');
        out.lvlColors = {
          done: col(p.querySelector('.srv-line.ok')),
          info: col(infoRow),
          infoTag: col(infoRow && infoRow.querySelector('.srv-tag')),
          warn: col(p.querySelector('.srv-line.WARN')),
          err: col(p.querySelector('.srv-line.ERROR')),
          dbg: col(p.querySelector('.srv-line.DEBUG')),
        };
        out.quick = p.querySelectorAll('.srv-quick-item').length;
        out.copyNames = [...p.querySelectorAll('.srv-quick-item button:last-child')].every((b) => /复制|Copy/.test(b.getAttribute('aria-label') || ''));
        out.groups = p.querySelectorAll('.srv-quick-card .srv-qgroup').length;
        out.stats = p.querySelectorAll('.srv-hero .srv-stat').length;
        out.heroFolder = [...p.querySelectorAll('.srv-hero-actions button')].some((b) => /打开文件夹|Open folder/.test(b.innerText));
        const tps = p.querySelector('.srv-tps');
        out.tps = tps ? tps.querySelector('.srv-stat-val').innerText : ''; out.lag = tps ? tps.querySelector('.srv-stat-sub').innerText : '';
        out.pageHead = !!(p.querySelector('.page-head') || {}).offsetParent;
        await go('players');
        out.lay.push(...${LAYOUT('#page-servers')});
        const addr = p.querySelector('.srv-addr');
        out.addrs = p.querySelectorAll('.srv-addr-item').length;
        out.test = !!addr && [...addr.querySelectorAll('button')].some((b) => /测试连接|Test/.test(b.innerText));
        out.fw = !!addr && /防火墙|访问网络|on the network/.test(addr.innerText);
        out.players = p.querySelectorAll('.srv-pl-online .p2p-member').length;
        await go('settings');
        out.lay.push(...${LAYOUT('#page-servers')});
        out.sets = p.querySelectorAll('.srv-set').length;
        out.groupsSet = p.querySelectorAll('.srv-set-group').length;
        out.java = !!p.querySelector('input[aria-label="JVM 参数"], input[aria-label="JVM arguments"]');
        await go('console');
        return out;
      })()`, 20000);
      check('服务端', `${name}：开着时——页签（控制台 / 玩家 / 权限 / 游戏规则 / 备份 / 设置，原版类没有插件）、概览四块、直达「打开文件夹」、TPS 和卡顿次数、控制台 200 行不横向溢出、常用命令分三组都能复制、地址 3 个、测试连接、玩家、备份页签不溢出、设置三组（含 Java 和启动参数）、防火墙提示`,
        !s2.lay.length && s2.heroFolder && s2.tabs.join() === 'console,players,perms,rules,backups,settings' && s2.stats === 4 && s2.tps === '19.6' && /3/.test(s2.lag) && !s2.pageHead && s2.lines === 200 && s2.conW <= 1 && s2.quick >= 15 && s2.groups === 3 && s2.copyNames
        && s2.addrs === 3 && s2.test && s2.fw && s2.players === 2 && s2.sets >= 11 && s2.groupsSet === 3 && s2.java, s2);
      check('服务端', `${name}：控制台日志按级别分色（INFO / Done / WARN / ERROR / DEBUG 颜色区分清晰）`,
        !!(s2.lvlColors && s2.lvlColors.info && s2.lvlColors.infoTag && s2.lvlColors.done && s2.lvlColors.warn && s2.lvlColors.err && s2.lvlColors.dbg
          && s2.lvlColors.infoTag !== s2.lvlColors.info && s2.lvlColors.done !== s2.lvlColors.info
          && s2.lvlColors.warn !== s2.lvlColors.info && s2.lvlColors.err !== s2.lvlColors.info
          && s2.lvlColors.err !== s2.lvlColors.warn && s2.lvlColors.dbg !== s2.lvlColors.info),
        s2.lvlColors);
      await shot('服务端-详情');
      // 插件服（混合端）开着：TPS 一直显示、玩家菜单、管理员和封禁、插件页和插件命令、游戏规则
      const HY = 'Hybrid Server With A Rather Long Name';
      const RUN2 = { id: HY, state: 'running', ready: true, port: 25570, players: ['Steve', 'Alex'], ips: { Alex: '192.168.1.50' }, lag: 0, tps: { value: 12.3, at: Date.now() }, notes: [] };
      await a.ev(`A.serverUi.preview(${JSON.stringify(HY)}, ['[12:00:00] [Server thread/INFO]: Done (3.0s)!'], { status: ${JSON.stringify(RUN2)}, addrs: ${JSON.stringify(ADDRS)} })`, 15000);
      await a.ev('new Promise((r) => setTimeout(r, 1800))', 5000); await calm(a.ev);
      const hy = await a.ev(`(async () => {
        ${GO}
        const out = { tabs: [...p.querySelectorAll('.srv-tabs [role=tab]')].map((b) => b.id.replace('srv-tab-', '')) };
        await go('console');
        out.lay = ${LAYOUT('#page-servers')};
        const tps = p.querySelector('.srv-tps');
        out.tps = tps ? tps.querySelector('.srv-stat-val').innerText : ''; out.tpsWarn = !!(tps && tps.classList.contains('warn'));
        out.hybridWarn = /不稳定|unstable/i.test((p.querySelector('.srv-hero') || {}).innerText || '');
        out.pluginCmds = [...p.querySelectorAll('.srv-plugin-cmds .srv-quick-item button:first-child')].map((b) => b.textContent);
        await go('players');
        out.lay.push(...${LAYOUT('#page-servers')});
        const adm = p.querySelector('.srv-admin');
        out.admin = adm ? adm.innerText : '';
        const rows = [...p.querySelectorAll('.srv-player')];
        out.rows = rows.length;
        const menuText = async (row, how) => { row.dispatchEvent(new MouseEvent(how, { bubbles: true, cancelable: true })); await wait(350); const m = document.querySelector('.menu'); const t = m ? m.innerText : ''; document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.body.click(); await wait(250); return t; };
        out.steveMenu = rows[0] ? await menuText(rows[0], 'click') : '';
        out.alexMenu = rows[1] ? await menuText(rows[1], 'contextmenu') : '';
        await go('rules');
        out.lay.push(...${LAYOUT('#page-servers')});
        out.rules = (p.querySelector('.srv-rules') || {}).innerText || '';
        await go('plugins');
        out.lay.push(...${LAYOUT('#page-servers')});
        out.plugins = (p.querySelector('.srv-plugins') || {}).innerText || '';
        await go('backups');
        out.lay.push(...${LAYOUT('#page-servers')});
        out.backups = (p.querySelector('.srv-bk-layout') || {}).innerText || '';
        out.hasAutoBk = !!p.querySelector('.srv-bk-auto');
        await go('plugins');
        out.lay.push(...${LAYOUT('#page-servers')});
        out.heroPlugBtn = [...p.querySelectorAll('.srv-hero-actions button')].some((b) => /插件管理|Plugin/.test(b.innerText));
        out.dlPlugBtn = [...p.querySelectorAll('.srv-plugins-bar button')].some((b) => /下载插件|Download plugin/i.test(b.innerText));
        return out;
      })()`, 25000);
      check('服务端', `${name}：TPS 一直显示在概览里（12.3 是黄的）；混合端的提醒在概览卡里，不另占一条`, hy.tps === '12.3' && hy.tpsWarn && hy.hybridWarn, { tps: hy.tps, warn: hy.tpsWarn, hybridWarn: hy.hybridWarn });
      check('服务端', `${name}：管理员和封禁——管理员、封禁的玩家（长名字、长原因）、封禁的 IP 都列出来，各页签都不溢出`, /Steve/.test(hy.admin) && /Griefer_With_Long_Name/.test(hy.admin) && /10\.0\.0\.8/.test(hy.admin) && !hy.lay.length, { admin: hy.admin.slice(0, 300), lay: hy.lay });
      check('服务端', `${name}：左键点管理员 Steve：菜单里是「取消管理员」、踢出、封禁`, /取消管理员|Remove operator|deop/i.test(hy.steveMenu) && /封禁玩家|Ban player/.test(hy.steveMenu) && /踢出|Kick/.test(hy.steveMenu), hy.steveMenu);
      check('服务端', `${name}：右键点 Alex：菜单里有「设为管理员」和带 IP 的「封禁 IP」`, /设为管理员|Make operator/.test(hy.alexMenu) && /192\.168\.1\.50/.test(hy.alexMenu), hy.alexMenu);
      check('服务端', `${name}：插件服多一个「插件」和「备份」页签（含自动备份卡、下载插件与插件管理按钮）——HomeTools、版本、作者、官网和百科按钮、翻译按钮；控制台旁的常用命令里列出它的命令`,
        hy.tabs.join() === 'console,players,perms,rules,plugins,backups,settings' && /HomeTools/.test(hy.plugins) && /1\.4\.2/.test(hy.plugins) && /Steve/.test(hy.plugins) && /官网|Website/.test(hy.plugins) && /百科|Wiki/.test(hy.plugins) && /翻译|Translate/.test(hy.plugins) && hy.dlPlugBtn && hy.heroPlugBtn && ['/home', '/sethome', '/homes'].every((c) => hy.pluginCmds.includes(c)) && /游戏世界|Worlds/.test(hy.backups) && hy.hasAutoBk, { tabs: hy.tabs, plugins: hy.plugins.slice(0, 300), cmds: hy.pluginCmds, dlPlugBtn: hy.dlPlugBtn, heroPlugBtn: hy.heroPlugBtn, hasAutoBk: hy.hasAutoBk });
      check('服务端', `${name}：游戏规则页签——世界还没生成时说清楚`, /游戏规则|Game rules/.test(hy.rules) && /开一次服|start the server once/i.test(hy.rules), hy.rules);
      await shot('服务端-插件服');
      // 插件介绍：复制原文、其他翻译（五个翻译网站）
      const trUi = await a.ev(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const p = document.querySelector('#page-servers .srv-plugin');
        const btns = [...p.querySelectorAll('.srv-plugin-tr button')].map((b) => b.innerText.trim());
        const other = [...p.querySelectorAll('.srv-plugin-tr button')].find((b) => /其他翻译|Other/.test(b.innerText));
        other.click();
        const itemsOf = () => { const m = document.querySelector('.menu'); return m ? [...m.querySelectorAll('.menu-item .m-title')].map((x) => x.innerText) : []; };
        for (let i = 0; i < 30 && itemsOf().length < 5; i++) await wait(100);
        const items = itemsOf();
        document.body.click(); await wait(250);
        return { btns, items };
      })()`, 15000);
      check('服务端', `${name}：插件介绍旁有翻译、复制原文、其他翻译；其他翻译里有五个翻译网站`, ['翻译', '复制原文', '其他翻译'].every((t) => trUi.btns.some((b) => b.includes(t) || /Translate|Copy|Other/.test(b))) && trUi.items.length === 5, trUi);
      // 设置里的翻译服务：选要密钥的那家才出现密钥框（密码框），可以显示 / 隐藏
      const st2 = await a.ev(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const out = {};
        for (const eng of ['google', 'niutrans', 'volc', 'aliyun', 'xfyun', 'baidu', 'azure', 'deepl']) {
          await A.setConfig({ translate: { engine: eng } }); A.go('home'); await wait(250); A.go('settings'); await wait(700);
          const g = document.querySelector('#set-translate');
          out[eng] = g ? {
            pw: g.querySelectorAll('input[type=password]').length,
            text: g.querySelectorAll('input:not([type=password])').length,
            portals: [...g.querySelectorAll('button')].filter((b) => /门户|DeepL API|开放平台|控制台|指南|portal|Console|Guide|Open Platform/i.test(b.innerText)).length,
            over: g.scrollWidth > g.clientWidth + 1,
          } : null;
        }
        await A.setConfig({ translate: { engine: 'google' } });
        A.go('servers'); await wait(300);
        return out;
      })()`, 35000);
      check('服务端', `${name}：设置的翻译服务——谷歌无密钥框；小牛 / 火山 / 阿里云 / 讯飞 / 百度 / DeepL / Azure 均含对应输入框与申请链接（Azure 含指南与自定义终结点）且不溢出`,
        st2.google && st2.google.pw === 0
        && st2.niutrans && st2.niutrans.pw === 1 && st2.niutrans.portals >= 1
        && st2.volc && st2.volc.pw === 1 && st2.volc.text >= 1 && st2.volc.portals >= 1
        && st2.aliyun && st2.aliyun.pw === 1 && st2.aliyun.text >= 1 && st2.aliyun.portals >= 1
        && st2.xfyun && st2.xfyun.pw === 2 && st2.xfyun.text >= 1 && st2.xfyun.portals >= 1
        && st2.baidu && st2.baidu.pw === 1 && st2.baidu.text >= 1 && st2.baidu.portals >= 1
        && st2.azure && st2.azure.pw === 1 && st2.azure.text >= 2 && st2.azure.portals >= 2
        && st2.deepl && st2.deepl.pw === 1 && st2.deepl.portals >= 1
        && !Object.values(st2).some((x) => x && x.over), st2);
      const big = await a.ev(`(async () => {
        ${GO}
        await go('console');
        const b = [...p.querySelectorAll('.srv-console-head button')].find((x) => /放大|Expand|Enlarge|Maximize/i.test(x.innerText));
        if (!b) return { err: '找不到放大按钮' };
        const h0 = p.querySelector('.srv-console').getBoundingClientRect().height;
        b.click(); await wait(300);
        const h1 = p.querySelector('.srv-console').getBoundingClientRect().height;
        const side = p.querySelector('.srv-rail'); const sideShown = !!side && side.offsetParent !== null;
        const stats = p.querySelector('.srv-stats'); const statsShown = !!stats && stats.offsetParent !== null;
        const b2 = [...p.querySelectorAll('.srv-console-head button')].find((x) => x.getAttribute('aria-pressed') === 'true');
        if (b2) b2.click(); await wait(300);
        const h2 = p.querySelector('.srv-console').getBoundingClientRect().height;
        return { h0, h1, h2, sideShown, statsShown };
      })()`);
      check('服务端', `${name}：控制台放大——变高、常用命令和概览数据块收起；再点缩回原来的高度`, !big.err && big.h1 > big.h0 + 20 && !big.sideShown && !big.statsShown && Math.abs(big.h2 - big.h0) < 2, big);
      // 上面去过设置页再回来，服务端页按真的状态（没开）重读了：再假装开着
      await a.ev(`A.serverUi.preview(${JSON.stringify(HY)}, ['[12:00:00] [Server thread/INFO]: Done (3.0s)!'], { status: ${JSON.stringify(RUN2)}, addrs: ${JSON.stringify(ADDRS)} })`, 15000);
      await a.ev('new Promise((r) => setTimeout(r, 1200))', 5000);
      // 页签：方向键换页签、焦点跟着走；鼠标点的不抢焦点（不出焦点框）；页签上写着在线人数和插件个数
      const kb = await a.ev(`(async () => {
        ${GO}
        await go('console');
        p.querySelector('#srv-tab-console').focus();
        p.querySelector('#srv-tab-console').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        await wait(300);
        const out = { focused: document.activeElement && document.activeElement.id, selected: (p.querySelector('.srv-tabs [aria-selected="true"]') || {}).id, panel: !!p.querySelector('.srv-pl-online'), counts: [...p.querySelectorAll('.srv-tab-n')].map((x) => x.innerText) };
        p.querySelector('#srv-tab-players').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        await wait(300);
        out.back = document.activeElement && document.activeElement.id;
        await go('rules');
        out.clickFocus = (document.activeElement && document.activeElement.id) || '';
        return out;
      })()`);
      check('服务端', `${name}：页签——方向键左右换页签、焦点跟着走；鼠标点的不抢焦点；页签上写着在线 2 人、插件 1 个`,
        kb.focused === 'srv-tab-players' && kb.selected === 'srv-tab-players' && kb.panel && kb.back === 'srv-tab-console' && !/srv-tab/.test(kb.clickFocus) && kb.counts.join() === '2,1', kb);
      // 设置填了一半，整页重画（比如服务端状态变了）后还在、焦点还在；「放弃改动」恢复原样
      const dr = await a.ev(`(async () => {
        ${GO}
        await go('settings');
        const port = p.querySelector('input[aria-label="server-port"]');
        port.focus(); port.value = '25599'; port.dispatchEvent(new Event('input', { bubbles: true }));
        const btn = (re) => [...p.querySelectorAll('.srv-save-bar button')].find((b) => re.test(b.innerText));
        const out = { enabled: !btn(/保存设置|Save settings/).disabled, dirty: !p.querySelector('.srv-save-dirty').hidden };
        await A.serverUi.refresh(); await wait(300);
        const port2 = p.querySelector('input[aria-label="server-port"]');
        out.kept = port2 && port2.value; out.redrawn = port2 !== port; out.focus = document.activeElement === port2;
        out.enabledAfter = !btn(/保存设置|Save settings/).disabled;
        btn(/放弃改动|Discard/).click(); await wait(300);
        out.after = p.querySelector('input[aria-label="server-port"]').value;
        out.disabledAfterDiscard = btn(/保存设置|Save settings/).disabled;
        return out;
      })()`);
      check('服务端', `${name}：设置——改了「保存」才亮；整页重画后填的还在、焦点还在；「放弃改动」恢复原来的值`,
        dr.enabled && dr.dirty && dr.kept === '25599' && dr.redrawn && dr.focus && dr.enabledAfter && dr.after === '25570' && dr.disabledAfterDiscard, dr);
      // 控制台来了新的行：只往下加，不整页重画（正在输入的命令和焦点不丢）；上面 refresh 过，再假装开着（没开时输入框是灰的）
      await a.ev(`A.serverUi.preview(${JSON.stringify(HY)}, ['[12:00:00] [Server thread/INFO]: Done (3.0s)!'], { status: ${JSON.stringify(RUN2)}, addrs: ${JSON.stringify(ADDRS)} })`, 15000);
      await a.ev('new Promise((r) => setTimeout(r, 1200))', 5000);
      const la = await a.ev(`(async () => {
        ${GO}
        await go('console');
        const inp = p.querySelector('.srv-cmd input');
        inp.focus(); inp.value = 'say hi'; inp.dispatchEvent(new Event('input', { bubbles: true }));
        const n0 = p.querySelectorAll('.srv-line').length; const card0 = p.querySelector('.srv-console-card');
        A.serverUi.testLines(['[12:00:01] new line A', '[12:00:02] new line B']); await wait(200);
        const inp2 = p.querySelector('.srv-cmd input');
        const out = { added: p.querySelectorAll('.srv-line').length - n0, same: inp2 === inp && p.querySelector('.srv-console-card') === card0, focus: document.activeElement === inp, value: inp2.value, last: [...p.querySelectorAll('.srv-line')].pop().innerText };
        inp.value = ''; inp.dispatchEvent(new Event('input', { bubbles: true }));
        return out;
      })()`);
      check('服务端', `${name}：控制台来了新的行只往下加——输入框没被重画、焦点和打了一半的命令都还在`, la.added === 2 && la.same && la.focus && la.value === 'say hi' && /new line B/.test(la.last), la);
      // 拖窗口：按内容区宽度重新排（容器查询），每个页签都量——不溢出、数据块一样大、控制台和常用命令底部对齐（窄了挪到下面）、同一行的卡片一样高、玩家页签每列底部对齐
      const SWEEP = [[1000, 660], [1600, 1000]];
      const sweep = [];
      for (const [w, hgt] of SWEEP) {
        await a.send('Emulation.setDeviceMetricsOverride', { width: w, height: hgt, deviceScaleFactor: 1, mobile: false });
        await a.ev('new Promise((r) => setTimeout(r, 400))');
        const r = await a.ev(`(async () => {
          ${GO}
          const vis = (el) => el.offsetParent !== null && el.getBoundingClientRect().width > 0;
          const rects = (sel) => [...p.querySelectorAll(sel)].filter(vis).map((e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), b: Math.round(r.bottom) }; });
          const sameRowSameH = (sel) => { const rows = new Map(); for (const r of rects(sel)) { if (!rows.has(r.y)) rows.set(r.y, new Set()); rows.get(r.y).add(r.h); } return [...rows.values()].every((s) => s.size === 1); };
          const out = { w: ${w}, bad: [] };
          for (const t of ['console', 'players', 'perms', 'rules', 'plugins', 'settings']) {
            await go(t);
            const lay = ${LAYOUT('#page-servers')};
            if (lay.length) out.bad.push(t + '：' + lay.join('；'));
            const st = rects('.srv-stat');
            if (new Set(st.map((r) => r.h)).size > 1 || new Set(st.map((r) => r.w)).size > 1) out.bad.push(t + '：数据块不一样大');
            if (t === 'console') {
              const c = rects('.srv-console-card')[0]; const rl = rects('.srv-rail')[0];
              out.rail = rl.x > c.x ? 'right' : 'below';
              if (out.rail === 'right' && Math.abs(c.b - rl.b) > 1) out.bad.push('控制台和常用命令底部没对齐');
              if (out.rail === 'below' && rl.y < c.b) out.bad.push('常用命令挪到下面时叠在控制台上');
              out.statRows = new Set(st.map((r) => r.y)).size;
            }
            if (t === 'players') { const col = new Map(); for (const r of rects('.srv-players-layout > .card')) col.set(r.x, Math.max(col.get(r.x) || 0, r.b)); if (new Set(col.values()).size > 1) out.bad.push('玩家页签每列底部没对齐'); out.playerCols = col.size; }
            for (const sel of ['.srv-rule', '.srv-plugin', '.srv-set-group', '.srv-quick-item']) if (!sameRowSameH(sel)) out.bad.push(t + '：' + sel + ' 同一行不一样高');
          }
          await go('console');
          return out;
        })()`, 30000);
        sweep.push(r);
      }
      await a.send('Emulation.clearDeviceMetricsOverride', {});
      check('服务端', `${name}：拖窗口（1000×660、1600×1000）——五个页签都不溢出、数据块一样大、卡片对齐；宽窗口常用命令在控制台右边、底部对齐`,
        sweep.every((r) => !r.bad.length) && ((cfg.a11y && cfg.a11y.zoom) || sweep[1].rail === 'right'), sweep);
      check('外观', `${name}：没有页面错误`, a.errors.length === 0, a.errors.slice(0, 3));
      // 验证下载中心新增的「插件」页签可切换且不溢出
      const dlPlug = await a.ev(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const allows0 = A.offline.allows;
        A.offline.allows = () => true;
        try {
          A.go('download', { tab: 'plugin' }); await wait(700);
          const p = document.querySelector('#page-download');
          const lay = ${LAYOUT('#page-download')};
          const tabs = [...p.querySelectorAll('.tabs .tab')].map((x) => x.innerText.trim());
          const hasSearch = !!p.querySelector('.res-search');
          A.go('servers'); await wait(200);
          return { lay, tabs, hasSearch };
        } finally {
          A.offline.allows = allows0;
        }
      })()`, 15000);
      check('下载', `${name}：下载中心新增「插件」页签并可切换到在线插件浏览、不溢出`, !dlPlug.lay.length && dlPlug.hasSearch && dlPlug.tabs.some((x) => /插件|Plugin/i.test(x)), dlPlug);
    } catch (e) {
      check('外观', `${name}：测试本身出错`, false, e.stack);
    } finally { await a.stop(); }
  }
  if (process.env.AURORA_REGRESS_OUT) fs.appendFileSync(process.env.AURORA_REGRESS_OUT, `${results.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf8');
  const bad = results.filter((r) => !r.ok).length;
  console.log(`\n共 ${results.length} 项，通过 ${results.length - bad}，失败 ${bad}；截图在 ${SHOTS}`);
  process.exit(bad ? 1 : 0);
})();
