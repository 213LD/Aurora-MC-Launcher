'use strict';
/**
 * 服务端的一键排查：
 * - diagnose：不开服，看运行环境（EULA、端口、Java、内存、服务端程序在不在）和 Mod（缺前置、加载器不对、重复、
 *   前置版本、声明的不兼容、MC 版本不符——和游戏配置的一键修复同一套规则；再加只装在客户端的 Mod、插件服里放了 Mod），
 *   还有上次崩溃的原因。问题的格式和游戏配置的一样：{ severity, type, title, detail, files, fix }
 * - bisect：二分排查，一轮一轮停用一部分 Mod 开服，找出让服务端起不来的那个；结束后恢复原样（停用就是改名成 .disabled）。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const servers = require('./servers');
const run = require('./run');
const install = require('./install');
const modcheck = require('./modcheck');
const { modIssues, buildIndex } = require('../troubleshoot/static');
const { BUILTIN, modLabel, section, versionInRanges, mcMatches } = require('../troubleshoot/compat');
const { totalMemMB, freeMemMB, exists, renameRetry, abortError, pool } = require('../../engine/util');
const { nm, nmJoin } = require('../../../shared/i18n');

const modsDir = (id) => path.join(servers.dirOf(id), 'mods');
const pluginsDir = (id) => path.join(servers.dirOf(id), 'plugins');

/** 服务端里的 Mod（启用和停用的），带上和游戏配置里一样的元数据 */
async function listServerMods(id) {
  let names = [];
  try { names = await fsp.readdir(modsDir(id)); } catch { return []; }
  const mods = require('../mods');
  const out = [];
  for (const f of names.filter((x) => /\.jar(\.disabled)?$/i.test(x))) {
    const full = path.join(modsDir(id), f);
    const enabled = !/\.disabled$/i.test(f);
    let meta = null;
    try { meta = await mods.readModMeta(full); } catch { meta = null; } // pitfall-ok：读不出的 Mod 当成没有元数据，照样列出来
    const st = await fsp.stat(full).catch(() => null); // pitfall-ok：同上
    out.push({ file: f, base: f.replace(/\.disabled$/i, ''), path: full, enabled, mtime: st ? st.mtimeMs : 0, name: (meta && meta.name) || f.replace(/\.jar(\.disabled)?$/i, ''), ...(meta || {}) });
  }
  return out;
}

/** 这个服务端用哪个加载器的规则（混合端按它底下的加载器） */
function loaderOf(meta) {
  if (['fabric', 'quilt', 'forge', 'neoforge'].includes(meta.type)) return meta.type;
  if (meta.type === 'mohist') return 'forge';
  if (meta.type === 'arclight') return meta.loaderType || 'forge';
  return null;
}

