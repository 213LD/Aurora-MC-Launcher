'use strict';
/**
 * 装服务端：按类型下载服务端程序、跑安装器，记下「怎么启动」（launch：-jar 哪个文件，或 Forge 新版的参数文件）。
 * 原版、Fabric、Quilt、Forge、NeoForge 跟着客户端配置走；Paper / Purpur 是插件服；Arclight / Mohist 是 Mod + 插件混合端（不稳定，界面上先警告）。
 * 下载都校验：原版按 Mojang 给的 SHA-1，Paper、Mohist、Arclight 按官方给的 SHA-256，Purpur 按 MD5。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const paths = require('../../engine/paths');
const mirrors = require('../../engine/mirrors');
const { getJson, getText } = require('../../engine/net');
const { downloadFile } = require('../../engine/downloader');
const { exists, hashFile, mavenPath } = require('../../engine/util');
const { withZip } = require('../../engine/zip');
const { systemAcp, unencodable } = require('../../engine/procenc');
const { withReason } = require('../../engine/errors');
const { nm } = require('../../../shared/i18n');
const versions = require('../versions');
const javaMgr = require('../java');
const servers = require('./servers');

/** 启动或安装服务端传给 Java 的路径里不能有系统代码页表示不了的字符 */
function assertServerEncodable(id, list = []) {
  const bad = list.find((p) => unencodable(p).length);
  if (!bad) return;
  const inName = id ? unencodable(id) : [];
  const chars = nm((inName.length ? inName : unencodable(bad)).join(' '));
  throw withReason(
    inName.length
      ? `服务端名「${nm(id)}」里有这台电脑的系统编码（代码页 ${systemAcp()}）表示不了的字符：${chars}。Java 认不出这样的路径，服务端起不来。先把服务端删掉换个名字再建，或者直接改服务端文件夹的名字。`
      : `路径里有这台电脑的系统编码（代码页 ${systemAcp()}）表示不了的字符：${chars}。Java 认不出这样的路径，服务端起不来：${nm(bad)}`,
    { code: 'PATH_ENCODING', message: '路径里有系统编码表示不了的字符', hint: inName.length ? '换一个不含这些字符的服务端名字' : '给这个文件夹改名或换个位置，路径里不要有这些字符' },
  );
}

/** 这个游戏版本的版本 JSON（已装的直接读，没装的从清单下） */
async function mcJson(mc) {
  try { const j = await versions.readVersionJson(mc); if (j && j.downloads) return j; } catch { /* 没装 */ }
  const manifest = await versions.getManifest();
  const entry = (manifest.versions || []).find((v) => v.id === mc);
  if (!entry) throw new Error(`没有找到游戏版本 ${mc}`);
  return getJson(mirrors.candidates(entry.url), { timeout: 20000 });
}

/** 开服用的 Java（和客户端一样按版本要求挑，没有就下载） */
async function javaFor(mc, task, minMajor = 0) {
  const json = await mcJson(mc);
  // 只用正好是这个版本要的大版本（比如 1.21 要 Java 21）：更新的 Java 老加载器认不了（Fabric 0.16 遇到 Java 25 开不起来），
  // 没有就下载官方运行时。不跟设置里给客户端指定的默认 Java。
  // minMajor：这个服务端上次因为 Java 太旧没开起来时记下的（Mohist 1.16.5 的新构建要 Java 11+，游戏版本只要 8）
  const want = Math.max(versions.requiredJava(json).major, JAVA_STEPS.find((m) => m >= minMajor) || 0);
  const { java } = await javaMgr.forMajor(want, task);
  return java;
}

// 官方运行时有的大版本：要 Java 11 时用 16（官方没有 11）
const JAVA_STEPS = [8, 16, 17, 21, 25];

/** 「class file version 55.0」→ 至少要 Java 11 */
const javaFromClassVersion = (v) => (Number(v) >= 45 ? Math.floor(Number(v)) - 44 : 0);

async function vanillaJar(mc, dir, task, name = 'server.jar') {
  const json = await mcJson(mc);
  const s = json.downloads && json.downloads.server;
  if (!s || !s.url) throw new Error(`游戏版本 ${mc} 没有官方服务端（太老的版本只有客户端）`);
  const file = path.join(dir, name);
  await downloadFile({ urls: mirrors.candidates(s.url), path: file, sha1: s.sha1, size: s.size }, { task, label: `下载 ${mc} 原版服务端` });
  return file;
}

