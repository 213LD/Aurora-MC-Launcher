'use strict';
/**
 * 服务端完整备份与恢复（存在各服务端目录内的 aurora-backups/）：
 * - 世界：主世界、_nether/_the_end、bukkit.yml 的 world-container，以及 Multiverse-Core / MyWorlds 注册表（worlds.yml）与含 level.dat 目录扫描兜底
 * - 权限：ops/whitelist/banned 名单、aurora-server.json 权限组快照、LuckPerms（H2/SQLite/YAML 与外置数据库提示及 /lp export 快照）、GroupManager、PermissionsEx
 * - 插件与核心配置：server.properties、Paper/Spigot/Purpur/混合端配置及 plugins/<插件> 配置目录，自动跳过网页地图大体积渲染瓦片（支持勾选）
 * - Mod 与插件 jar：可选包含 mods/*.jar 与 plugins/*.jar
 * 备份与恢复严格要求服务端已停止；恢复前自动打一份撤销备份；按 serverBackup（份数 + 单服上限）与 backup.maxAllGB（总占用上限）清理自动备份，手动备份永不自动删。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const config = require('../../engine/config');
const { safeJoin, under, replaceDir, writeFileSafe } = require('../../engine/fileops');
const { ZipWriter, ZipReader } = require('../../engine/zip');
const { exists, renameRetry, capMap, sleep } = require('../../engine/util');
const servers = require('./servers');
const run = require('./run');

const MANIFEST = 'aurora-server-backup.json';
const PERMS_SNAP = 'aurora-perms.json';
const FORMAT = 1;
const SKIP_LOCK = /(^|[\\/])session\.lock$/i;
const CORE_CONFIG_FILES = [
  'server.properties', 'bukkit.yml', 'spigot.yml', 'purpur.yml', 'arclight.conf',
  'commands.yml', 'permissions.yml', 'help.yml', 'pufferfish.yml', 'paper.yml',
];
const CORE_CONFIG_DIRS = ['config', 'defaultconfigs', 'kubejs', 'mohist-config'];
const CORE_PERM_FILES = ['ops.json', 'ops.txt', 'whitelist.json', 'white-list.txt', 'banned-players.json', 'banned-ips.json'];
const NON_WORLD_DIRS = new Set([
  'aurora-backups', 'logs', 'crash-reports', 'cache', 'caches', 'libraries',
  'mods', 'plugins', 'config', 'defaultconfigs', 'kubejs', 'mohist-config',
  '.fabric', '.mixin.out', 'versions',
]);
const MAP_TILE_RULES = [
  { plugin: 'bluemap', parts: ['web'] },
  { plugin: 'dynmap', parts: ['web', 'tiles'] },
  { plugin: 'squaremap', parts: ['web', 'tiles'] },
  { plugin: 'pl3xmap', parts: ['web', 'tiles'] },
];
const LOCAL_LP_STORAGES = new Set(['h2', 'sqlite', 'yaml', 'yaml-combined', 'json', 'hocon', 'toml', 'combined']);
const AUTO_PARTS = new Set(['worlds', 'perms', 'configs', 'mods']);
const AUTO_INTERVALS = new Set([0, 30, 60, 120, 360, 720, 1440, 2880, 4320, 7200, 10080, 20160, 43200]);

function normalizeAutoBackup(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const parts = Array.isArray(r.parts) ? [...new Set(r.parts.filter((p) => AUTO_PARTS.has(p)))] : [];
  const iv = Number(r.intervalMin) || 0;
  return {
    onStop: !!r.onStop,
    intervalMin: AUTO_INTERVALS.has(iv) ? iv : 0,
    parts: parts.length ? parts : ['worlds', 'perms', 'configs'],
    includeMapTiles: !!r.includeMapTiles,
  };
}

/** 计算下一次定时备份时间戳；按天备份会参考上次备份时间，跨重开服到期后延迟 1 分钟补备 */
function computeNextDue({ intervalMin, now = Date.now(), lastBackupAt = 0 }) {
  const iv = Number(intervalMin) || 0;
  if (!(iv > 0)) return 0;
  const intervalMs = iv * 60 * 1000;
  if (iv >= 1440 && Number(lastBackupAt) > 0) {
    return Math.max(now + 60 * 1000, Number(lastBackupAt) + intervalMs);
  }
  return now + intervalMs;
}

const backupsDirOf = (id) => path.join(servers.dirOf(id), 'aurora-backups');
const toPosix = (p) => String(p || '').replace(/\\/g, '/');

function stamp(d = new Date()) {
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}

function insideBackups(id, p, forRestore = false) {
  const root = path.resolve(backupsDirOf(id));
  if (typeof p !== 'string' || !p || path.resolve(p) === root || !under(p, root)) {
    throw new Error(forRestore ? '只能恢复这个服务端 aurora-backups 文件夹里的备份' : '只能删除这个服务端 aurora-backups 文件夹里的备份');
  }
}

async function dirSize(dir, filterFn = null) {
  let bytes = 0;
  let files = 0;
  const walk = async (d, relBase) => {
    for (const e of await fsp.readdir(d, { withFileTypes: true }).catch(() => [])) { // pitfall-ok：目录不可读时当成空
      if (e.isSymbolicLink() || SKIP_LOCK.test(e.name)) continue;
      const rel = relBase ? `${relBase}/${e.name}` : e.name;
      if (filterFn && !filterFn(rel, e)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p, rel);
      else if (e.isFile()) { files++; bytes += (await fsp.stat(p).catch(() => ({ size: 0 }))).size; } // pitfall-ok：读不了 size 当 0
    }
  };
  await walk(dir, '');
  return { bytes, files };
}