async function diagnose(id) {
  const meta = await servers.get(id);
  const dir = servers.dirOf(id);
  const issues = [];
  const push = (i) => issues.push({ id: `${i.type}:${issues.length}`, ...i });
  const running = run.isRunning(id);

  // ── 运行环境 ──
  if (!(await servers.eulaAccepted(id))) push({ severity: 'warn', type: 'eula', title: '还没有同意 Minecraft EULA', detail: '第一次开服前要你自己勾选同意', fix: { kind: 'eula' } });
  const l = meta.launch || {};
  const launchFile = l.argsFile ? path.join(dir, l.argsFile) : l.jar ? path.join(dir, l.jar) : '';
  if (!launchFile || !(await exists(launchFile))) push({ severity: 'crit', type: 'jar', title: '服务端程序不完整', detail: launchFile ? `找不到 ${path.relative(dir, launchFile)}` : '不知道怎么启动这个服务端', fix: { kind: 'reinstall' } });
  const badChar = servers.pathCharProblem(meta, dir);
  if (badChar) push({ severity: 'crit', type: 'path-char', title: `服务端路径里有不支持的符号（${badChar}）`, detail: 'Paper、Spigot、CraftBukkit 等服务端不支持路径里出现 ! 或 +。打开服务端文件夹，停服后改名去掉这两个符号（或删掉后换个名字新建）', fix: null });
  {
    // 白名单开着、名单是空的：谁都进不来（26.x 起原版新建的服务端默认就是这样）
    const { map } = await servers.readProps(id);
    if (map['white-list'] === 'true') {
      let wl = [];
      try { wl = JSON.parse(await require('fs').promises.readFile(path.join(dir, 'whitelist.json'), 'utf8')); } catch { wl = []; } // pitfall-ok：没有名单文件就是空的
      if (!Array.isArray(wl) || !wl.length) push({ severity: 'warn', type: 'whitelist', title: '白名单开着，名单是空的：谁都进不来', detail: '在右边的「服务端设置」里关掉白名单，或者开服后发 whitelist add 玩家名 把朋友加进去', fix: null });
    }
  }
  if (!running) {
    const { map } = await servers.readProps(id);
    const port = Number(map['server-port']) || 25565;
    if (!(await servers.portFree(port))) push({ severity: 'info', type: 'port', title: `端口 ${port} 被别的程序占着`, detail: '开服时会自动换一个空的端口，朋友要用新端口连', fix: null });
  }
  // Java：要的大版本 vs 选的
  // 只有指定了 Java 才要查（「自动」开服时会挑对的）；查版本要的 Java 可能要联网，最多等 5 秒，不让排查卡住
  if (meta.java && meta.java !== 'auto') try {
    const json = await Promise.race([install.mcJson(meta.mc), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000))]);
    const want = require('../versions').requiredJava(json).major;
    {
      const javas = await require('../java').detect();
      const j = javas.find((x) => x.path === meta.java || x.javaw === meta.java);
      if (!j) push({ severity: 'crit', type: 'java-missing', title: '选的 Java 找不到了', detail: meta.java, fix: { kind: 'java-auto' } });
      else if (j.major < want) push({ severity: 'crit', type: 'java-old', title: `Java ${j.major} 太旧`, detail: `${meta.mc} 要 Java ${want}`, fix: { kind: 'java-auto' } });
      else if (j.major > want && loaderOf(meta)) push({ severity: 'warn', type: 'java-new', title: `Java ${j.major} 比 ${meta.mc} 要的 Java ${want} 新`, detail: '有的加载器和 Mod 认不了太新的 Java，开不起来时改成「自动」', fix: { kind: 'java-auto' } });
    }
  } catch { /* 查不到版本信息（没网）就跳过 Java 这一项 */ }
  // 内存
  const max = require('./memory').effective(meta);
  // 最多能给到总内存的 90%（玩家自己定的）；占得太满只提醒
  if (max > totalMemMB() - 1024) push({ severity: 'warn', type: 'memory', title: `给服务端的内存（${Math.round(max / 102.4) / 10} GB）占了电脑的大部分内存`, detail: `电脑一共约 ${Math.round(totalMemMB() / 1024)} GB，系统和别的程序（包括游戏）可能不够用`, fix: { kind: 'memory' } });
  else if (!running && max > freeMemMB()) push({ severity: 'warn', type: 'memory', title: '电脑剩余的内存可能不够', detail: `现在还剩约 ${Math.round(freeMemMB() / 1024)} GB，服务端要 ${Math.round(max / 102.4) / 10} GB`, fix: { kind: 'memory' } });

  // ── Mod ──
  const list = await listServerMods(id);
  const enabled = list.filter((m) => m.enabled);
  const loader = loaderOf(meta);
  const t = servers.TYPES[meta.type] || {};
  if (!t.mods && enabled.length) {
    push({ severity: 'warn', type: 'no-loader', title: `${t.name || meta.type} 服务端不加载 Mod`, detail: `mods 文件夹里有 ${enabled.length} 个 Mod，不会生效（插件放 plugins 文件夹）`, files: enabled.map((m) => m.path), fix: null });
  }
  if (loader && enabled.length) {
    const { issues: found } = modIssues(enabled, loader, meta.mc);
    for (const i of found) push(i);
    // 只装在客户端的
    for (const m of enabled) {
      const j = modcheck.judge(m, null);
      if (j.verdict === 'client') push({ severity: 'crit', type: 'client-mod', title: `${nm(modLabel(m))} 只装在客户端`, detail: `${j.reasons.join('；')}。放在服务端上多半会开不起来`, files: [m.path], fix: { kind: 'disable', files: [m.path] } });
    }
  }
  // ── 插件 ──
  let pluginCount = 0;
  if (!t.plugins) {
    let pnames = [];
    try { pnames = (await fsp.readdir(pluginsDir(id))).filter((x) => /\.jar$/i.test(x)); } catch { pnames = []; } // pitfall-ok：没有 plugins 文件夹很正常
    if (pnames.length) push({ severity: 'warn', type: 'no-plugins', title: `${t.name || meta.type} 服务端不加载插件`, detail: `plugins 文件夹里有 ${pnames.length} 个插件，不会生效（要用插件需选 Paper、Purpur 等插件服或混合端）`, files: pnames.map((x) => path.join(pluginsDir(id), x)), fix: null });
  } else {
    try {
      const pcheck = await require('./plugins').checkInstalled(id);
      pluginCount = pcheck.count || 0;
      for (const pi of pcheck.issues || []) push(pi);
    } catch { /* pitfall-ok：读不到 plugins 就当没有 */ }
  }
  // ── 上次崩溃 ──
  const st = run.status(id);
  if (st.state === 'crashed' && st.crash) {
    for (const r of st.crash.reasons || []) {
      const fix = r.code === 'loader-ver' && meta.fromProfile ? { kind: 'downgrade-profile', profileId: meta.fromProfile } : null;
      push({ severity: 'crit', type: `crash-${r.code}`, title: `上次崩溃：${r.reason}`, detail: `办法：${r.fix}${r.mod ? `（可疑：${r.mod}）` : ''}`, fix });
    }
    if (!(st.crash.reasons || []).length && loader && enabled.length) push({ severity: 'info', type: 'crash-unknown', title: '上次崩溃没认出原因', detail: '可以用「二分排查」自动找出是哪个 Mod', fix: { kind: 'bisect' } });
  }
  const order = { crit: 0, warn: 1, info: 2 };
  issues.sort((x, y) => order[x.severity] - order[y.severity]);
  return { loader, mc: meta.mc, issues, count: enabled.length, pluginCount };
}

