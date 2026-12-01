'use strict';
/**
 * Mod 配置器「只建服务端」：按方案的游戏版本和加载器装一个 Mod 服，再把清单里服务端要的 Mod 下进它的 mods 文件夹。
 * 只装在客户端的（Modrinth 上作者标了服务端不支持的、常见的客户端 Mod）不下，列出来告诉玩家：朋友的游戏里可以装，服务端不用。
 * 清单是界面传来的（和 planner:install 一样），下载地址只认 https；文件名只留最后一段。
 */
const path = require('path');
const fsp = require('fs').promises;

const loaders = require('../loaders');
const { downloadAll } = require('../../engine/downloader');
const { fileNameOnly } = require('../../engine/fileops');
const servers = require('./servers');
const create = require('./create');
const { KNOWN_CLIENT } = require('./modcheck');

const MOD_TYPES = ['fabric', 'quilt', 'forge', 'neoforge'];

/** 这个 Mod 只装在客户端吗：作者在 Modrinth 上标了服务端不支持，或者是常见的客户端 Mod */
function clientOnly(item) {
  if (item.serverSide === 'unsupported') return true;
  const key = String(item.slug || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return KNOWN_CLIENT.has(key) || KNOWN_CLIENT.has(String(item.slug || '').toLowerCase());
}

/** 清单里的 Mod 分成服务端要下的和只装在客户端的 */
function split(resolved) {
  const ok = ((resolved && resolved.items) || []).filter((i) => i.status === 'ok' && i.version && i.version.file && /^https:\/\//.test(i.version.file.url));
  return { server: ok.filter((i) => !clientOnly(i)), client: ok.filter(clientOnly) };
}

/**
 * opts：name（服务端名字）、plan（mc、loader）、resolved（配置器算好的清单）、memory
 * 返回 { id, port, downloaded, clientOnly: [名字] }
 */
async function createFromPlan(opts, task) {
  const plan = opts.plan || {};
  const loader = String(plan.loader || '');
  if (!MOD_TYPES.includes(loader)) throw new Error(`不能用 ${loader || '（没写）'} 建 Mod 服`);
  const mc = String(plan.mc || '');
  if (task) task.update({ detail: `查 ${loader} ${mc} 的版本`, progress: -1 });
  const list = await loaders.list(loader, mc);
  const lv = list.find((x) => x.recommended) || list.find((x) => x.stable) || list[0];
  if (!lv) throw new Error(`${loader} 不支持 Minecraft ${mc}`);
  const acc = require('../auth/accounts').find();
  const defOwner = acc && /^[A-Za-z0-9_]{1,16}$/.test(acc.name || '') ? acc.name : '';
  const owner = opts.owner !== undefined ? String(opts.owner).trim() : defOwner;
  const made = await create.create({ name: opts.name, type: loader, mc, loader: lv.version || lv.id, memory: opts.memory || 'auto', owner }, task);
  const { server, client } = split(opts.resolved);
  const dir = path.join(servers.dirOf(made.id), 'mods');
  await fsp.mkdir(dir, { recursive: true });
  const files = server.map((i) => ({ urls: [i.version.file.url], path: path.join(dir, fileNameOnly(i.version.file.filename, 'mod.jar')), sha1: i.version.file.sha1, size: i.version.file.size }));
  if (files.length) await downloadAll(files, { task, label: '下载服务端的 Mod' });
  // 没放进服务端的客户端 Mod 记在服务端信息里（配置器第 4 步、服务端页面显示）
  const names = client.map((i) => String(i.title || i.slug).slice(0, 80)).slice(0, 200);
  if (names.length) await servers.update(made.id, (m) => ({ ...m, clientOnlyMods: names }));
  return { id: made.id, port: made.port, downloaded: files.length, clientOnly: client.map((i) => i.title || i.slug) };
}

module.exports = { createFromPlan, split, clientOnly };