async function md5Of(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('md5');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

// ───────────────────────── 各种服务端 ─────────────────────────

async function installVanilla({ mc, dir }, task) {
  // 1.2.5 以前 Mojang 不提供服务端了：内部版从存档下，公开版说明情况（legacy.js）
  const json = await mcJson(mc);
  if (!(json.downloads && json.downloads.server)) {
    const old = await require('./legacy').oldVanillaJar(mc, dir, task);
    if (old) return old;
  }
  await vanillaJar(mc, dir, task);
  return { launch: { jar: 'server.jar' } };
}

async function installFabric({ mc, loader, dir }, task) {
  // 先用我们的下载（有镜像）把原版服务端放好，Fabric 的启动器第一次开服就不用再自己去下
  await vanillaJar(mc, dir, task);
  const inst = await getJson(['https://meta.fabricmc.net/v2/versions/installer'], { timeout: 15000 });
  const installer = (inst.find((x) => x.stable) || inst[0] || {}).version;
  if (!installer) throw new Error('没拿到 Fabric 安装器的版本');
  const url = `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mc)}/${encodeURIComponent(loader)}/${encodeURIComponent(installer)}/server/jar`;
  await downloadFile({ urls: [url], path: path.join(dir, 'fabric-server-launch.jar') }, { task, label: '下载 Fabric 服务端启动器' });
  // Fabric 的启动器默认把原版服务端放在 .fabric/server/<版本>-server.jar、自己去 Mojang 下（不走镜像，国内常失败）：告诉它用我们下好的
  await fsp.writeFile(path.join(dir, 'fabric-server-launcher.properties'), 'serverJar=server.jar\n', 'utf8'); // pitfall-ok：一行的安装配置，坏了重新安装服务端程序就会重写
  return { launch: { jar: 'fabric-server-launch.jar' } };
}

async function installQuilt({ mc, loader, dir }, task) {
  const java = await javaFor(mc, task);
  const list = await getJson(['https://meta.quiltmc.org/v3/versions/installer'], { timeout: 15000 });
  const ver = (list[0] || {}).version;
  if (!ver) throw new Error('没拿到 Quilt 安装器的版本');
  const jar = path.join(paths.cacheDir(), 'installers', `quilt-installer-${ver}.jar`);
  await downloadFile({ urls: [`https://maven.quiltmc.org/repository/release/org/quiltmc/quilt-installer/${ver}/quilt-installer-${ver}.jar`], path: jar }, { task, label: '下载 Quilt 安装器' });
  // 原版服务端用我们的下载（有镜像、校验），不让 Quilt 安装器自己去 Mojang 下（--download-server）
  await vanillaJar(mc, dir, task);
  assertServerEncodable('', [dir, jar, java.path]);
  await require('../loaders').runJava(java.path, ['-jar', jar, 'install', 'server', mc, loader, `--install-dir=${dir}`], dir, task);
  const launch = (await exists(path.join(dir, 'quilt-server-launch.jar'))) ? 'quilt-server-launch.jar' : null;
  if (!launch) throw new Error('Quilt 安装器跑完了，但没有生成 quilt-server-launch.jar');
  return { launch: { jar: launch } };
}

/** 1.6.x Forge 安装包：解出 Forge jar 并用镜像下载 serverreq 库（不直接跑 --installServer，免得它硬连已下线的老地址） */
async function installOldForge16({ mc, jar, dir }, task) {
  await vanillaJar(mc, dir, task, `minecraft_server.${mc}.jar`);
  const info = await withZip(jar, async (z) => {
    const t = await z.readText('install_profile.json');
    if (!t) throw new Error('Forge 安装包里没有 install_profile.json');
    const prof = JSON.parse(t);
    const fp = prof.install && prof.install.filePath;
    const entry = fp ? z.entries.find((x) => x.name === fp.replace(/^\//, '')) : null;
    if (!entry) throw new Error('Forge 1.6 安装包里缺少服务端核心文件');
    const jarBuf = await z.read(entry);
    return { jarName: path.basename(fp), jarBuf, libs: (prof.versionInfo && prof.versionInfo.libraries) || [] };
  });
  await fsp.writeFile(path.join(dir, info.jarName), info.jarBuf); // pitfall-ok：新建服务端目录内写入服务端核心 jar
  const files = [];
  for (const lib of info.libs) {
    if (!lib || !lib.serverreq || !lib.name) continue;
    const rel = mavenPath(lib.name);
    const urls = [];
    if (lib.url) {
      const base = String(lib.url).replace(/https?:\/\/files\.minecraftforge\.net(?:\/maven)?\/?/i, 'https://maven.minecraftforge.net/').replace(/\/?$/, '/');
      urls.push(...mirrors.candidates(`${base}${rel}`));
    }
    urls.push(
      ...mirrors.candidates(`https://libraries.minecraft.net/${rel}`),
      ...mirrors.candidates(`https://maven.minecraftforge.net/${rel}`),
      `https://repo.maven.apache.org/maven2/${rel}`,
      `https://maven.aliyun.com/repository/public/${rel}`,
    );
    files.push({ urls: [...new Set(urls)], path: path.join(dir, 'libraries', rel) });
  }
  if (files.length) {
    const { downloadAll } = require('../../engine/downloader');
    await downloadAll(files, { task, label: `下载 Forge ${mc} 服务端依赖` });
  }
  return { launch: { jar: info.jarName } };
}

/** Forge / NeoForge：官方安装器 --installServer */
async function installForgeLike({ mc, loader, type, dir }, task) {
  const java = await javaFor(mc, task);
  let url;
  let label;
  if (type === 'forge') {
    const full = /^\d+\.\d+/.test(loader) && loader.startsWith(`${mc}-`) ? loader : `${mc}-${loader}`;
    url = `https://maven.minecraftforge.net/net/minecraftforge/forge/${full}/forge-${full}-installer.jar`;
    label = `Forge ${loader}`;
  } else {
    const full = mc === '1.20.1' && !String(loader).startsWith('1.20.1-') ? `1.20.1-${loader}` : loader;
    const artifact = mc === '1.20.1' ? 'forge' : 'neoforge';
    url = `https://maven.neoforged.net/releases/net/neoforged/${artifact}/${full}/${artifact}-${full}-installer.jar`;
    label = `NeoForge ${loader}`;
  }
  const jar = path.join(paths.cacheDir(), 'installers', path.basename(url));
  let sha1;
  try { const t = (await getText(mirrors.candidates(`${url}.sha1`), { retries: 1, timeout: 8000 })).trim(); if (/^[0-9a-f]{40}$/i.test(t)) sha1 = t; } catch { /* 没有校验文件就只看大小 */ }
  await downloadFile({ urls: mirrors.candidates(url), path: jar, sha1 }, { task, label: `下载 ${label} 安装器` });
  if (type === 'forge' && /^1\.6\./.test(mc)) return installOldForge16({ mc, jar, dir }, task);
  task.update({ detail: `运行 ${label} 安装器（服务端），要下载不少库，可能要几分钟…`, progress: -1 });
  assertServerEncodable('', [dir, jar, java.path]);
  await require('../loaders').runJava(java.path, ['-jar', jar, '--installServer', dir], dir, task);
  return { launch: await detectForgeLaunch(dir) };
}

/** Forge / NeoForge 装完以后怎么启动：1.17+ 用参数文件（run.bat 里那个 @libraries/…/win_args.txt），更早的是一个 jar */
async function detectForgeLaunch(dir) {
  try {
    const bat = await fsp.readFile(path.join(dir, 'run.bat'), 'utf8');
    const m = /@(libraries[\\/][^\s"]+?win_args\.txt)/.exec(bat);
    if (m) return { argsFile: m[1].replace(/\\/g, '/') };
  } catch { /* 老版本没有 run.bat */ }
  const files = await fsp.readdir(dir);
  const jar = files.find((f) => /^(forge|neoforge)-.*\.jar$/i.test(f) && !/installer/i.test(f));
  if (jar) return { jar };
  throw new Error('安装器跑完了，但没认出怎么启动这个服务端（没有 run.bat，也没有 forge-*.jar）');
}

async function installPaper({ mc, dir }, task) {
  const builds = await getJson([`https://fill.papermc.io/v3/projects/paper/versions/${encodeURIComponent(mc)}/builds`], { timeout: 20000 });
  if (!Array.isArray(builds) || !builds.length) throw new Error(`Paper 还没有 ${mc} 的版本`);
  const b = builds.find((x) => x.channel === 'STABLE') || builds[0];
  const d = b.downloads && b.downloads['server:default'];
  if (!d || !d.url) throw new Error('Paper 没给出下载地址');
  await downloadFile({ urls: [d.url], path: path.join(dir, 'server.jar'), sha256: d.checksums && d.checksums.sha256, size: d.size }, { task, label: `下载 Paper ${mc} #${b.id}` });
  return { launch: { jar: 'server.jar' }, build: String(b.id), channel: b.channel };
}

async function installPurpur({ mc, dir }, task) {
  const info = await getJson([`https://api.purpurmc.org/v2/purpur/${encodeURIComponent(mc)}/latest`], { timeout: 20000 });
  if (!info || !info.build) throw new Error(`Purpur 还没有 ${mc} 的版本`);
  const file = path.join(dir, 'server.jar');
  await downloadFile({ urls: [`https://api.purpurmc.org/v2/purpur/${encodeURIComponent(mc)}/${info.build}/download`], path: file }, { task, label: `下载 Purpur ${mc} #${info.build}` });
  if (info.md5 && (await md5Of(file)) !== String(info.md5).toLowerCase()) {
    await fsp.rm(file, { force: true });
    throw new Error('Purpur 下载的文件校验不对（可能下载坏了），再试一次');
  }
  return { launch: { jar: 'server.jar' }, build: String(info.build) };
}

async function installMohist({ mc, dir }, task) {
  let b = null;
  try { b = await getJson([`https://api.mohistmc.com/project/mohist/${encodeURIComponent(mc)}/builds/latest`], { timeout: 20000 }); } catch (e) {
    if (e.status === 404) throw new Error(`Mohist 还没有 ${mc} 的构建（官网列着这个版本，但还没发布能下载的），换一个游戏版本`);
    throw e;
  }
  if (!b || !b.id) throw new Error(`Mohist 没有 ${mc} 的版本`);
  await downloadFile({ urls: [`https://api.mohistmc.com/project/mohist/${encodeURIComponent(mc)}/builds/${b.id}/download`], path: path.join(dir, 'server.jar'), sha256: b.file_sha256 }, { task, label: `下载 Mohist ${mc} #${b.id}` });
  return { launch: { jar: 'server.jar' }, build: String(b.id) };
}

/** Arclight：GitHub Releases 里按「加载器 + 游戏版本」找文件；先找正式版，没有再用测试版 */
async function installArclight({ mc, loaderType, dir }, task) {
  const rel = await getJson(['https://api.github.com/repos/IzzelAliz/Arclight/releases?per_page=40'], { timeout: 20000 });
  const want = ['forge', 'neoforge', 'fabric'].includes(loaderType) ? [loaderType] : ['neoforge', 'forge', 'fabric'];
  const cands = [];
  for (const r of rel || []) {
    for (const lt of want) {
      const a = (r.assets || []).find((x) => x.name.startsWith(`arclight-${lt}-${mc}-`) && x.name.endsWith('.jar'));
      if (a) cands.push({ a, r, lt });
    }
  }
  const hit = cands.find((c) => !c.r.prerelease) || cands[0] || null; // 接口按发布时间从新到旧排
  if (!hit) throw new Error(`Arclight 没有 ${mc}${loaderType ? `（${loaderType}）` : ''} 的版本`);
  const sha256 = /^sha256:([0-9a-f]{64})$/i.exec(hit.a.digest || '');
  await downloadFile({ urls: [hit.a.browser_download_url], path: path.join(dir, 'server.jar'), sha256: sha256 ? sha256[1] : undefined, size: hit.a.size }, { task, label: `下载 Arclight ${hit.a.name}` });
  return { launch: { jar: 'server.jar' }, build: hit.r.tag_name, loaderType: hit.lt };
}

async function spongeBuild(artifact, mc) {
  const base = `https://dl-api.spongepowered.org/v2/groups/org.spongepowered/artifacts/${artifact}`;
  const tag = encodeURIComponent(`minecraft:${mc}`);
  let vl = await getJson([`${base}/versions?tags=${tag}&recommended=true&limit=3`], { timeout: 15000 });
  let keys = Object.keys((vl && vl.artifacts) || {});
  if (!keys.length) {
    vl = await getJson([`${base}/versions?tags=${tag}&limit=3`], { timeout: 15000 });
    keys = Object.keys((vl && vl.artifacts) || {});
  }
  if (!keys.length) throw new Error(`${artifact} 还没有 ${mc} 的构建`);
  const det = await getJson([`${base}/versions/${encodeURIComponent(keys[0])}`], { timeout: 15000 });
  const assets = (det && det.assets) || [];
  const asset = assets.find((x) => x.extension === 'jar' && x.classifier === 'universal')
    || assets.find((x) => x.extension === 'jar' && x.classifier === '');
  if (!asset || !asset.downloadUrl) throw new Error(`没找到 ${artifact} ${mc} 可下载的服务端 jar`);
  return { version: keys[0], tags: (det && det.tags) || {}, asset };
}

async function installSpongeVanilla({ mc, dir }, task) {
  const { version, asset } = await spongeBuild('spongevanilla', mc);
  await downloadFile({ urls: [asset.downloadUrl], path: path.join(dir, 'server.jar'), sha1: asset.sha1 }, { task, label: `下载 SpongeVanilla ${version}` });
  return { launch: { jar: 'server.jar' }, build: version };
}

async function installSpongeModded({ mc, type, loader, dir }, task) {
  const artifact = type === 'spongeforge' ? 'spongeforge' : 'spongeneo';
  const baseType = type === 'spongeforge' ? 'forge' : 'neoforge';
  const { version, tags, asset } = await spongeBuild(artifact, mc);
  let baseLoader = (tags && tags[baseType]) || loader || '';
  if (!baseLoader) {
    const list = await require('../loaders').list(baseType, mc);
    const best = (list || []).find((x) => x.stable) || (list || [])[0];
    if (!best) throw new Error(`没有找到 ${baseType} ${mc} 对应的底层加载器`);
    baseLoader = best.version || best.id;
  }
  const baseRes = await installForgeLike({ mc, loader: baseLoader, type: baseType, dir }, task);
  await fsp.mkdir(path.join(dir, 'mods'), { recursive: true });
  let jarName = `${artifact}-${version}.jar`;
  try { jarName = path.basename(new URL(asset.downloadUrl).pathname) || jarName; } catch { /* 沿用默认文件名 */ }
  await downloadFile({ urls: [asset.downloadUrl], path: path.join(dir, 'mods', jarName), sha1: asset.sha1 }, { task, label: `下载 ${artifact} ${version}` });
  return { launch: baseRes.launch, build: version, loader: baseLoader, loaderType: baseType };
}

const INSTALLERS = {
  vanilla: installVanilla, fabric: installFabric, quilt: installQuilt,
  forge: (o, t) => installForgeLike({ ...o, type: 'forge' }, t), neoforge: (o, t) => installForgeLike({ ...o, type: 'neoforge' }, t),
  paper: installPaper, purpur: installPurpur, mohist: installMohist, arclight: installArclight,
  spongevanilla: installSpongeVanilla,
  spongeforge: (o, t) => installSpongeModded({ ...o, type: 'spongeforge' }, t),
  spongeneo: (o, t) => installSpongeModded({ ...o, type: 'spongeneo' }, t),
  ...require('./legacy').INSTALLERS,
  // 水桶服：BuildTools 在本机编译，用这个游戏版本要的 Java
  spigot: async (o, t) => require('./legacy').buildWithBuildTools({ ...o, type: 'spigot', java: (await javaFor(o.mc, t)).path }, t),
  craftbukkit: async (o, t) => require('./legacy').buildWithBuildTools({ ...o, type: 'craftbukkit', java: (await javaFor(o.mc, t)).path }, t),
};

/**
 * 装进已经建好的文件夹。opts：type、mc、loader（加载器版本，Fabric / Quilt / Forge / NeoForge 要）、loaderType（Arclight 用哪个加载器的）
 * 返回要记进服务端信息的 { launch, build, ... }
 */
async function install(id, opts, task) {
  const fn = INSTALLERS[opts.type];
  if (!fn) throw new Error(`不支持的服务端类型：${opts.type}`);
  if (servers.TYPES[opts.type].mods && !servers.TYPES[opts.type].plugins && opts.type !== 'vanilla' && !opts.loader) throw new Error(`装 ${servers.TYPES[opts.type].name} 服务端要指定加载器版本`);
  const dir = servers.dirOf(id);
  return fn({ ...opts, dir }, task);
}

module.exports = { install, javaFor, javaFromClassVersion, mcJson, detectForgeLaunch, md5Of, hashFile, assertServerEncodable };