/** 停用 / 启用服务端目录里的 jar（改名 .disabled）：Mod 和插件共用同一校验逻辑；服务端要停着 */
async function toggleJars(rootDir, map, what) {
  const root = path.resolve(rootDir);
  let n = 0;
  for (const [p, on] of Object.entries(map || {})) {
    const full = path.resolve(p);
    if (path.dirname(full) !== root || !/\.jar(\.disabled)?$/i.test(full)) throw new Error(`只能改这个服务端 ${what} 文件夹里的文件`);
    const isOff = /\.disabled$/i.test(full);
    const target = on && isOff ? full.slice(0, -'.disabled'.length) : !on && !isOff ? `${full}.disabled` : full;
    if (target === full) continue;
    if (await exists(target)) throw new Error(`已经有一个「${path.basename(target)}」了，先删掉不要的那一份`);
    await renameRetry(full, target);
    n++;
  }
  return n;
}

/** 停用 / 启用服务端里的 Mod（改名 .disabled）。只认这个服务端 mods 文件夹里的文件；服务端要停着 */
async function setMods(id, map) {
  if (run.isRunning(id)) throw new Error('服务端还开着：先停服');
  return toggleJars(modsDir(id), map, 'mods');
}

/** 停用 / 启用服务端里的插件（改名 .disabled）。只认这个服务端 plugins 文件夹里的文件；服务端要停着 */
async function setPlugins(id, map) {
  if (run.isRunning(id)) throw new Error('服务端还开着：先停服');
  return toggleJars(pluginsDir(id), map, 'plugins');
}

