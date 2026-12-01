'use strict';
/**
 * 新建服务端「选插件」这一步的后台（真联网）：
 * - 推荐清单：Paper 1.21.1、Purpur 1.20.1、Paper 1.12.2 各有哪些插件能直接下；常用的几个一定在（LuckPerms、CoreProtect、WorldEdit……）
 * - 搜索：三个站合在一起、同名的只留一个；SpigotMC 上外链和付费的标成「要自己下载」
 * - 下载：建一个假的 Paper 服务端，把几个插件（Modrinth、Hangar、SpigotMC 各一个）下进 plugins，每个 jar 里都有 plugin.yml；
 *   要自己下载的、没有这个版本的不让整件事失败，分开报出来；界面传来的地址不用（只认编号）
 *   electron scripts/regress/server-plugins-real.js（用 node 启动也行，会自己换成 Electron）
 */
if (!process.versions.electron) {
  const r = require('child_process').spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], { stdio: 'inherit', env: process.env, windowsHide: true });
  process.exit(r.status === null ? 1 : r.status);
}

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const H = require('./harness');

const { setup, check, finish } = H;

app.whenReady().then(async () => {
  try {
    setup('server-plugins-real');
    H.core('config').load();
    const hub = H.core('server/pluginhub');
    const ids = (r) => new Set(r.items.map((x) => x.id));

    const p21 = await hub.catalog({ mc: '1.21.1', type: 'paper', offline: true });
    const must = ['luckperms', 'essentialsx', 'coreprotect', 'worldedit', 'griefprevention', 'multiverse-core', 'viaversion', 'geyser', 'authmereloaded', 'chunky'];
    check('插件', 'Paper 1.21.1：常用的插件都查得到能直接下的版本', must.every((x) => ids(p21).has(x) && !p21.items.find((i) => i.id === x).res.manual), { have: p21.items.length, missing: must.filter((x) => !ids(p21).has(x)), failed: p21.failed });
    check('插件', 'Paper 1.21.1：离线服默认勾上登录插件；每个插件都有中文名、说明和推荐理由', p21.items.find((x) => x.id === 'authmereloaded').on && p21.items.every((x) => x.zh && x.desc && x.why));
    const p21on = await hub.catalog({ mc: '1.21.1', type: 'paper', offline: false });
    check('插件', '正版服（做正版验证）不默认勾登录插件', !p21on.items.find((x) => x.id === 'authmereloaded').on);
    const old = await hub.catalog({ mc: '1.12.2', type: 'paper', offline: true });
    check('插件', 'Paper 1.12.2：只给有 1.12.2 版本的（比 1.21.1 少），LuckPerms、WorldEdit 还在', old.items.length < p21.items.length && ids(old).has('luckperms') && ids(old).has('worldedit') && !ids(old).has('chunky'), { n: old.items.length });
    const pur = await hub.catalog({ mc: '1.20.1', type: 'purpur', offline: true });
    check('插件', 'Purpur 1.20.1 也有推荐', pur.items.length >= 15, pur.items.length);

    const s = await hub.search({ q: 'shop', mc: '1.21.1', type: 'paper' });
    const names = s.hits.map((x) => x.name.toLowerCase().replace(/[^a-z0-9]/g, ''));
    check('插件', '搜索「shop」：有结果、同名的只留一个、每个都有来源和网页', s.hits.length >= 5 && new Set(names).size === names.length && s.hits.every((x) => x.source && x.page), { n: s.hits.length, partial: s.partial });
    const s2 = await hub.search({ q: 'luckperms', mc: '1.21.1', type: 'paper' });
    check('插件', '搜索「luckperms」：第一个是 LuckPerms，带上中文名', s2.hits[0] && /luckperms/i.test(s2.hits[0].name) && s2.hits[0].zh === '权限管理', s2.hits.slice(0, 3));

    // 下载进一个假的服务端
    const servers = H.core('server/servers');
    const { id } = await servers.createDir('插件测试服');
    const res = await hub.installInto(id, [{ id: 'luckperms' }, { id: 'viaversion' }, { source: 'spigot', key: '34315' }, { id: 'citizens-not-in-catalog' }, { source: 'spigot', key: '13811' }, { source: 'evil', key: 'x' }, { url: 'https://example.org/evil.jar' }], { mc: '1.21.1', type: 'paper' }, null);
    const dir = path.join(servers.dirOf(id), 'plugins');
    const jars = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.jar')) : [];
    const { readPlugin } = H.core('server/plugins');
    const ymls = [];
    for (const j of jars) ymls.push(!!(await readPlugin(path.join(dir, j))));
    check('插件', '下载：LuckPerms、ViaVersion（Modrinth）和 Vault（SpigotMC）进了 plugins，每个 jar 里都有 plugin.yml', res.ok.length === 3 && jars.length === 3 && ymls.every(Boolean), { res, jars, ymls });
    check('插件', '下载：付费的 Citizens 记成「要自己下载」、带网页；资料里没有的、来源不认识的、只给地址的都不下', res.manual.length === 1 && /spigotmc\.org/.test(res.manual[0].page) && !jars.some((j) => /evil/i.test(j)), res);

    // 整条路：新建一个 Paper 服务端时带上插件（真的下 Paper），插件进了 plugins，要自己下载的记在服务端信息里（详情页提示用）
    const create = H.core('server/create');
    const made = await create.create({ name: '带插件的服', type: 'paper', mc: '1.21.1', memory: 'auto', plugins: [{ id: 'luckperms' }, { id: 'chunky' }, { source: 'spigot', key: '13811', name: 'Citizens' }] }, { update() {} });
    const pdir = path.join(servers.dirOf(made.id), 'plugins');
    const pj = fs.existsSync(pdir) ? fs.readdirSync(pdir).filter((f) => f.endsWith('.jar')) : [];
    const meta = await servers.get(made.id);
    check('插件', '新建 Paper 服务端时带上插件：LuckPerms、Chunky 装好了，付费的 Citizens 记在服务端信息里', pj.length === 2 && pj.some((f) => /luckperms/i.test(f)) && pj.some((f) => /chunky/i.test(f)) && meta.pluginNotes && meta.pluginNotes.manual.length === 1 && /Citizens/.test(meta.pluginNotes.manual[0].name), { pj, notes: meta.pluginNotes, plugins: made.plugins });
  } catch (e) {
    check('插件', '跑完没有出错', false, e.stack);
  }
  finish();
});
