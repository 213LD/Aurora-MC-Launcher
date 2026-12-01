'use strict';
/**
 * 怀旧版本和更多的服务端（新建服务端「从零开始」里，选了老版本时出现；只出现在它支持的版本）：
 * - Poseidon：Beta 1.7.3 的插件服（CraftBukkit 的分支，还在更新），GitHub RhysB/Project-Poseidon
 * - Crucible：1.7.10 的 Mod + 插件（还在更新），GitHub CrucibleMC/Crucible
 * - Thermos：1.7.10 的 Mod + 插件（已归档，带一个 libraries.zip 要解开），GitHub CyberdyneCC/Thermos
 * - 猫端 CatServer：1.12.2 / 1.16.5 / 1.18.2 的 Mod + 插件（2023 年后不更新），GitHub Luohuayu/CatServer
 * - Spigot / CraftBukkit（水桶服，1.8 起）：2014 年 DMCA 以后没有现成的下载，用官方 BuildTools 在这台电脑上编译
 *   （下载 BuildTools、要用的 Git 和原版文件，几分钟到十几分钟；界面上先问玩家）
 * - 1.2.5 以前的原版服务端：Mojang 不再提供。内部版从 BetaCraft 的服务端存档下（第三方存档的副本，没有官方校验），
 *   公开版不下，让玩家自己找 jar（custom）
 * - custom：玩家自己给的 jar，复制成 server.jar
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn } = require('child_process');

const { getJson } = require('../../engine/net');
const { downloadFile } = require('../../engine/downloader');
const { exists } = require('../../engine/util');
const { PUBLIC } = require('../../engine/edition');

const GH = 'https://api.github.com/repos';
const BETACRAFT = 'https://files.betacraft.uk/server-archive';

/** GitHub Releases 里第一个（新到旧）有这个文件的；prerelease 也算（这些项目多半只发测试版） */
async function ghAsset(repo, test, { tag } = {}) {
  const list = tag ? [await getJson([`${GH}/${repo}/releases/tags/${encodeURIComponent(tag)}`], { timeout: 20000 })] : await getJson([`${GH}/${repo}/releases?per_page=30`], { timeout: 20000 });
  for (const r of list || []) {
    const a = (r.assets || []).find((x) => test(x.name));
    if (a) {
      const sha256 = /^sha256:([0-9a-f]{64})$/i.exec(a.digest || '');
      return { r, a, sha256: sha256 ? sha256[1] : undefined, all: r.assets || [] };
    }
  }
  return null;
}

async function installPoseidon({ mc, dir }, task) {
  if (mc !== 'b1.7.3') throw new Error('Poseidon 只有 Beta 1.7.3');
  const hit = await ghAsset('RhysB/Project-Poseidon', (n) => /^poseidon-craftbukkit-.*\.jar$/i.test(n));
  if (!hit) throw new Error('没找到 Poseidon 的下载');
  await downloadFile({ urls: [hit.a.browser_download_url], path: path.join(dir, 'server.jar'), sha256: hit.sha256, size: hit.a.size }, { task, label: `下载 Poseidon ${hit.r.tag_name}` });
  return { launch: { jar: 'server.jar' }, build: hit.r.tag_name };
}

async function installCrucible({ mc, dir }, task) {
  if (mc !== '1.7.10') throw new Error('Crucible 只有 1.7.10');
  const hit = await ghAsset('CrucibleMC/Crucible', (n) => /^Crucible-1\.7\.10-.*-server\.jar$/i.test(n));
  if (!hit) throw new Error('没找到 Crucible 的下载');
  await downloadFile({ urls: [hit.a.browser_download_url], path: path.join(dir, 'server.jar'), sha256: hit.sha256, size: hit.a.size }, { task, label: `下载 Crucible ${hit.r.tag_name}` });
  return { launch: { jar: 'server.jar' }, build: hit.r.tag_name };
}