/** 开一次服看能不能起来：等到「Done」算好、退出算崩；好了就停服。返回 { ok, reasons } */
async function trial(id, task, timeout = 300000) {
  await run.start(id, task);
  const t0 = Date.now();
  let st = run.status(id);
  while (st.state === 'starting' && Date.now() - t0 < timeout) {
    if (task && task.signal && task.signal.aborted) { run.stop(id, { force: true }); await run.waitStopped(id, 20000); throw abortError(); }
    await new Promise((r) => setTimeout(r, 1000)); // pitfall-ok：等服务端开好的轮询间隔
    st = run.status(id);
  }
  if (st.state === 'running') {
    run.stop(id);
    await run.waitStopped(id, 90000);
    return { ok: true };
  }
  if (st.state === 'starting') { run.stop(id, { force: true }); await run.waitStopped(id, 20000); return { ok: false, reasons: [{ reason: `${Math.round(timeout / 60000)} 分钟还没开好` }] }; }
  return { ok: false, reasons: (st.crash && st.crash.reasons) || [] };
}

/**
 * 二分排查（和游戏配置的一样的找法：找「最短的崩溃前缀」，能找出几个同时有问题的 Mod）。
 * 被别的 Mod 依赖的前置库不参与；停用一个 Mod 时把依赖它的也一起停用。结束后恢复原来的启用状态。
 */
async function bisect(id, task, onRound = () => {}) {
  if (run.isRunning(id)) throw new Error('服务端还开着：先停服再排查');
  if (!(await servers.eulaAccepted(id))) throw new Error('还没有同意 Minecraft EULA：先在服务端页面勾选同意');
  const meta = await servers.get(id);
  const loader = loaderOf(meta);
  if (!loader) throw new Error('这个服务端不加载 Mod，不用二分排查');
  const all = await listServerMods(id);
  const original = new Map(all.map((m) => [m.base, m.enabled]));
  const enabled = all.filter((m) => m.enabled);
  if (!enabled.length) throw new Error('服务端里没有启用的 Mod');
  const providers = buildIndex(enabled, loader);
  const depOf = (m) => Object.keys(section(m, loader, meta.mc).deps).map((d) => d.toLowerCase()).filter((d) => !(BUILTIN[loader] || []).includes(d));
  const libs = new Set();
  for (const m of enabled) for (const d of depOf(m)) for (const p of providers.get(d) || []) if (p && p !== m) libs.add(p.base);
  const suspects = enabled.filter((m) => !libs.has(m.base));
  const byBase = new Map(enabled.map((m) => [m.base, m]));
  const pathOf = async (base) => { const on = path.join(modsDir(id), base); return (await exists(on)) ? on : `${on}.disabled`; };
  const closure = (set) => {
    const d = new Set(set);
    let changed = true;
    while (changed) {
      changed = false;
      for (const m of enabled) {
        if (d.has(m.base)) continue;
        const broken = depOf(m).some((dep) => { const ps = (providers.get(dep) || []).filter(Boolean); return ps.length && ps.every((p) => d.has(p.base)); });
        if (broken) { d.add(m.base); changed = true; }
      }
    }
    return d;
  };
  const rounds = [];
  const total = Math.ceil(Math.log2(Math.max(2, suspects.length))) + 4;
  const test = async (disable, label) => {
    if (task && task.signal && task.signal.aborted) throw abortError();
    const d = closure(disable);
    const map = {};
    for (const m of enabled) map[await pathOf(m.base)] = !d.has(m.base);
    await setMods(id, map);
    const n = rounds.length + 1;
    if (task) task.update({ title: `服务端二分排查 · 第 ${n} 轮`, detail: `${label}（停用 ${d.size} 个 Mod）`, progress: Math.min(0.95, rounds.length / total) });
    onRound({ round: n, label, disabled: d.size, total });
    const r = await trial(id, task);
    rounds.push({ round: n, label, disabled: [...d].map((b) => modLabel(byBase.get(b))), ok: r.ok });
    onRound({ round: n, label, disabled: d.size, ok: r.ok, total, done: true });
    return r.ok;
  };
  const view = (b) => { const m = byBase.get(b); return { name: modLabel(m), file: m.base, id: m.id || '' }; };
  try {
    if (await test([], '现在的 Mod')) return { status: 'no-crash', rounds };
    const pool0 = suspects.map((m) => m.base);
    if (!pool0.length || !(await test(pool0, '停用所有普通 Mod'))) {
      return { status: 'not-in-mods', rounds, note: '停用所有普通 Mod 后还是起不来：问题可能在前置库、加载器、Java、配置文件或世界上' };
    }
    const culprits = [];
    let pool = pool0;
    for (let iter = 0; iter < 3 && pool.length; iter++) {
      if (iter > 0 && (await test(culprits, `停用已经找到的 ${culprits.length} 个后复查`))) break;
      let lo = 1;
      let hi = pool.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        const ok = await test([...pool.slice(mid), ...culprits], `只启用 ${mid} / ${pool.length} 个嫌疑 Mod`);
        if (ok) lo = mid + 1; else hi = mid;
      }
      const found = pool[lo - 1];
      culprits.push(found);
      pool = pool.filter((b) => b !== found);
    }
    const confirmed = await test(culprits, `验证：停用 ${nmJoin(culprits.map((b) => modLabel(byBase.get(b))))}`);
    return { status: confirmed ? 'found' : 'inconclusive', culprits: culprits.map(view), rounds, note: confirmed ? null : '停用这些 Mod 后还是起不来，可能还有别的问题（前置库、配置文件）' };
  } finally {
    // 恢复原来的启用状态（排查中途取消、出错也恢复）
    if (run.isRunning(id)) { run.stop(id, { force: true }); await run.waitStopped(id, 20000); }
    const restore = {};
    for (const [b, on] of original) restore[await pathOf(b)] = on;
    await setMods(id, restore).catch((e) => console.error('[server-bisect] 恢复失败', e.message));
  }
}

