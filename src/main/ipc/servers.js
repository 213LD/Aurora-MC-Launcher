'use strict';
/** IPC：服务端（腐竹版）——新建、开服停服、控制台、设置、同步 Mod、导出、删除 */

const path = require('path');
const { dialog } = require('electron');

const tasks = require('../engine/tasks');
const servers = require('../core/server/servers');
const create = require('../core/server/create');
const run = require('../core/server/run');
const servermods = require('../core/server/servermods');
const modcheck = require('../core/server/modcheck');
const memory = require('../core/server/memory');
const { ZipWriter } = require('../engine/zip');
const { handle, send, startTask, getWin } = require('./bus');
const { nm } = require('../../shared/i18n');

// 界面上能改的 server.properties 项（别的项玩家可以打开文件夹自己改）
const PROPS = {
  'server-port': (v) => { const n = Number(v); if (!(n > 0 && n <= 65535)) throw new Error('端口要在 1 ~ 65535 之间'); return String(n); },
  'online-mode': (v) => (v === true || v === 'true' ? 'true' : 'false'),
  'white-list': (v) => (v === true || v === 'true' ? 'true' : 'false'),
  pvp: (v) => (v === true || v === 'true' ? 'true' : 'false'),
  'allow-flight': (v) => (v === true || v === 'true' ? 'true' : 'false'),
  'enable-command-block': (v) => (v === true || v === 'true' ? 'true' : 'false'),
  motd: (v) => String(v).slice(0, 120),
  'max-players': (v) => { const n = Math.round(Number(v)); if (!(n >= 1 && n <= 1000)) throw new Error('最大人数要在 1 ~ 1000 之间'); return String(n); },
  difficulty: (v) => { if (!['peaceful', 'easy', 'normal', 'hard'].includes(v)) throw new Error('难度不对'); return v; },
  gamemode: (v) => { if (!['survival', 'creative', 'adventure', 'spectator'].includes(v)) throw new Error('游戏模式不对'); return v; },
  'view-distance': (v) => { const n = Math.round(Number(v)); if (!(n >= 2 && n <= 32)) throw new Error('视距要在 2 ~ 32 之间'); return String(n); },
  'spawn-protection': (v) => { const n = Math.round(Number(v)); if (!(n >= 0 && n <= 1000)) throw new Error('出生点保护要在 0 ~ 1000 之间'); return String(n); },
};

async function detail(id) {
  const meta = await servers.get(id);
  const { map } = await servers.readProps(id);
  return { ...meta, props: map, eula: await servers.eulaAccepted(id), status: run.status(id), modCount: memory.modCount(meta.dir), memoryMB: memory.effective(meta) };
}

/** 导出包里的开服说明 */
function readme(meta, noWorld) {
  const javaHint = /^1\.(\d+)/.test(meta.mc) && Number(/^1\.(\d+)/.exec(meta.mc)[1]) <= 16 ? 'Java 8' : /^1\.(17|18|19|20)(\.|$)/.test(meta.mc) && !/^1\.20\.[5-9]/.test(meta.mc) ? 'Java 17' : 'Java 21 或更新';
  return [
    `${meta.type} ${meta.mc} 服务端（极光启动器导出）`,
    '',
    // javaMin：这个服务端程序要的比游戏版本要的新（开服时认出来记下的）
    `1. 装好 ${meta.javaMin ? `Java ${meta.javaMin} 或更新` : javaHint}，确认在命令行里输入 java -version 能看到版本。`,
    '2. Windows：双击 start.bat。Linux：把 start.bat 里 java 开头的那一行复制出来，在这个文件夹里运行。',
    '3. 第一次开服前要阅读并同意 Minecraft EULA（https://aka.ms/MinecraftEULA）：把 eula.txt 里的 eula=false 改成 eula=true。',
    '4. 端口、人数、难度在 server.properties 里改；云服务器要在安全组 / 防火墙里放行这个端口（默认 25565）。',
    noWorld ? '5. 这个包里没有世界，第一次开服会新生成一个。' : '5. 世界在 world 文件夹里。',
    '',
  ].join('\r\n');
}