async function installThermos({ mc, dir }, task) {
  if (mc !== '1.7.10') throw new Error('Thermos 只有 1.7.10');
  const hit = await ghAsset('CyberdyneCC/Thermos', (n) => /^Thermos-1\.7\.10-\d+-server\.jar$/i.test(n));
  if (!hit) throw new Error('没找到 Thermos 的下载');
  await downloadFile({ urls: [hit.a.browser_download_url], path: path.join(dir, 'server.jar'), sha256: hit.sha256, size: hit.a.size }, { task, label: `下载 Thermos ${hit.r.tag_name}` });
  // 它要的库放在同一个 Release 的 libraries.zip 里：解到服务端文件夹（里面是 libraries/…）
  const lib = hit.all.find((x) => x.name === 'libraries.zip');
  if (lib) {
    const zip = path.join(dir, 'libraries.zip');
    await downloadFile({ urls: [lib.browser_download_url], path: zip, size: lib.size }, { task, label: '下载 Thermos 的库' });
    if (task) task.update({ detail: '解开 Thermos 的库…', progress: -1 });
    const { withZip } = require('../../engine/zip');
    const { safeJoin } = require('../../engine/fileops');
    await withZip(zip, async (z) => {
      for (const e of z.entries) {
        if (e.isDirectory) continue;
        let to;
        try { to = safeJoin(dir, e.name, '库文件'); } catch { continue; } // 压缩包里的路径不能跑到服务端文件夹外面
        await fsp.mkdir(path.dirname(to), { recursive: true });
        await z.extractTo(e, to);
      }
    });
    await fsp.rm(zip, { force: true });
  }
  return { launch: { jar: 'server.jar' }, build: hit.r.tag_name };
}

// 猫端各版本的文件名：1.12.2 是 universal，1.16.5 / 1.18.2 是 server
const CAT = { '1.12.2': /^CatServer-[0-9a-f]+-universal\.jar$/i, '1.16.5': /^CatServer-1\.16\.5-.*-server\.jar$/i, '1.18.2': /^CatServer-1\.18\.2-.*-server\.jar$/i };
async function installCatserver({ mc, dir }, task) {
  if (!CAT[mc]) throw new Error('猫端只有 1.12.2、1.16.5、1.18.2');
  const hit = await ghAsset('Luohuayu/CatServer', (n) => CAT[mc].test(n));
  if (!hit) throw new Error(`没找到猫端 ${mc} 的下载`);
  await downloadFile({ urls: [hit.a.browser_download_url], path: path.join(dir, 'server.jar'), sha256: hit.sha256, size: hit.a.size }, { task, label: `下载猫端 ${mc}` });
  return { launch: { jar: 'server.jar' }, build: hit.r.tag_name };
}

/**
 * Spigot / CraftBukkit：用官方 BuildTools 在这台电脑上编译。工作文件放在服务端文件夹的 .buildtools 里，编完删掉（很大）。
 * 要用和游戏版本对应的 Java（1.17 起 17、1.20.5 起 21），由调用方传进来
 */
async function buildWithBuildTools({ mc, dir, type, java }, task) {
  // java 可以是路径，也可以是 javaFor 返回的 { path }
  const bin = typeof java === 'string' ? java : java && java.path;
  if (!bin) throw new Error('没找到编译要用的 Java');
  const work = path.join(dir, '.buildtools');
  require('./install').assertServerEncodable('', [dir, work, bin]);
  await fsp.mkdir(work, { recursive: true });
  const bt = path.join(work, 'BuildTools.jar');
  await downloadFile({ urls: ['https://hub.spigotmc.org/jenkins/job/BuildTools/lastSuccessfulBuild/artifact/target/BuildTools.jar'], path: bt }, { task, label: '下载 BuildTools' });
  const args = ['-jar', bt, '--rev', mc, '--output-dir', dir, ...(type === 'craftbukkit' ? ['--compile', 'craftbukkit'] : [])];
  if (task) task.update({ detail: `用 BuildTools 编译 ${type === 'craftbukkit' ? 'CraftBukkit' : 'Spigot'} ${mc}（几分钟到十几分钟）…`, progress: -1 });
  const tail = [];
  const code = await new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: work, windowsHide: true });
    const onLine = (buf) => {
      for (const line of String(buf).split(/\r?\n/)) {
        const t = line.trim();
        if (!t) continue;
        tail.push(t); if (tail.length > 30) tail.shift();
        if (task) task.update({ detail: `编译中：${t.slice(0, 120)}` });
      }
    };
    child.stdout.on('data', onLine);
    child.stderr.on('data', onLine);
    child.on('error', reject);
    child.on('close', resolve);
    if (task && task.signal) task.signal.addEventListener('abort', () => { try { child.kill(); } catch { /* 已经结束 */ } });
  });
  const out = path.join(dir, `${type === 'craftbukkit' ? 'craftbukkit' : 'spigot'}-${mc}.jar`);
  if (code !== 0 || !(await exists(out))) {
    await fsp.rm(work, { recursive: true, force: true }).catch(() => {}); // pitfall-ok：编失败也清掉这次的工作目录（可能有 1 GB）
    throw new Error(`BuildTools 没编出来（退出码 ${code}）：${tail.slice(-3).join(' / ')}`);
  }
  await fsp.rename(out, path.join(dir, 'server.jar'));
  await fsp.rm(work, { recursive: true, force: true }); // pitfall-ok：BuildTools 的工作目录是这次刚建的，里面没有玩家的东西
  return { launch: { jar: 'server.jar' }, build: `BuildTools ${mc}` };
}