/** 从 bukkit.yml 读 settings.world-container（若有） */
async function readWorldContainer(dir) {
  let txt = '';
  try { txt = await fsp.readFile(path.join(dir, 'bukkit.yml'), 'utf8'); } catch { return ''; } // pitfall-ok：非 Bukkit/Paper 系没有 bukkit.yml
  const m = /^settings:\s*\r?\n((?:[ \t]+[^\r\n]*\r?\n?)*)/m.exec(txt);
  if (!m) return '';
  const w = /^[ \t]+world-container:\s*['"]?([^'"#\r\n]+)['"]?/m.exec(m[1]);
  const val = w ? w[1].trim() : '';
  if (!val || val === '.' || val === './') return '';
  try {
    const abs = safeJoin(dir, val, 'world-container');
    return toPosix(path.relative(dir, abs));
  } catch { return ''; }
}

/** 从 Multiverse-Core / MyWorlds 的 worlds.yml 提取已登记世界名 */
async function readMultiWorldRegistries(dir) {
  const registered = new Set();
  const registries = [];

  const mvRel = 'plugins/Multiverse-Core/worlds.yml';
  const mvPath = path.join(dir, mvRel);
  if (await exists(mvPath)) {
    registries.push(mvRel);
    const txt = await fsp.readFile(mvPath, 'utf8').catch(() => ''); // pitfall-ok：yml 损坏时跳过解析，仍保底带回文件本身
    const block = /^worlds:\s*\r?\n((?:[ \t]+[^\r\n]*\r?\n?|[\r\n])*)/m.exec(txt);
    if (block) {
      for (const l of block[1].split(/\r?\n/)) {
        const km = /^ {2}([^:#\s][^:\r\n]*):\s*(?:#.*)?$/.exec(l);
        if (km) registered.add(km[1].replace(/^['"]|['"]$/g, '').trim());
      }
    }
  }

  const mwRel = 'plugins/MyWorlds/worlds.yml';
  const mwPath = path.join(dir, mwRel);
  if (await exists(mwPath)) {
    registries.push(mwRel);
    const txt = await fsp.readFile(mwPath, 'utf8').catch(() => ''); // pitfall-ok：同上
    for (const l of txt.split(/\r?\n/)) {
      const km = /^([^#\s][^:\r\n]*):\s*(?:#.*)?$/.exec(l);
      if (km) registered.add(km[1].replace(/^['"]|['"]$/g, '').trim());
    }
  }
  return { registered, registries };
}

/** 发现服务端全部世界（含主世界、_nether/_the_end、world-container、多世界插件与任意 level.dat 目录） */
async function discoverWorlds(id) {
  const dir = servers.dirOf(id);
  const { map } = await servers.readProps(id);
  const levelName = path.basename(map['level-name'] || 'world');
  const containerRel = await readWorldContainer(dir);
  const { registered, registries } = await readMultiWorldRegistries(dir);

  const roots = [{ relBase: '', abs: dir }];
  if (containerRel) roots.push({ relBase: containerRel, abs: path.join(dir, containerRel) });

  const worlds = [];
  const seenRel = new Set();
  for (const r of roots) {
    const list = await fsp.readdir(r.abs, { withFileTypes: true }).catch(() => []); // pitfall-ok：world-container 尚未生成时跳过
    for (const e of list) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      if (e.name.startsWith('.aurora') || (!r.relBase && NON_WORLD_DIRS.has(e.name.toLowerCase()))) continue;
      const wAbs = path.join(r.abs, e.name);
      if (!(await exists(path.join(wAbs, 'level.dat')))) continue;
      const rel = r.relBase ? toPosix(path.join(r.relBase, e.name)) : e.name;
      if (seenRel.has(rel.toLowerCase())) continue;
      seenRel.add(rel.toLowerCase());
      const kind = e.name === levelName ? 'primary'
        : (e.name === `${levelName}_nether` || e.name === `${levelName}_the_end`) ? 'dimension'
          : registered.has(e.name) ? 'plugin' : 'other';
      const hasDims = (await exists(path.join(wAbs, 'DIM-1')))
        || (await exists(path.join(wAbs, 'DIM1')))
        || (await exists(path.join(wAbs, 'dimensions')));
      const sz = await dirSize(wAbs);
      worlds.push({ name: e.name, rel, kind, hasDims, size: sz.bytes, files: sz.files });
    }
  }
  const order = { primary: 0, dimension: 1, plugin: 2, other: 3 };
  worlds.sort((a, b) => (order[a.kind] - order[b.kind]) || a.name.localeCompare(b.name));
  return { worlds, registries, levelName, worldContainer: containerRel };
}

/** 扫描某个目录下的 .json.gz 导出快照（如 /lp export） */
async function findLpSnapshots(dirAbs, relPrefix) {
  const out = [];
  for (const e of await fsp.readdir(dirAbs, { withFileTypes: true }).catch(() => [])) { // pitfall-ok：读不到目录跳过
    if (!e.isFile() || !/\.json\.gz$/i.test(e.name)) continue;
    const st = await fsp.stat(path.join(dirAbs, e.name)).catch(() => null); // pitfall-ok：文件瞬间消失跳过
    if (st) out.push({ name: e.name, rel: toPosix(path.join(relPrefix, e.name)), size: st.size, mtime: st.mtimeMs });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** 识别权限插件及其存储方式 */
async function inspectPerms(id) {
  const dir = servers.dirOf(id);
  const coreFiles = [];
  for (const f of CORE_PERM_FILES) if (await exists(path.join(dir, f))) coreFiles.push(f);

  const lpCandidates = [
    { rel: 'plugins/LuckPerms', cfg: 'config.yml' },
    { rel: 'config/luckperms', cfg: 'luckperms.conf' },
  ];
  let lp = { present: false, dirRel: '', storage: 'none', method: '', snapshots: [] };
  for (const c of lpCandidates) {
    const abs = path.join(dir, c.rel);
    if (!(await exists(abs))) continue;
    const cfgTxt = await fsp.readFile(path.join(abs, c.cfg), 'utf8').catch(() => ''); // pitfall-ok：没有或读不到配置时按默认 h2
    const m = /^\s*storage-method\s*[:=]\s*['"]?([a-z0-9_-]+)['"]?/im.exec(cfgTxt);
    const method = (m ? m[1] : 'h2').toLowerCase();
    const isLocal = LOCAL_LP_STORAGES.has(method);
    const snapshots = await findLpSnapshots(abs, c.rel);
    lp = { present: true, dirRel: c.rel, storage: isLocal ? 'local' : 'external', method, snapshots };
    break;
  }

  const gmPresent = await exists(path.join(dir, 'plugins/GroupManager'));
  const pexPresent = await exists(path.join(dir, 'plugins/PermissionsEx'));
  const detectedPlugin = lp.present ? 'luckperms' : gmPresent ? 'groupmanager' : pexPresent ? 'pex' : null;
  return {
    coreFiles,
    luckperms: lp,
    groupmanager: { present: gmPresent, dirRel: gmPresent ? 'plugins/GroupManager' : '' },
    pex: { present: pexPresent, dirRel: pexPresent ? 'plugins/PermissionsEx' : '' },
    hasExternalDb: lp.present && lp.storage === 'external',
    detectedPlugin,
  };
}

/** 开服且就绪状态下触发 /lp export 导出一份权限快照 */
async function exportLuckPerms(id) {
  if (!run.isRunning(id) || !run.status(id).ready) throw new Error('需要先开服且等到启动完成（Done）后，才能执行 /lp export 导出权限快照');
  const p = await inspectPerms(id);
  if (!p.luckperms.present) throw new Error('这个服务端没有安装 LuckPerms');
  const dir = servers.dirOf(id);
  const lpDir = path.join(dir, p.luckperms.dirRel);
  const before = new Set((await fsp.readdir(lpDir).catch(() => [])).filter((x) => /\.json\.gz$/i.test(x))); // pitfall-ok：读取已有快照列表失败按空集合
  const snapBase = `aurora-lp-${stamp()}`;
  const t0 = Date.now();
  run.command(id, `lp export ${snapBase}`);
  for (let i = 0; i < 16; i++) {
    await sleep(500); // pitfall-ok：等待插件异步写盘
    const exact = path.join(lpDir, `${snapBase}.json.gz`);
    if (await exists(exact)) {
      const st = await fsp.stat(exact);
      return { name: path.basename(exact), rel: toPosix(path.join(p.luckperms.dirRel, path.basename(exact))), size: st.size };
    }
    for (const f of await fsp.readdir(lpDir).catch(() => [])) { // pitfall-ok：轮询目录等插件输出
      if (!/\.json\.gz$/i.test(f) || before.has(f)) continue;
      const full = path.join(lpDir, f);
      const st = await fsp.stat(full).catch(() => null); // pitfall-ok：文件写入中跳过
      if (st && st.mtimeMs >= t0 - 1000 && st.size > 0) return { name: f, rel: toPosix(path.join(p.luckperms.dirRel, f)), size: st.size };
    }
  }
  throw new Error('已发送 lp export 命令，但 8 秒内没在 LuckPerms 目录看到生成的 .json.gz 文件；请检查控制台是否已成功安装 LuckPerms 并查看输出');
}

/** 在目录里不区分大小写逐段查找子路径 */
async function findCiPath(rootAbs, segs) {
  let cur = rootAbs;
  const matched = [];
  for (const seg of segs) {
    const entries = await fsp.readdir(cur, { withFileTypes: true }).catch(() => []); // pitfall-ok：插件或网页地图子目录不存在直接跳过
    const hit = entries.find((e) => e.isDirectory() && e.name.toLowerCase() === seg.toLowerCase());
    if (!hit) return null;
    cur = path.join(cur, hit.name);
    matched.push(hit.name);
  }
  return { abs: cur, rel: matched.join('/') };
}

/** 扫描核心配置、插件配置目录，以及体积较大的网页地图渲染瓦片目录 */
async function inspectConfigs(id) {
  const dir = servers.dirOf(id);
  const files = [];
  for (const f of CORE_CONFIG_FILES) if (await exists(path.join(dir, f))) files.push(f);
  const dirs = [];
  for (const d of CORE_CONFIG_DIRS) if (await exists(path.join(dir, d))) dirs.push(d);

  const pluginsAbs = path.join(dir, 'plugins');
  const pluginDirs = [];
  for (const e of await fsp.readdir(pluginsAbs, { withFileTypes: true }).catch(() => [])) { // pitfall-ok：纯原版/纯Mod服没有 plugins 文件夹很正常
    if (!e.isDirectory() || e.isSymbolicLink() || e.name.startsWith('.aurora')) continue;
    pluginDirs.push(`plugins/${e.name}`);
  }

  const mapTiles = [];
  for (const rule of MAP_TILE_RULES) {
    const hit = await findCiPath(pluginsAbs, [rule.plugin, ...rule.parts]);
    if (!hit) continue;
    const sz = await dirSize(hit.abs);
    if (sz.bytes > 0) mapTiles.push({ plugin: rule.plugin, rel: `plugins/${hit.rel}`, size: sz.bytes, files: sz.files });
  }

  const modsAbs = path.join(dir, 'mods');
  const hasModFiles = (await fsp.readdir(modsAbs).catch(() => [])).some((f) => /\.jar(\.disabled)?$/i.test(f)); // pitfall-ok：没有 mods 文件夹当 false
  const hasPluginJars = (await fsp.readdir(pluginsAbs).catch(() => [])).some((f) => /\.jar(\.disabled)?$/i.test(f)); // pitfall-ok：没有 plugins 文件夹当 false
  return { files, dirs, pluginDirs, mapTiles, hasMods: hasModFiles || hasPluginJars };
}

/** 界面备份面板总览检查 */
async function inspect(id) {
  const meta = await servers.get(id);
  const [wd, perms, configs] = await Promise.all([discoverWorlds(id), inspectPerms(id), inspectConfigs(id)]);
  return {
    id,
    type: meta.type,
    mc: meta.mc,
    running: run.isRunning(id),
    ready: run.status(id).ready,
    worlds: wd.worlds,
    registries: wd.registries,
    worldContainer: wd.worldContainer,
    perms,
    configs,
  };
}

/** 创建服务端完整备份（live=true 用于运行期间定时热备，自动触发 save-off / save-all / save-on） */
async function create(id, opts = {}, task) {
  const live = !!opts.live;
  if (!live && run.isRunning(id)) throw new Error('服务端还开着：先停服再备份');
  const meta = await servers.get(id);
  const dir = servers.dirOf(id);
  const reqParts = Array.isArray(opts.parts) && opts.parts.length ? opts.parts : ['worlds', 'perms', 'configs'];
  const includeMapTiles = !!opts.includeMapTiles;

  let pausedSave = false;
  if (live && run.isRunning(id) && run.status(id).ready) {
    try {
      await run.query(id, ['save-off', 'save-all flush'], /Saved the (?:game|world)|All chunks are saved/i, 4000);
      pausedSave = true;
    } catch { pausedSave = false; } // pitfall-ok：热备刷盘超时仍继续尝试打包
  }

  let entryFile;
  try {
    const [wd, perms, configs] = await Promise.all([discoverWorlds(id), inspectPerms(id), inspectConfigs(id)]);
    const pickWorlds = Array.isArray(opts.worlds) ? wd.worlds.filter((w) => opts.worlds.includes(w.rel) || opts.worlds.includes(w.name)) : wd.worlds;
    const tilePrefixes = includeMapTiles ? [] : configs.mapTiles.map((t) => t.rel.toLowerCase());
    const isExcludedTile = (relPosix) => {
      const lo = relPosix.toLowerCase();
      return tilePrefixes.some((p) => lo === p || lo.startsWith(`${p}/`));
    };

    const bDir = backupsDirOf(id);
    await fsp.mkdir(bDir, { recursive: true });
    const scopeTag = reqParts.length === 1 ? reqParts[0] : reqParts.length >= 3 ? 'full' : reqParts.join('+');
    const auto = opts.auto ? String(opts.auto).replace(/[^a-z0-9-]/gi, '') : '';
    let base = `${stamp()}-${scopeTag}${auto ? `-auto-${auto}` : ''}`;
    for (let i = 2; (await exists(path.join(bDir, `${base}.zip`))) || (await exists(path.join(bDir, `${base}.zip.part`))); i++) {
      base = `${base.replace(/_\d+$/, '')}_${i}`;
    }
    const file = path.join(bDir, `${base}.zip`);
    const part = `${file}.part`;
    const w = await ZipWriter.create(part);
    const addedFiles = new Set();
    const includedParts = new Set();
    const signal = task && task.signal;

    const addOneFile = async (rel) => {
      const posixRel = toPosix(rel);
      const zPath = `data/${posixRel}`;
      if (addedFiles.has(zPath)) return;
      const abs = safeJoin(dir, posixRel, '服务端文件');
      if (!(await exists(abs))) return;
      addedFiles.add(zPath);
      await w.addFile(zPath, abs, { signal });
    };
    const addOneDir = async (rel, extraFilter = null) => {
      const posixRel = toPosix(rel);
      const abs = safeJoin(dir, posixRel, '服务端目录');
      if (!(await exists(abs))) return 0;
      let cnt = 0;
      await w.addDir(`data/${posixRel}`, abs, (zName, dirent) => {
        const zPath = toPosix(zName);
        const fullPosix = zPath.startsWith('data/') ? zPath.slice(5) : zPath;
        if (SKIP_LOCK.test(fullPosix) || /^aurora-backups(?:\/|$)/i.test(fullPosix) || /\.aurora-tmp/i.test(fullPosix)) return false;
        if (live && /\.(lock|lck)$/i.test(fullPosix)) return false;
        if (isExcludedTile(fullPosix)) return false;
        if (extraFilter && !extraFilter(fullPosix, dirent)) return false;
        if (addedFiles.has(zPath)) return false;
        if (!dirent || !dirent.isDirectory()) addedFiles.add(zPath);
        cnt++;
        return true;
      }, { signal, onFile: (n) => { if (task) task.update({ detail: `备份 ${n}`, progress: -1 }); } });
      return cnt;
    };

    try {
      if (reqParts.includes('worlds')) {
        for (const world of pickWorlds) {
          if (task) task.update({ detail: `备份世界「${world.name}」…`, progress: -1 });
          await addOneDir(world.rel);
          includedParts.add('worlds');
        }
        for (const reg of wd.registries) {
          await addOneFile(reg);
          includedParts.add('worlds');
        }
      }
      if (reqParts.includes('perms')) {
        for (const cf of perms.coreFiles) await addOneFile(cf);
        if (perms.luckperms.present && perms.luckperms.storage === 'local') await addOneDir(perms.luckperms.dirRel);
        else if (perms.luckperms.present) {
          for (const s of perms.luckperms.snapshots) await addOneFile(s.rel);
        }
        if (perms.groupmanager.present) await addOneDir(perms.groupmanager.dirRel);
        if (perms.pex.present) await addOneDir(perms.pex.dirRel);
        const permsSnap = { owner: meta.owner || '', ownerOpped: !!meta.ownerOpped, perms: meta.perms || null, firstSetupDone: !!meta.firstSetupDone };
        await w.addBuffer(PERMS_SNAP, Buffer.from(JSON.stringify(permsSnap, null, 2)));
        includedParts.add('perms');
      }
      if (reqParts.includes('configs')) {
        for (const cf of configs.files) { await addOneFile(cf); includedParts.add('configs'); }
        for (const cd of configs.dirs) { await addOneDir(cd); includedParts.add('configs'); }
        for (const pd of configs.pluginDirs) { await addOneDir(pd); includedParts.add('configs'); }
      }
      if (reqParts.includes('mods')) {
        if (await exists(path.join(dir, 'mods'))) { await addOneDir('mods'); includedParts.add('mods'); }
        for (const e of await fsp.readdir(path.join(dir, 'plugins'), { withFileTypes: true }).catch(() => [])) { // pitfall-ok：没有 plugins 文件夹跳过
          if (e.isFile() && /\.jar(\.disabled)?$/i.test(e.name)) { await addOneFile(`plugins/${e.name}`); includedParts.add('mods'); }
        }
      }

      if (!includedParts.size) throw new Error('所选模块下没有可以备份的文件');

      const manifest = {
        format: FORMAT,
        server: id,
        type: meta.type,
        mc: meta.mc,
        createdAt: Date.now(),
        parts: [...includedParts],
        worlds: reqParts.includes('worlds') ? pickWorlds.map((x) => ({ name: x.name, rel: x.rel, kind: x.kind })) : [],
        worldRegistries: reqParts.includes('worlds') ? wd.registries : [],
        permsInfo: reqParts.includes('perms') ? { plugin: perms.detectedPlugin, externalDb: perms.hasExternalDb, externalMethod: perms.luckperms.method } : null,
        excludedMapTiles: reqParts.includes('configs') && !includeMapTiles ? configs.mapTiles.map((t) => ({ rel: t.rel, size: t.size })) : [],
        includeMapTiles,
        auto: auto || null,
        note: String(opts.note || '').slice(0, 200),
        contentSize: w.entries.reduce((s, e) => s + e.size, 0),
      };
      await w.addBuffer(MANIFEST, Buffer.from(JSON.stringify(manifest, null, 2)));
      await w.close();
      await renameRetry(part, file);
    } catch (e) {
      await w.abort().catch(() => {}); // pitfall-ok：中止损坏的临时 zip，原错误继续抛出
      await fsp.rm(part, { force: true }).catch(() => {}); // pitfall-ok：删除写到一半的 .part 临时文件
      throw e;
    }
    entryFile = file;

    if (auto) {
      await pruneServer(id).catch((e) => console.warn('[serverbackup] 修剪服务端备份失败', e.message));
      await pruneGlobalTotal().catch((e) => console.warn('[serverbackup] 修剪全局备份失败', e.message));
    }
  } finally {
    if (pausedSave && run.isRunning(id)) {
      try { run.command(id, 'save-on'); } catch { /* pitfall-ok：服务端刚好退出时不需要再发 save-on */ }
    }
  }
  return entryOf(id, entryFile);
}

const entryCache = new Map();

async function entryOf(id, file) {
  const st = await fsp.stat(file);
  const hit = entryCache.get(file);
  if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.entry;
  const name = path.basename(file);
  let m = null;
  let legacyWorlds = [];
  try {
    const z = await ZipReader.open(file);
    try {
      const txt = await z.readText(MANIFEST).catch(() => null); // pitfall-ok：兼容旧版无清单的世界备份 zip
      if (txt) m = JSON.parse(txt);
      else {
        const roots = new Set(z.entries.map((e) => e.name.split('/')[0]).filter(Boolean));
        legacyWorlds = [...roots].map((r) => ({ name: r, rel: r, kind: 'primary' }));
      }
    } finally { await z.close(); }
  } catch { m = null; }
  const autoMatch = /-auto-([a-z0-9-]+)/i.exec(name);
  const entry = m ? {
    file, name, serverId: id, size: st.size, createdAt: m.createdAt || st.mtimeMs,
    parts: m.parts || [], worlds: m.worlds || [], worldRegistries: m.worldRegistries || [],
    permsInfo: m.permsInfo || null, excludedMapTiles: m.excludedMapTiles || [], includeMapTiles: !!m.includeMapTiles,
    auto: m.auto || (autoMatch && autoMatch[1]) || null, note: m.note || '', contentSize: m.contentSize || 0, legacy: false,
  } : legacyWorlds.length ? {
    file, name, serverId: id, size: st.size, createdAt: st.mtimeMs,
    parts: ['worlds'], worlds: legacyWorlds, worldRegistries: [], permsInfo: null, excludedMapTiles: [],
    auto: /-(sync|auto)/i.test(name) ? 'sync' : null, note: '', contentSize: st.size, legacy: true,
  } : {
    file, name, serverId: id, size: st.size, createdAt: st.mtimeMs,
    parts: [], worlds: [], worldRegistries: [], auto: autoMatch && autoMatch[1], note: '', broken: true,
  };
  entryCache.set(file, { mtime: st.mtimeMs, size: st.size, entry });
  capMap(entryCache, 1000);
  return entry;
}

/** 列出某服务端的全部完整备份（新到旧） */
async function list(id) {
  await servers.get(id);
  const bDir = backupsDirOf(id);
  const out = [];
  for (const e of await fsp.readdir(bDir, { withFileTypes: true }).catch(() => [])) { // pitfall-ok：还没有备份目录时返回空列表
    if (e.isFile() && /\.zip$/i.test(e.name)) out.push(await entryOf(id, path.join(bDir, e.name)).catch(() => null)); // pitfall-ok：跳过读取异常的条目
  }
  return out.filter(Boolean).sort((a, b) => b.createdAt - a.createdAt);
}

/** 从 zip 提取某前缀下所有文件到目标目录 */
async function extractZipPrefix(zip, prefix, destDir, signal, filterFn = null) {
  const pre = prefix ? `${toPosix(prefix).replace(/\/+$/, '')}/` : '';
  let count = 0;
  for (const e of zip.entries) {
    if (signal && signal.aborted) throw new Error('已取消');
    if (e.isDirectory || !e.name.startsWith(pre)) continue;
    const rel = e.name.slice(pre.length);
    if (!rel || (filterFn && !filterFn(rel))) continue;
    let to;
    try { to = safeJoin(destDir, rel, '服务端备份'); } catch { continue; }
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await zip.extractTo(e, to);
    count++;
  }
  return count;
}

/** 恢复服务端备份（需停服；覆盖前自动打撤销备份） */
async function restore(id, file, opts = {}, task) {
  if (run.isRunning(id)) throw new Error('服务端还开着：先停服再恢复备份');
  const dir = servers.dirOf(id);
  insideBackups(id, file, true);
  const entry = await entryOf(id, file);
  if (entry.broken) throw new Error('这个备份文件损坏了，读不出内容');

  const wantParts = (Array.isArray(opts.parts) && opts.parts.length ? opts.parts : entry.parts).filter((p) => entry.parts.includes(p));
  const pickWorlds = Array.isArray(opts.worlds) ? entry.worlds.filter((w) => opts.worlds.includes(w.rel) || opts.worlds.includes(w.name)) : entry.worlds;
  if (!wantParts.length || (wantParts.length === 1 && wantParts[0] === 'worlds' && !pickWorlds.length)) {
    throw new Error('没有选要恢复的内容');
  }

  // 安全检查所有路径都在服务端目录内
  for (const w of pickWorlds) safeJoin(dir, w.rel, '世界路径');
  for (const reg of entry.worldRegistries || []) safeJoin(dir, reg, '多世界配置路径');

  let undo = null;
  if (!opts.noAuto) {
    if (task) task.update({ detail: '恢复前先备份当前服务端状态…', progress: -1 });
    try {
      undo = await create(id, { parts: wantParts, worlds: pickWorlds.map((w) => w.rel), includeMapTiles: false, auto: 'restore', note: `恢复 ${entry.name} 前自动保留` });
    } catch (e) {
      if (!/没有可以备份/.test(e.message)) throw new Error(`恢复前自动备份失败，已中止恢复：${e.message}`);
    }
  }

  const z = await ZipReader.open(file);
  const signal = task && task.signal;
  const dataPrefix = entry.legacy ? '' : 'data/';
  const out = { worlds: [], registries: [], permsRestored: false, files: 0, dirs: [], undo: undo ? undo.file : null };
  try {
    if (wantParts.includes('worlds')) {
      let i = 0;
      for (const w of pickWorlds) {
        if (task) task.update({ detail: `恢复世界「${w.name}」（${++i}/${pickWorlds.length}）`, progress: i / (pickWorlds.length + 1) });
        const target = safeJoin(dir, w.rel, '世界路径');
        await replaceDir(target, (tmpDir) => extractZipPrefix(z, `${dataPrefix}${w.rel}`, tmpDir, signal));
        out.worlds.push(w.rel);
      }
      for (const reg of entry.worldRegistries || []) {
        const ze = z.getEntry(`${dataPrefix}${reg}`);
        if (!ze) continue;
        const buf = await z.read(ze);
        await writeFileSafe(safeJoin(dir, reg, '多世界配置'), buf);
        out.registries.push(reg);
      }
    }

    if (wantParts.includes('perms')) {
      if (task) task.update({ detail: '恢复权限数据…', progress: -1 });
      for (const cf of CORE_PERM_FILES) {
        const ze = z.getEntry(`data/${cf}`);
        if (!ze) continue;
        await writeFileSafe(safeJoin(dir, cf, '权限名单'), await z.read(ze));
        out.files++;
      }
      for (const permRel of ['plugins/LuckPerms', 'config/luckperms', 'plugins/GroupManager', 'plugins/PermissionsEx']) {
        if (!z.entries.some((e) => !e.isDirectory && e.name.startsWith(`data/${permRel}/`))) continue;
        await replaceDir(safeJoin(dir, permRel, '权限插件目录'), (tmpDir) => extractZipPrefix(z, `data/${permRel}`, tmpDir, signal));
        out.dirs.push(permRel);
      }
      const snapZe = z.getEntry(PERMS_SNAP);
      if (snapZe) {
        const snap = JSON.parse((await z.read(snapZe)).toString('utf8'));
        await servers.update(id, (m) => ({
          ...m,
          owner: snap.owner || m.owner || '',
          ownerOpped: !!snap.ownerOpped,
          ...(snap.perms ? { perms: snap.perms } : {}),
          firstSetupDone: snap.firstSetupDone != null ? !!snap.firstSetupDone : m.firstSetupDone,
        }));
      }
      out.permsRestored = true;
    }

    if (wantParts.includes('configs')) {
      if (task) task.update({ detail: '恢复配置与插件设置…', progress: -1 });
      for (const cf of CORE_CONFIG_FILES) {
        const ze = z.getEntry(`data/${cf}`);
        if (!ze) continue;
        await writeFileSafe(safeJoin(dir, cf, '配置文件'), await z.read(ze));
        out.files++;
      }
      for (const cd of CORE_CONFIG_DIRS) {
        if (!z.entries.some((e) => !e.isDirectory && e.name.startsWith(`data/${cd}/`))) continue;
        await replaceDir(safeJoin(dir, cd, '配置目录'), (tmpDir) => extractZipPrefix(z, `data/${cd}`, tmpDir, signal));
        out.dirs.push(cd);
      }
      // 插件配置文件夹（保留各插件 jar 及网页地图未包含的渲染缓存目录）
      const plugMap = new Set();
      for (const ze of z.entries) {
        if (ze.isDirectory || !ze.name.startsWith('data/plugins/')) continue;
        const rest = ze.name.slice('data/plugins/'.length);
        const top = rest.split('/')[0];
        if (!top || rest === top || /\.jar(\.disabled)?$/i.test(rest)) continue;
        plugMap.add(top);
      }
      for (const sub of plugMap) {
        const targetSub = safeJoin(dir, `plugins/${sub}`, '插件配置目录');
        // 单独解压更新覆盖文件，避免把未备份的网页地图渲染缓存（如 web/）清空
        out.files += await extractZipPrefix(z, `data/plugins/${sub}`, targetSub, signal);
        out.dirs.push(`plugins/${sub}`);
      }
    }

    if (wantParts.includes('mods')) {
      if (task) task.update({ detail: '恢复 Mod 与插件 jar…', progress: -1 });
      if (z.entries.some((e) => !e.isDirectory && e.name.startsWith('data/mods/'))) {
        await replaceDir(safeJoin(dir, 'mods', 'Mod 目录'), (tmpDir) => extractZipPrefix(z, 'data/mods', tmpDir, signal));
        out.dirs.push('mods');
      }
      for (const ze of z.entries) {
        if (ze.isDirectory || !ze.name.startsWith('data/plugins/')) continue;
        const rest = ze.name.slice('data/plugins/'.length);
        if (rest.includes('/') || !/\.jar(\.disabled)?$/i.test(rest)) continue;
        await writeFileSafe(safeJoin(dir, `plugins/${rest}`, '插件 jar'), await z.read(ze));
        out.files++;
      }
    }
  } finally {
    await z.close().catch(() => {}); // pitfall-ok：关闭只读 zip 句柄
  }
  return out;
}

/** 删除一条服务端备份文件 */
async function remove(id, file) {
  insideBackups(id, file, false);
  await fsp.rm(file, { force: true });
  entryCache.delete(file);
  return true;
}

/** 按服务端自动备份配置（保留份数 + 单服空间上限）清理单个服务端的自动备份，手动备份永不动 */
async function pruneServer(id, overrideCfg = null) {
  const sCfg = { ...((config.get() && config.get().serverBackup) || {}), ...(overrideCfg || {}) };
  const keep = Math.max(1, Number(sCfg.keepAuto) || 5);
  const capBytes = Number(sCfg.maxBytes) > 0 ? Number(sCfg.maxBytes) : Math.max(1, Number(sCfg.maxPerServerGB) || 10) * 1024 ** 3;
  const all = await list(id).catch(() => []); // pitfall-ok：读取列表失败时不删文件
  const autos = all.filter((e) => e.auto && !e.broken).sort((a, b) => b.createdAt - a.createdAt);
  const removed = [];
  const kept = [];
  autos.forEach((e, idx) => {
    if (idx >= keep) removed.push(e);
    else kept.push(e);
  });
  let total = kept.reduce((s, e) => s + (e.size || 0), 0);
  for (let i = kept.length - 1; i >= 0 && total > capBytes; i--) {
    removed.push(kept[i]);
    total -= kept[i].size || 0;
  }
  for (const r of removed) {
    await fsp.rm(r.file, { force: true }).catch(() => {}); // pitfall-ok：清理过期自动备份 zip
    entryCache.delete(r.file);
  }
  return removed.map((r) => r.file);
}

async function pruneAllServers() {
  const listSrv = await servers.list();
  const removed = [];
  for (const s of listSrv) removed.push(...(await pruneServer(s.id)));
  return removed;
}

/** 汇总所有服务端备份（及兼容老版本的 aurora-backups 目录）占用 */
async function usageAll() {
  const listSrv = await servers.list();
  let total = 0;
  let autoSize = 0;
  let autoCount = 0;
  let count = 0;
  const items = [];
  for (const s of listSrv) {
    const entries = await list(s.id).catch(() => []); // pitfall-ok：个别服务端读不了跳过
    let sTotal = 0;
    let sAuto = 0;
    let sAutoCount = 0;
    for (const e of entries) {
      sTotal += e.size || 0;
      if (e.auto) { sAuto += e.size || 0; sAutoCount++; }
    }
    total += sTotal;
    autoSize += sAuto;
    autoCount += sAutoCount;
    count += entries.length;
    if (entries.length) items.push({ id: s.id, total: sTotal, autoSize: sAuto, autoCount: sAutoCount, count: entries.length });
  }
  return { total, autoSize, autoCount, count, servers: items.sort((a, b) => b.total - a.total) };
}

/** 汇总客户端 + Mod 旧版 + 服务端的全盘备份占用 */
async function allUsage() {
  const client = await require('../backup').usage();
  const modRevs = await require('../modrevs').usage();
  const srv = await usageAll();
  return {
    client,
    modRevs,
    servers: srv,
    total: (client.total || 0) + (modRevs.total || 0) + (srv.total || 0),
    autoTotal: (client.autoSize || 0) + (modRevs.total || 0) + (srv.autoSize || 0),
  };
}

/** 清理全部服务端或指定服务端的自动（或全部）备份 */
async function cleanServers({ serverId = null, autoOnly = true } = {}) {
  const targets = serverId ? [{ id: serverId }] : await servers.list();
  let n = 0;
  for (const s of targets) {
    for (const e of await list(s.id).catch(() => [])) { // pitfall-ok：目录不存在视为 0
      if (autoOnly && !e.auto) continue;
      await fsp.rm(e.file, { force: true }).catch(() => {}); // pitfall-ok：清自动备份 zip
      entryCache.delete(e.file);
      n++;
    }
  }
  return n;
}

/**
 * 全局备份总占用磁盘上限清理（backup.maxAllGB）：
 * 先各自按自己的份数/期限/单上限修剪，再如果客户端 + Mod 旧版 + 服务端备份总占用仍超 maxAllGB，
 * 跨池按时间从最旧开始清理可自动淘汰项（绝不删手动备份和「删配置前最后留档」）。
 */
async function pruneGlobalTotal(overrideCfg = null) {
  const backup = require('../backup');
  const modrevs = require('../modrevs');
  const removed = [];
  removed.push(...(await backup.prune().catch(() => []))); // pitfall-ok：修剪失败继续做总容量核对
  await modrevs.pruneAll().catch(() => {}); // pitfall-ok：同上
  removed.push(...(await pruneAllServers().catch(() => []))); // pitfall-ok：同上

  const bCfg = { ...((config.get() && config.get().backup) || {}), ...(overrideCfg || {}) };
  const capBytes = Number(bCfg.maxBytes) > 0 ? Number(bCfg.maxBytes) : Math.max(1, Number(bCfg.maxAllGB) || 40) * 1024 ** 3;
  const u = await allUsage();
  let total = u.total;
  if (total <= capBytes) return { removed, total };

  // 收集各池可清理项（客户端非 delete 自动备份、单 Mod 旧版回滚槽、服务端自动备份）
  const pool = [];
  const clientAll = await backup.allEntries().catch(() => []); // pitfall-ok：枚举客户端备份失败跳过
  for (const e of clientAll) {
    if (e.auto && e.auto !== 'delete') pool.push({ kind: 'client', file: e.file, size: e.size || 0, at: e.at || 0 });
  }
  for (const s of await servers.list()) {
    for (const e of await list(s.id).catch(() => [])) { // pitfall-ok：读单个服务端备份失败跳过
      if (e.auto && !e.broken) pool.push({ kind: 'server', serverId: s.id, file: e.file, size: e.size || 0, at: e.createdAt || 0 });
    }
  }
  const revUsage = await modrevs.usage();
  for (const p of revUsage.profiles) {
    for (const r of await modrevs.listRevisions(p.profile)) {
      pool.push({ kind: 'modrev', profile: p.profile, revId: r.id, file: r.path, size: r.size || 0, at: r.createdAt || 0 });
    }
  }

  pool.sort((a, b) => a.at - b.at);
  for (const it of pool) {
    if (total <= capBytes) break;
    if (it.kind === 'client') await backup.remove(it.file).catch(() => {}); // pitfall-ok：删超额自动备份
    else if (it.kind === 'server') await remove(it.serverId, it.file).catch(() => {}); // pitfall-ok：删超额服务端自动备份
    else if (it.kind === 'modrev') await fsp.rm(it.file, { force: true }).catch(() => {}); // pitfall-ok：删超额 Mod 旧版 jar
    total -= it.size;
    removed.push(it.file);
  }
  await modrevs.pruneAll().catch(() => {}); // pitfall-ok：同步索引
  return { removed, total };
}

const autoTimers = new Map();
const autoBusy = new Set();
let autoInited = false;
let autoNotify = null;

function clearAutoTimer(id) {
  const t = autoTimers.get(id);
  if (t) { clearInterval(t); autoTimers.delete(id); }
}

/** 按服务端的 autoBackup 配置重排运行期间定时自动备份（短心跳防 32 位 setInterval 溢出，按天备份跨重开服检查上次时间） */
async function reschedule(id) {
  clearAutoTimer(id);
  if (!run.isRunning(id) || !run.status(id).ready) return;
  const meta = await servers.get(id).catch(() => null); // pitfall-ok：服务端已删不调度
  if (!meta) return;
  const ab = normalizeAutoBackup(meta.autoBackup);
  if (!(ab.intervalMin > 0)) return;
  const intervalMs = ab.intervalMin * 60 * 1000;
  let lastBackupAt = 0;
  if (ab.intervalMin >= 1440) {
    const entries = await list(id).catch(() => []); // pitfall-ok：读备份历史失败按无历史处理
    const valid = entries.filter((e) => !e.broken && e.auto !== 'restore');
    if (valid.length) lastBackupAt = Number(valid[0].createdAt) || 0;
  }
  let nextDueAt = computeNextDue({ intervalMin: ab.intervalMin, now: Date.now(), lastBackupAt });
  const tickMs = Math.min(intervalMs, 60 * 1000);
  const t = setInterval(async () => {
    if (!run.isRunning(id) || !run.status(id).ready || autoBusy.has(id)) return;
    const now = Date.now();
    if (now < nextDueAt) return;
    nextDueAt = now + intervalMs;
    autoBusy.add(id);
    try {
      await create(id, { ...ab, auto: 'schedule', live: true, note: '定时自动备份' });
      if (autoNotify) autoNotify(id);
    } catch (e) {
      console.warn('[serverbackup] 定时自动备份失败', id, e && e.message);
    } finally {
      autoBusy.delete(id);
    }
  }, tickMs);
  if (t.unref) t.unref();
  autoTimers.set(id, t);
}

/** 注册一次开服就绪与正常停服自动备份钩子 */
function initAutoBackup(onDone) {
  if (typeof onDone === 'function') autoNotify = onDone;
  if (autoInited) return;
  autoInited = true;
  run.onReady((id) => { reschedule(id).catch(() => {}); }); // pitfall-ok：重排失败不阻塞启动后流程
  run.onExit((id, info) => {
    clearAutoTimer(id);
    if (!info || !info.normalStop) return;
    setTimeout(async () => { // pitfall-ok：停服后稍等进程彻底释放世界与数据库文件锁
      if (run.isRunning(id) || autoBusy.has(id)) return;
      const meta = await servers.get(id).catch(() => null); // pitfall-ok：服务端已移除跳过
      if (!meta || !meta.autoBackup) return;
      const ab = normalizeAutoBackup(meta.autoBackup);
      if (!ab.onStop) return;
      autoBusy.add(id);
      try {
        await create(id, { ...ab, auto: 'stop', note: '停服后自动备份' });
        if (autoNotify) autoNotify(id);
      } catch (e) {
        console.warn('[serverbackup] 停服自动备份失败', id, e && e.message);
      } finally {
        autoBusy.delete(id);
      }
    }, 600);
  });
}

module.exports = {
  discoverWorlds, inspectPerms, exportLuckPerms, inspectConfigs, inspect,
  create, list, restore, remove,
  pruneServer, pruneAllServers, usageAll, allUsage, cleanServers, pruneGlobalTotal,
  normalizeAutoBackup, computeNextDue, initAutoBackup, reschedule,
  backupsDirOf,
};