function register() {
  run.setEmitter((ch, payload) => send(ch, payload));

  handle('servers:types', () => servers.TYPES);
  // 新建服务端：每种类型能选的游戏版本；内存滑动条的上限和「自动」会用多少
  handle('servers:gameVersions', (type) => require('../core/server/gameversions').supported(String(type || '')));
  // 新建服务端「选插件」：推荐清单、搜索（Modrinth、Hangar、SpigotMC）、热门浏览与服务端补装
  handle('servers:pluginCatalog', (o = {}) => require('../core/server/pluginhub').catalog({ mc: String(o.mc || ''), type: String(o.type || ''), offline: !!o.offline }));
  handle('servers:pluginSearch', (o = {}) => require('../core/server/pluginhub').search({ q: String(o.q || ''), mc: String(o.mc || ''), type: String(o.type || '') }));
  handle('servers:pluginBrowse', (o = {}) => require('../core/server/pluginhub').browse(o || {}));
  handle('servers:modPluginCatalog', (o = {}) => require('../core/server/modplugins').catalog({ mc: String(o.mc || ''), type: String(o.type || ''), offline: !!o.offline }));
  handle('servers:modPluginBrowse', (o = {}) => require('../core/server/modplugins').browse(o || {}));
  handle('servers:modPluginInstall', async (id, picks, opts = {}) => {
    const sid = typeof id === 'string' ? id : '';
    const meta = await servers.get(sid);
    if (run.isRunning(sid)) throw new Error('服务端还开着：先停服再安装工具 Mod');
    const list = Array.isArray(picks) ? picks : [];
    if (!list.length) throw new Error('先挑至少一个要装的工具 Mod');
    return startTask(`安装工具 Mod 到服务端「${nm(sid)}」`, { kind: 'mod', lock: `server:${sid}`, meta: { name: sid }, doneText: '工具 Mod 已安装', failTitle: '安装工具 Mod 失败' },
      (task) => require('../core/server/modplugins').installInto(sid, list, { mc: meta.mc, type: meta.type, syncClient: !!(opts && opts.syncClient) }, task),
      (err, r) => {
        send('server:list');
        if (!err && r && r.ok && r.ok.length) send('notify', { level: 'ok', title: '工具 Mod 已安装', text: `已安装 ${r.ok.length} 个工具 Mod 到「${nm(sid)}」` });
      });
  });
  handle('servers:pluginIcons', (id) => require('../core/server/plugins').enrichIcons(typeof id === 'string' ? id : ''));
  handle('servers:pluginInstall', async (id, picks) => {
    const sid = typeof id === 'string' ? id : '';
    const meta = await servers.get(sid);
    if (run.isRunning(sid)) throw new Error('服务端还开着：先停服再安装插件');
    const list = Array.isArray(picks) ? picks : [];
    if (!list.length) throw new Error('先挑至少一个要装的插件');
    return startTask(`安装插件到服务端「${nm(sid)}」`, { kind: 'mod', lock: `server:${sid}`, meta: { name: sid }, doneText: '插件已安装', failTitle: '安装插件失败' },
      (task) => require('../core/server/pluginhub').installInto(sid, list, { mc: meta.mc, type: meta.type }, task),
      (err, r) => {
        send('server:list');
        if (!err && r && r.ok && r.ok.length) send('notify', { level: 'ok', title: '插件已安装', text: `已安装 ${r.ok.length} 个插件到「${nm(sid)}」` });
      });
  });
  handle('servers:installPluginVersion', async (id, params = {}) => {
    const sid = typeof id === 'string' ? id : '';
    await servers.get(sid);
    if (run.isRunning(sid)) throw new Error('服务端还开着：先停服再安装插件');
    const title = String((params && params.title) || '插件').slice(0, 80);
    return startTask(`下载 ${nm(title)} 到服务端「${nm(sid)}」`, { kind: 'mod', lock: `server:${sid}`, meta: { name: sid }, doneText: '插件已安装', failTitle: '下载插件失败' },
      (task) => require('../core/server/pluginhub').installVersion(sid, params || {}, task),
      (err) => {
        send('server:list');
        if (!err) send('notify', { level: 'ok', title: '插件下载完成', text: `${nm(title)} 已安装到服务端「${nm(sid)}」` });
      });
  });
  handle('servers:memoryPlan', (type, mods) => memory.plan(String(type || ''), Math.max(0, Number(mods) || 0)));
  handle('servers:list', async () => (await servers.list()).map((s) => ({ ...s, status: run.status(s.id) })));
  handle('servers:get', (id) => detail(id));
  handle('servers:create', (opts = {}) => {
    const name = servers.validateName(opts.name);
    return startTask(`新建服务端「${nm(name)}」`, { kind: 'install', lock: `server:${name}`, meta: { name }, doneText: '建好了', failTitle: '新建服务端失败' },
      (task) => create.create({ ...opts, name }, task), () => send('server:list'));
  });
  // Mod 配置器「只建服务端」：装 Mod 服、下服务端要的 Mod
  handle('servers:createFromPlan', (opts = {}) => {
    const name = servers.validateName(opts.name);
    return startTask(`新建服务端「${nm(name)}」`, { kind: 'install', lock: `server:${name}`, meta: { name }, doneText: '建好了', failTitle: '新建服务端失败' },
      (task) => require('../core/server/fromplan').createFromPlan({ ...opts, name }, task), () => send('server:list'));
  });
  // 权限组：看现在的样子、按模板生成、保存（开着马上设，关着下次开服设）、第一次开服的卡片、一键装 LuckPerms
  const perms = require('../core/server/perms');
  run.onReady((id) => perms.onReady(id).then(() => send('server:list')));
  run.onJoin((id, name) => perms.onPlayerJoin(id, name).then((ok) => { if (ok) send('server:list'); }));
  require('../core/server/serverbackup').initAutoBackup(() => send('server:list'));
  handle('servers:perms', async (id) => { await servers.get(id); return perms.info(id); });
  handle('servers:permsTemplate', async (id, tpl, owner) => {
    const i = await perms.info(id);
    return perms.fromTemplate(String(tpl || 'survival'), i.libs.map((l) => l.key).filter((k) => k !== 'minecraft'), { owner: /^[A-Za-z0-9_]{1,16}$/.test(String(owner || '')) ? String(owner) : '' });
  });
  handle('servers:setPerms', (id, groups) => perms.save(id, groups));
  handle('servers:firstSetup', async (id) => { await servers.update(id, (m) => ({ ...m, firstSetupDone: true })); return detail(id); });
  handle('servers:installLuckPerms', async (id) => {
    const meta = await servers.get(id);
    const t = servers.TYPES[meta.type] || {};
    if (t.plugins) return require('../core/server/pluginhub').installInto(id, [{ id: 'luckperms' }], { mc: meta.mc, type: meta.type });
    if (!t.mods) throw new Error('原版服务端装不了权限插件');
    // Mod 服：LuckPerms 的 Mod 版（Modrinth 上同一个项目，按加载器挑）
    const modrinth = require('../core/modrinth');
    const v = modrinth.bestVersion(await modrinth.projectVersions('luckperms', { loader: meta.type, gameVersion: meta.mc }));
    const f = v && (v.files.find((x) => x.primary) || v.files[0]);
    if (!f) throw new Error(`LuckPerms 没有 ${meta.type} ${meta.mc} 的版本`);
    const { downloadFile } = require('../engine/downloader');
    await downloadFile({ urls: [f.url], path: path.join(servers.dirOf(id), 'mods', require('../engine/fileops').fileNameOnly(f.filename, 'luckperms.jar')), sha1: f.sha1, size: f.size }, {});
    return { ok: ['LuckPerms'], manual: [], failed: [] };
  });
  handle('servers:acceptEula', async (id, agreed) => {
    // 只有玩家在界面上勾了「我同意」才会走到这里（agreed 必须是 true）
    if (agreed !== true) throw new Error('要先勾选同意 EULA');
    await servers.acceptEula(id);
    return detail(id);
  });
  handle('servers:start', async (id) => {
    await servers.get(id);
    return tasks.run({ title: `开服：${nm(id)}`, kind: 'launch', meta: { name: id }, doneText: '服务端已启动' }, (task) => run.start(id, task));
  });
  handle('servers:stop', (id, force) => run.stop(id, { force: !!force }));
  handle('servers:command', (id, cmd) => run.command(id, cmd));
  handle('servers:lines', (id, after) => run.lines(id, { after: Number(after) || 0 }));
  handle('servers:running', () => run.all());
  handle('servers:setProps', async (id, patch = {}) => {
    await servers.get(id);
    const clean = {};
    for (const [k, v] of Object.entries(patch)) { if (PROPS[k]) clean[k] = PROPS[k](v); }
    await servers.writeProps(id, clean);
    return detail(id);
  });
  handle('servers:setMeta', async (id, patch = {}) => {
    await servers.update(id, (m) => {
      const out = { ...m };
      if (patch.memory === 'auto') out.memory = { auto: true };
      else if (patch.memory != null) {
        const n = Math.round(Number(patch.memory));
        const cap = memory.capMB();
        if (!(n >= 512 && n <= cap)) throw new Error(`内存要在 512 MB ~ ${Math.round(cap / 102.4) / 10} GB（电脑总内存的 90%）之间`);
        out.memory = { max: n };
      }
      if (typeof patch.jvmArgs === 'string') out.jvmArgs = patch.jvmArgs.slice(0, 2000);
      if (patch.pluginNotes === null) delete out.pluginNotes; // 「要自己下载的插件」提示点了「知道了」
      if (typeof patch.java === 'string') out.java = patch.java === 'auto' || path.isAbsolute(patch.java) ? patch.java : 'auto';
      if (patch.autoBackup && typeof patch.autoBackup === 'object') {
        out.autoBackup = require('../core/server/serverbackup').normalizeAutoBackup(patch.autoBackup);
      }
      return out;
    });
    if (patch.autoBackup) require('../core/server/serverbackup').reschedule(id).catch(() => {}); // pitfall-ok：重排定时备份失败不阻断保存
    await create.writeStartBat(id);
    return detail(id);
  });
  handle('servers:syncStatus', (id) => servermods.syncStatus(id));
  handle('servers:sync', async (id) => {
    if (run.isRunning(id)) throw new Error('服务端还开着：先停服再同步 Mod');
    return startTask(`同步 Mod 到服务端「${nm(id)}」`, { kind: 'mod', lock: `server:${id}`, meta: { name: id }, doneText: '同步好了', failTitle: '同步失败' }, (task) => servermods.applySync(id, task), () => send('server:list'));
  });
  handle('servers:mods', async (id) => ({ mods: await servermods.serverMods(id) }));
  // 一键检查 Mod：新建时按游戏配置查；建好以后按这个服务端记着的选择查
  handle('servers:checkMods', (profileId) => modcheck.check(String(profileId || '')));
  handle('servers:checkServerMods', async (id) => {
    const meta = await servers.get(id);
    if (!meta.fromProfile) throw new Error('这个服务端没有对应的游戏配置');
    return modcheck.check(meta.fromProfile, { choices: meta.modChoices || {} });
  });
  handle('servers:setModChoices', async (id, choices) => {
    const clean = create.cleanChoices(choices);
    await servers.update(id, (m) => ({ ...m, modChoices: clean }));
    return servermods.syncStatus(id);
  });
  handle('servers:tps', (id) => run.tps(id));
  // 插件服：装了哪些插件（名字、介绍、命令、配置文件）、百科链接；插件介绍点了才在线翻译；读取/保存/定位插件配置文件
  handle('servers:plugins', async (id) => { await servers.get(id); return require('../core/server/plugins').list(id); });
  handle('servers:pluginLinks', (name) => require('../core/server/plugins').links(String(name || '').slice(0, 80)));
  handle('servers:pluginCheckUpdates', (id) => require('../core/server/plugins').checkUpdates(typeof id === 'string' ? id : ''));
  handle('servers:pluginUpdate', async (id, files) => {
    const sid = typeof id === 'string' ? id : '';
    await servers.get(sid);
    if (run.isRunning(sid)) throw new Error('服务端还开着：先停服再更新插件');
    const list = Array.isArray(files) ? files.filter((x) => typeof x === 'string' && x) : [];
    if (!list.length) throw new Error('没有要更新的插件');
    return startTask(`更新 ${list.length} 个服务端插件（${nm(sid)}）`, { kind: 'mod', lock: `server:${sid}`, meta: { name: sid }, doneText: '插件更新完成', failTitle: '插件更新失败' },
      (task) => require('../core/server/plugins').applyUpdates(sid, list, task),
      (err, res) => {
        send('server:list');
        if (!err && res && res.updated) send('notify', { level: 'ok', title: '插件更新完成', text: `已更新 ${res.updated.length} 个插件` });
      });
  });
  handle('servers:pluginRemove', async (id, file, opts = {}) => {
    const sid = typeof id === 'string' ? id : '';
    await servers.get(sid);
    if (run.isRunning(sid)) throw new Error('服务端还开着：先停服再删除插件');
    const r = await require('../core/server/plugins').removePlugin(sid, typeof file === 'string' ? file : '', { permanent: !!(opts && opts.permanent) });
    send('server:list');
    return r;
  });
  handle('servers:pluginConfigRead', (id, rel) => require('../core/server/plugins').readConfig(typeof id === 'string' ? id : '', typeof rel === 'string' ? rel : ''));
  handle('servers:pluginConfigWrite', (id, rel, content) => require('../core/server/plugins').writeConfig(typeof id === 'string' ? id : '', typeof rel === 'string' ? rel : '', content));
  handle('servers:pluginConfigPath', (id, rel, kind) => require('../core/server/plugins').configPath(typeof id === 'string' ? id : '', typeof rel === 'string' ? rel : '', kind === 'dir' ? 'dir' : 'file'));
  handle('servers:translate', (text, lang, opts = {}) => require('../core/translate').translate(String(text || ''), String(lang || 'zh-CN'), { noCache: !!(opts && opts.noCache) }));
  handle('servers:translateSites', (text, lang) => require('../core/translate').sites(String(text || ''), String(lang || 'zh-CN')));
  // 管理员和封禁：每个服务端自己的列表；开着发命令，没开改文件
  handle('servers:admin', async (id) => { await servers.get(id); return require('../core/server/admin').lists(id); });
  handle('servers:adminAct', async (id, action, target, reason) => { await servers.get(id); return require('../core/server/admin').act(id, String(action || ''), target, reason); });
  // 常用游戏规则：开着时发命令查 / 改，没开时读 / 写世界的 level.dat
  handle('servers:gamerules', async (id) => { await servers.get(id); return require('../core/server/gamerules').list(id); });
  handle('servers:setGamerule', async (id, key, value) => { await servers.get(id); return require('../core/server/gamerules').set(id, String(key || ''), value); });
  // 一键排查：不开服的检查；二分排查（会开很多次服，在任务中心里看进度）；停用 / 启用服务端里的 Mod 与插件；反向推荐降级
  handle('servers:diagnose', (id) => require('../core/server/troubleshoot').diagnose(id));
  handle('servers:recommendDowngrades', (id) => require('../core/server/troubleshoot').recommendDowngrades(id));
  handle('servers:setMods', async (id, map) => { const n = await require('../core/server/troubleshoot').setMods(id, map || {}); send('server:list'); return n; });
  handle('servers:setPlugins', async (id, map) => { const n = await require('../core/server/troubleshoot').setPlugins(id, map || {}); send('server:list'); return n; });
  handle('servers:bisect', async (id) => {
    await servers.get(id);
    if (run.isRunning(id)) throw new Error('服务端还开着：先停服再排查');
    return startTask(`服务端二分排查：${nm(id)}`, { kind: 'troubleshoot', lock: `server:${id}`, meta: { name: id }, doneText: '排查完了', failTitle: '二分排查没做完' },
      (task) => require('../core/server/troubleshoot').bisect(id, task), (err, r) => { send('server:list'); if (!err) send('server:bisect', { id, result: r }); });
  });
  handle('servers:addresses', async (id) => {
    const { map } = await servers.readProps(id);
    return run.addresses(Number(map['server-port']) || 25565);
  });
  // 打包前给玩家看：包里有什么、多大
  handle('servers:exportInfo', async (id) => {
    const meta = await servers.get(id);
    const size = async (p) => { let n = 0; let c = 0; const walk = async (d) => { let l = []; try { l = await require('fs').promises.readdir(d, { withFileTypes: true }); } catch { return; } for (const e of l) { const f = path.join(d, e.name); if (e.isDirectory()) await walk(f); else { try { n += (await require('fs').promises.stat(f)).size; c++; } catch { /* 读不了的不算 */ } } } }; await walk(p); return { bytes: n, files: c }; };
    const { map } = await servers.readProps(id);
    const level = path.basename(map['level-name'] || 'world');
    const mods = await servermods.serverMods(id);
    return { world: await size(path.join(meta.dir, level)), all: await size(meta.dir), backups: await size(path.join(meta.dir, 'aurora-backups')), mods: mods.length, level, type: meta.type, mc: meta.mc };
  });
  handle('servers:reinstall', (id) => startTask(`重新安装服务端程序「${nm(id)}」`, { kind: 'install', lock: `server:${id}`, meta: { name: id }, doneText: '装好了', failTitle: '重新安装失败' }, (task) => create.reinstall(id, task)));
  handle('servers:backupWorld', (id) => {
    if (run.isRunning(id)) throw new Error('服务端开着时世界正在写，先停服再备份');
    return startTask(`备份服务端「${nm(id)}」的世界`, { kind: 'backup', meta: { name: id }, doneText: '备份好了', failTitle: '备份失败' }, (task) => servermods.backupWorld(id, 'manual', task));
  });
  // 服务端完整备份与恢复（世界 + 多世界配置 / 权限组 / 插件配置 / Mod）
  handle('servers:backupInspect', (id) => require('../core/server/serverbackup').inspect(id));
  handle('servers:backupList', (id) => require('../core/server/serverbackup').list(id));
  handle('servers:backupCreate', (id, opts = {}) => {
    if (run.isRunning(id)) throw new Error('服务端还开着：先停服再备份');
    return startTask(`备份服务端「${nm(id)}」`, { kind: 'backup', lock: `server:${id}`, meta: { name: id }, doneText: '备份完成', failTitle: '服务端备份失败' },
      (task) => require('../core/server/serverbackup').create(id, opts || {}, task),
      (err) => { send('server:list'); if (!err) send('notify', { level: 'ok', title: '服务端备份完成', text: `「${nm(id)}」已备份到 aurora-backups` }); });
  });
  handle('servers:backupRestore', (id, file, opts = {}) => {
    if (run.isRunning(id)) throw new Error('服务端还开着：先停服再恢复备份');
    return startTask(`恢复服务端「${nm(id)}」备份`, { kind: 'backup', lock: `server:${id}`, meta: { name: id }, doneText: '恢复完成', failTitle: '恢复备份失败' },
      (task) => require('../core/server/serverbackup').restore(id, file, opts || {}, task),
      (err) => { send('server:list'); if (!err) send('notify', { level: 'ok', title: '服务端备份已恢复', text: `「${nm(id)}」恢复完成，并已保留恢复前撤销备份` }); });
  });
  handle('servers:backupRemove', (id, file) => require('../core/server/serverbackup').remove(id, file));
  handle('servers:backupLpExport', (id) => require('../core/server/serverbackup').exportLuckPerms(id));
  handle('servers:remove', async (id) => {
    if (run.isRunning(id)) throw new Error('服务端还开着：先停服再删除');
    await servers.remove(id);
    send('server:list');
    return true;
  });
  handle('servers:folder', (id) => servers.folderOf(id));
  handle('servers:worlds', async (profileId) => {
    const versions = require('../core/versions');
    const info = await versions.versionInfo(profileId);
    if (!info) return [];
    const list = await require('../core/profiles').listWorlds(versions.gameDirFor(profileId, info));
    return list.map((w) => ({ name: w.name, lastPlayed: w.lastPlayed }));
  });
  // 导出成 zip（上传到云服务器用）：不带启动器自己的备份
  handle('servers:export', async (id, opts = {}) => {
    const meta = await servers.get(id);
    if (run.isRunning(id)) throw new Error('服务端开着时世界正在写，先停服再导出');
    const r = await dialog.showSaveDialog(getWin(), { title: '导出服务端', defaultPath: `${id}.zip`, filters: [{ name: 'ZIP', extensions: ['zip'] }] });
    if (r.canceled || !r.filePath) return null;
    const dest = r.filePath;
    return startTask(`导出服务端「${nm(id)}」`, { kind: 'backup', meta: { name: id }, doneText: '导出好了', failTitle: '导出失败' }, async (task) => {
      const z = await ZipWriter.create(dest);
      try {
        // 压缩包里是「名字/……」；第二段是 aurora-backups 的（启动器自己的备份）和 session.lock 不要
        const { map } = await servers.readProps(id);
        const level = path.basename(map['level-name'] || 'world');
        const noWorld = opts.world === false;
        await z.addDir(id, meta.dir, (rel) => {
          const top = rel.split('/')[1];
          if (top === 'aurora-backups' || /(^|\/)session\.lock$/.test(rel)) return false;
          if (noWorld && (top === level || top === `${level}_nether` || top === `${level}_the_end`)) return false;
          return true;
        }, { signal: task.signal, onFile: (f) => task.update({ detail: f, progress: -1 }) });
        // 包里放一份说明：上传到云服务器以后怎么开
        await z.addBuffer(`${id}/开服说明.txt`, Buffer.from(readme(meta, noWorld), 'utf8'));
        await z.close();
      } catch (e) { await z.abort().catch(() => {}); throw e; } // pitfall-ok：导出失败删掉写了一半的 zip，原错误照样抛出
      return dest;
    });
  });
}

module.exports = register;
