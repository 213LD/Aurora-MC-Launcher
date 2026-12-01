'use strict';
/**
 * 新建游戏配置时勾了「同时建一个服务端」：配置装好后接着建（另一个任务）。
 * want：{ type }（界面上选的）或 true（老的勾选框：按配置的加载器）。能选的：
 * - 纯净版、纯净版+（kind 是 vanilla）：原版、Paper、Purpur，不给 Mod 服（纯净版+ 的 Mod 只在客户端起作用）
 * - 装了 Mod 加载器的：和配置一样的 Mod 服、Paper、Purpur、原版（都不带 Mod），混合端 Arclight（Quilt 没有）、Mohist（只有 Forge）
 */
const { startTask, send } = require('./bus');
const { nm } = require('../../shared/i18n');

const MOD = ['fabric', 'quilt', 'forge', 'neoforge'];

function allowed(kind) {
  if (!MOD.includes(kind)) return ['vanilla', 'paper', 'purpur'];
  return [kind, 'paper', 'purpur', 'vanilla', ...(kind === 'quilt' ? [] : ['arclight']), ...(kind === 'forge' ? ['mohist'] : [])];
}

/** profileId：刚装好的配置；mc；loader：{ type, version, full }；kind：'vanilla'（纯净版、纯净版+）或加载器 */
function createServerFor(profileId, { mc, loader, kind, want }) {
  const list = allowed(kind);
  const type = want && typeof want === 'object' && list.includes(want.type) ? want.type : list[0];
  if (MOD.includes(type) && !(loader && loader.type === type)) {
    send('notify', { level: 'warn', title: '没有生成服务端', text: `${type} 的服务端要和配置用一样的加载器` });
    return;
  }
  const servers = require('../core/server/servers');
  const sanitizedName = /[!+]/.test(String(profileId || ''));
  const base = `${servers.sanitizeName(profileId)}-服务端`;
  let name = base;
  servers.list().then(async (all) => {
    for (let i = 2; all.some((s) => s.id === name); i++) name = `${base} ${i}`;
    const acc = require('../core/auth/accounts').find();
    const defOwner = acc && /^[A-Za-z0-9_]{1,16}$/.test(acc.name || '') ? acc.name : '';
    const owner = want && typeof want === 'object' && want.owner !== undefined ? String(want.owner).trim() : defOwner;
    const opts = { name, type, mc, fromProfile: profileId, memory: 'auto', owner };
    if (MOD.includes(type)) opts.loader = loader.full || loader.version;
    if (type === 'arclight' && loader) opts.loaderType = loader.type;
    startTask(`新建服务端「${nm(name)}」`, { kind: 'install', lock: `server:${name}`, meta: { name }, doneText: '建好了', failTitle: '新建服务端失败' },
      (task) => require('../core/server/create').create(opts, task),
      (err) => {
        send('server:list');
        if (!err) send('notify', { level: 'ok', title: '服务端建好了', text: sanitizedName ? `「${nm(name)}」：到「服务端」页勾选同意 EULA 就能开服（原配置名含 ! 或 +，服务端名已自动调整以兼容服务端路径要求）` : `「${nm(name)}」：到「服务端」页勾选同意 EULA 就能开服` });
      });
  }).catch((e) => send('notify', { level: 'warn', title: '没有生成服务端', text: e.message }));
}

module.exports = { createServerFor, allowed };