/** BuildTools 能编哪些版本（官方的版本列表，1.8 起） */
async function buildToolsVersions() {
  const html = await require('../../engine/net').getText(['https://hub.spigotmc.org/versions/'], { timeout: 15000 });
  // 版本号 1.x.y 和 26.x 这样的新写法都要；不是游戏版本的（快照、内部编号）由调用方按正式版列表过滤
  return [...new Set([...String(html).matchAll(/href="(\d+\.\d+(?:\.\d+)?)\.json"/g)].map((m) => m[1]))];
}

/** 1.2.5 以前的原版服务端在 BetaCraft 存档里的位置（只有 Beta 和 1.0 ~ 1.2.4；Alpha、Classic 的服务端编号和客户端对不上，不给） */
function oldVanillaUrl(mc) {
  if (/^b1\.\d+(\.\d+)?(_\d+)?$/.test(mc)) return `${BETACRAFT}/beta/${mc}.jar`;
  if (mc === '1.0') return `${BETACRAFT}/release/1.0/1.0.0.jar`;
  if (mc === '1.1') return `${BETACRAFT}/release/1.1/1.1.jar`;
  if (/^1\.2\.[1-4]$/.test(mc)) return `${BETACRAFT}/release/1.2/${mc}.jar`;
  return null;
}
const OLD_VANILLA = ['1.2.4', '1.2.3', '1.2.2', '1.2.1', '1.1', '1.0', 'b1.8.1', 'b1.8', 'b1.7.3', 'b1.7.2', 'b1.7', 'b1.6.6', 'b1.6.5', 'b1.6.4', 'b1.6.3', 'b1.6.2', 'b1.6.1', 'b1.6', 'b1.5_02', 'b1.5_01', 'b1.5', 'b1.4_01', 'b1.4', 'b1.3_01', 'b1.2_02', 'b1.2_01', 'b1.2', 'b1.1_02', 'b1.1_01', 'b1.0.2', 'b1.0_01', 'b1.0'];

/** 内部版：从 BetaCraft 存档下老原版服务端（第三方存档的副本，没有官方校验）；公开版不下 */
async function oldVanillaJar(mc, dir, task) {
  const url = oldVanillaUrl(mc);
  if (!url) return null;
  if (PUBLIC) throw new Error(`Minecraft ${mc} 的原版服务端 Mojang 已经不提供了。请自己找到这个版本的服务端 jar，在新建服务端里选「用我自己的 jar」`);
  await downloadFile({ urls: [url], path: path.join(dir, 'server.jar') }, { task, label: `从 BetaCraft 存档下载 ${mc} 原版服务端` });
  return { launch: { jar: 'server.jar' }, build: 'BetaCraft 存档', archive: 'betacraft' };
}

/** 玩家自己给的 jar：复制成 server.jar */
async function installCustom({ jarPath, dir }) {
  const src = String(jarPath || '');
  if (!src || !path.isAbsolute(src) || !/\.jar$/i.test(src) || !(await exists(src))) throw new Error('选一个服务端的 .jar 文件');
  const st = await fsp.stat(src);
  if (!st.isFile() || st.size < 1024) throw new Error('这个文件不像服务端的 jar');
  await fsp.copyFile(src, path.join(dir, 'server.jar'));
  return { launch: { jar: 'server.jar' }, build: path.basename(src).slice(0, 80) };
}

module.exports = {
  INSTALLERS: { poseidon: installPoseidon, crucible: installCrucible, thermos: installThermos, catserver: installCatserver, custom: installCustom },
  buildWithBuildTools, buildToolsVersions, oldVanillaUrl, oldVanillaJar, OLD_VANILLA, CAT, PUBLIC,
};
