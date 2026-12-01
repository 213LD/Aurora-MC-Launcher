'use strict';
/**
 * 新建服务端：建文件夹 → 装服务端程序 → 记信息 → 写 server.properties（端口、正版验证、MOTD）→
 * 从客户端配置复制 Mod（只装在客户端的不复制）→ 可选复制一个存档当服务端的世界 → 生成 start.bat。
 * 中途失败把这次建的文件夹删掉（还没有世界，是启动器自己刚建的），不留半个服务端。
 */
const path = require('path');

const config = require('../../engine/config');
const { copyDir, writeFileSafe, oneSegment } = require('../../engine/fileops');
const { exists, rmrf } = require('../../engine/util');
const servers = require('./servers');
const install = require('./install');
const servermods = require('./servermods');

/**
 * opts：name、type、mc、loader（加载器版本）、loaderType（Arclight）、fromProfile（客户端配置）、world（要复制的存档文件夹名）、memory（MB）
 */
async function create(opts, task) {
  const type = String(opts.type || '');
  if (!servers.TYPES[type]) throw new Error(`不支持的服务端类型：${type}`);
  if (!opts.mc) throw new Error('要选游戏版本');
  const { id, dir } = await servers.createDir(opts.name);
  try {
    const r = await install.install(id, { type, mc: opts.mc, loader: opts.loader || '', loaderType: opts.loaderType || '', jarPath: type === 'custom' ? opts.jarPath : '' }, task);
    // 最大内存：「auto」按类型和 Mod 数自动算（每次开服再算），或者玩家定的数（最多总内存的 90%）
    const memory = opts.memory === 'auto' ? { auto: true } : { max: Math.max(1024, Math.min(Math.round(Number(opts.memory) || 2048), require('./memory').capMB())) };
    await servers.writeMeta(id, { // pitfall-ok：刚建的服务端，整份写
      name: id, type, mc: opts.mc, loader: r.loader || opts.loader || '', loaderType: r.loaderType || opts.loaderType || '', build: r.build || '',
      launch: r.launch, fromProfile: opts.fromProfile || '', createdAt: Date.now(), memory, java: 'auto', jvmArgs: '',
      modChoices: cleanChoices(opts.modChoices),
      // 服主：第一次开服开好后自动设成管理员（OP）
      owner: /^[A-Za-z0-9_]{1,16}$/.test(String(opts.owner || '')) ? String(opts.owner) : '',
    });
    const port = await servers.pickPort(id);
    // 允许离线玩家进入（联机设置，默认开）：服务端也不做正版验证，离线账户的朋友才进得来
    const allowOffline = (config.get().p2p || {}).allowOffline !== false;
    // 白名单默认关：26.x 起原版新建的服务端默认开着白名单、名单是空的，谁都进不来（要用白名单可以在服务端设置里打开）
    await servers.writeProps(id, { 'server-port': port, 'online-mode': allowOffline ? 'false' : 'true', 'white-list': 'false', motd: `${id} · Aurora`, 'level-name': 'world' });
    let modsNote = null;
    if (opts.fromProfile && servers.TYPES[type].mods) modsNote = await servermods.copyFromProfile(id, opts.fromProfile, task);
    if (servers.TYPES[type].mods && !servers.TYPES[type].plugins && Array.isArray(opts.modPlugins) && opts.modPlugins.length) {
      const mp = await require('./modplugins').installInto(id, opts.modPlugins, {
        mc: opts.mc, type, syncClient: !!opts.syncModPluginsToProfile, allowCreating: true,
      }, task);
      if (mp.manual.length || mp.failed.length) {
        await servers.update(id, (m) => ({ ...m, pluginNotes: { manual: mp.manual, failed: mp.failed } }));
      }
    }
    // 选好的插件：下载失败的、要自己下载的记下来，详情页提示（不让建服务端失败）
    let plugins = null;
    if (servers.TYPES[type].plugins && Array.isArray(opts.plugins) && opts.plugins.length) {
      plugins = await require('./pluginhub').installInto(id, opts.plugins, { mc: opts.mc, type }, task);
      const hasIssues = Array.isArray(plugins.issues) && plugins.issues.length > 0;
      if (plugins.manual.length || plugins.failed.length || hasIssues) {
        await servers.update(id, (m) => ({ ...m, pluginNotes: { manual: plugins.manual, failed: plugins.failed, ...(hasIssues ? { issues: plugins.issues.map((x) => ({ title: x.title, detail: x.detail })) } : {}) } }));
      }
    }
    if (opts.world && opts.fromProfile) await copyWorld(id, opts.fromProfile, opts.world, task);
    await writeStartBat(id);
    return { id, port, mods: modsNote, plugins };
  } catch (e) {
    // 只删这次刚建的文件夹（里面还没有玩家的世界）
    if (await exists(dir)) await rmrf(dir).catch((x) => console.warn('[server] 清理没建好的服务端失败', x.message)); // pitfall-ok：刚建的空文件夹，没有玩家数据
    throw e;
  }
}

/** 「检查 Mod」的选择：{ Mod ID: true / false }，键只要字母数字和 ._- */
function cleanChoices(c) {
  const out = {};
  if (!c || typeof c !== 'object') return out;
  for (const [k, v] of Object.entries(c).slice(0, 2000)) if (typeof v === 'boolean' && /^[\w.\-+ ]{1,200}$/.test(k)) out[k.toLowerCase()] = v;
  return out;
}

/** 把客户端配置里的一个存档复制成服务端的世界（level-name = world） */
async function copyWorld(id, profileId, worldName, task) {
  const versions = require('../versions');
  const info = await versions.versionInfo(profileId);
  if (!info) throw new Error('客户端配置不在了');
  const src = path.join(versions.gameDirFor(profileId, info), 'saves', oneSegment(worldName, '存档名'));
  if (!(await exists(path.join(src, 'level.dat')))) throw new Error(`存档「${worldName}」里没有 level.dat，不像一个世界`);
  if (task) task.update({ detail: `复制存档「${worldName}」…`, progress: -1 });
  await copyDir(src, path.join(servers.dirOf(id), 'world'), { filter: (rel) => !/(^|[\\/])session\.lock$/i.test(rel) });
}

/** start.bat：离开启动器也能双击开服（用 PATH 里的 java；版本不对时说明要哪个版本） */
async function writeStartBat(id) {
  const meta = await servers.get(id);
  const args = require('./run').commandOf(meta).map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
  const text = [
    '@echo off',
    'chcp 65001 > nul',
    `rem ${meta.type} ${meta.mc} 服务端（极光启动器生成）。需要合适版本的 Java 在 PATH 里；在启动器里开服会自动挑 Java。`,
    'cd /d "%~dp0"',
    `java ${args}`,
    'pause',
    '',
  ].join('\r\n');
  await writeFileSafe(path.join(servers.dirOf(id), 'start.bat'), text);
}

/** 重新安装服务端程序（文件坏了、想换构建）：世界、Mod、设置都不动 */
async function reinstall(id, task) {
  const meta = await servers.get(id);
  if (require('./run').isRunning(id)) throw new Error('服务端还开着：先停服');
  const r = await install.install(id, { type: meta.type, mc: meta.mc, loader: meta.loader, loaderType: meta.loaderType }, task);
  await servers.update(id, (m) => ({ ...m, launch: r.launch, build: r.build || m.build, loader: r.loader || m.loader, loaderType: r.loaderType || m.loaderType }));
  await writeStartBat(id);
  return r;
}

module.exports = { create, copyWorld, writeStartBat, reinstall, cleanChoices };