/** 判断一个远程 jar 元数据是否兼容目标加载器版本和 MC 版本 */
function fitsLoaderMeta(jarMeta, loaderKey, targetLoaderId, actualVer, mc) {
  if (!jarMeta || !jarMeta.byLoader) return false;
  const sec = section(jarMeta, loaderKey, mc);
  if (!sec || !Object.keys(sec.deps || {}).length && !Object.keys(jarMeta.byLoader).length) return false;
  if (sec.mc && !mcMatches(sec.mc, mc)) return false;
  const wantId = String(targetLoaderId || loaderKey || '').toLowerCase();
  const deps = sec.deps || {};
  for (const [k, ranges] of Object.entries(deps)) {
    if (String(k).toLowerCase() === wantId) {
      return versionInRanges(ranges, actualVer, sec.kind);
    }
  }
  return true;
}

/**
 * 反向推荐回游戏配置降级 Mod：
 * 从服务端最近崩溃 / 日志里找出要求更高加载器的 Mod，查对应客户端配置里同 ID Mod 的历史版本，
 * 通过远程 jar 元数据逐个验证最近兼容的版本并给出降级建议。
 */
async function recommendDowngrades(id, { deps = {} } = {}) {
  const srvApi = deps.servers || servers;
  const runApi = deps.run || run;
  const modsApi = deps.mods || require('../mods');
  const jarcheckApi = deps.jarcheck || require('../jarcheck');
  const crashApi = deps.crash || require('./crash');

  const meta = await srvApi.get(id);
  if (!meta.fromProfile) return { ok: false, reason: '这个服务端没有关联的游戏配置' };
  const loaderKey = loaderOf(meta);
  const st = runApi.status(id) || {};
  const fromCrash = [];
  for (const r of (st.crash && st.crash.reasons) || []) {
    if (Array.isArray(r.mismatches)) fromCrash.push(...r.mismatches);
  }
  let logText = ((runApi.lines && runApi.lines(id, { after: 0 }).lines) || []).map((x) => x.text).join('\n');
  if (!logText && st.crash && st.crash.tail) logText = st.crash.tail.join('\n');
  if (!logText) {
    try { logText = (await fsp.readFile(path.join(srvApi.dirOf(id), 'logs', 'latest.log'), 'utf8')).slice(0, 120000); } catch { /* 没有 latest.log */ } // pitfall-ok：没有日志不影响返回已有结果
  }
  const parsed = crashApi.parseLoaderMismatches(logText);
  const byMod = new Map();
  for (const x of [...fromCrash, ...parsed]) {
    const k = `${x.loader}:${String(x.modId).toLowerCase()}`;
    if (!byMod.has(k)) byMod.set(k, x);
  }
  const mismatches = [...byMod.values()].slice(0, 12);
  if (!mismatches.length) {
    return { ok: true, serverId: id, profileId: meta.fromProfile, actualLoader: null, items: [] };
  }

  let clientList = [];
  try { clientList = (await modsApi.listMods(meta.fromProfile, { withHash: true })).mods || []; } catch {
    return { ok: false, reason: `关联的游戏配置「${nm(meta.fromProfile)}」已经不在了` };
  }

  const items = new Array(mismatches.length);
  await pool(mismatches.map((mm, idx) => ({ mm, idx })), 4, async ({ mm, idx }) => {
    const idLo = String(mm.modId).toLowerCase();
    const cm = clientList.find((m) => (m.ids || []).some((x) => String(x).toLowerCase() === idLo) || String(m.id || '').toLowerCase() === idLo);
    if (!cm) {
      items[idx] = { modId: mm.modId, name: mm.modId, file: '', path: '', enabled: true, currentVersion: '', expectedRange: mm.expected, actualVersion: mm.actual, requiredLoader: mm.loader, recommended: null, status: 'missing-client', reason: '在对应的游戏配置里没找到这个 Mod' };
      return;
    }
    let hist = null;
    try { hist = await modsApi.listVersions(meta.fromProfile, cm.file); } catch { hist = null; }
    if (!hist || !hist.source || !hist.versions.length) {
      items[idx] = { modId: mm.modId, name: cm.name, file: cm.file, path: cm.path, enabled: cm.enabled, currentVersion: cm.version || '', expectedRange: mm.expected, actualVersion: mm.actual, requiredLoader: mm.loader, recommended: null, status: 'unidentified', reason: '没在 Modrinth / CurseForge 找到这个 Mod 的历史版本' };
      return;
    }
    const curIdx = hist.versions.findIndex((v) => v.current);
    const ordered = curIdx >= 0 ? [...hist.versions.slice(curIdx + 1), ...hist.versions.slice(0, curIdx)] : hist.versions;
    const candidates = ordered.filter((v) => !v.current && v.file && v.file.url).slice(0, 10);
    let picked = null;
    for (const cand of candidates) {
      const jm = await jarcheckApi.remoteMeta(cand.file).catch(() => null); // pitfall-ok：个别历史版本读不到元数据就继续探测下一候选版
      if (fitsLoaderMeta(jm, loaderKey || mm.loader, mm.loader, mm.actual, meta.mc)) {
        picked = { id: cand.id, number: cand.number, type: cand.type, published: cand.published, file: cand.file, raw: cand.raw };
        break;
      }
    }
    items[idx] = {
      modId: mm.modId,
      name: cm.name,
      file: cm.file,
      path: cm.path,
      enabled: cm.enabled,
      currentVersion: cm.version || hist.currentVersion || '',
      expectedRange: mm.expected,
      actualVersion: mm.actual,
      requiredLoader: mm.loader,
      recommended: picked,
      status: picked ? 'found' : 'not-found',
      reason: picked ? `兼容当前服务端 ${mm.loader} ${mm.actual}` : `最近 ${candidates.length} 个历史版本里没找到支持 ${mm.loader} ${mm.actual} 的版本`,
    };
  });

  return {
    ok: true,
    serverId: id,
    profileId: meta.fromProfile,
    actualLoader: mismatches[0] ? { type: mismatches[0].loader, version: mismatches[0].actual } : null,
    items,
  };
}

module.exports = { diagnose, bisect, setMods, setPlugins, listServerMods, loaderOf, trial, recommendDowngrades, fitsLoaderMeta };
