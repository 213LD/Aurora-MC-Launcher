'use strict';
/**
 * 服务端的权限组（「权限」页签、第一次开服后的「一键设好权限组」）。
 * 启动器记一份想要的样子（服务端信息里的 perms），按装的权限插件变成控制台命令：
 *   LuckPerms（插件服和 Fabric / Forge / NeoForge 的 Mod 版都一样）、GroupManager、PermissionsEx。
 * 服务端开着时马上发；关着时记进 perms.pending，下次开服开好（Done）后自动发（权限插件要开着才认命令）。
 * 每个组：{ id, name, level（player / helper / admin / owner）, members: [玩家名], nodes: [权限节点] }；
 * 组按等级一个接一个继承（协管有玩家的、管理员有协管的……），服主再加一个 *（所有权限）。
 */
const servers = require('./servers');
const run = require('./run');
const { LEVELS, LIB, keyOf } = require('./cmdlib');

const NAME_RE = /^[A-Za-z0-9_]{1,16}$/;
const GROUP_RE = /^[a-z0-9_-]{1,24}$/;
// 节点只要字母数字和 . _ - *（拼进命令，不能带空格和别的）
const NODE_RE = /^[A-Za-z0-9_.*-]{1,120}$/;
const ORDER = LEVELS.map((l) => l.id);

/** 装的是哪个权限插件：插件名单（plugin.yml 的 name）、mods 里的文件名 */
function detect({ plugins = [], mods = [] } = {}) {
  const names = plugins.map((p) => String(p.name || p).toLowerCase().replace(/[^a-z0-9]/g, ''));
  if (names.includes('luckperms') || mods.some((f) => /luckperms/i.test(f))) return 'luckperms';
  if (names.includes('groupmanager')) return 'groupmanager';
  if (names.includes('permissionsex')) return 'pex';
  return null;
}

/** 模板：朋友一起玩（玩家、管理员）、生存服（玩家、协管、管理员、服主）、从空白开始（只有玩家） */
const TEMPLATES = {
  friends: ['player', 'admin'],
  survival: ['player', 'helper', 'admin', 'owner'],
  blank: ['player'],
};
const GROUP_ID = { player: 'default', helper: 'helper', admin: 'admin', owner: 'owner' };

/** 按模板和装了的插件生成组：每组放「建议给这一级」的命令的权限节点 */
function fromTemplate(tpl, installedKeys, { owner = '' } = {}) {
  const levels = TEMPLATES[tpl] || TEMPLATES.survival;
  const libs = ['minecraft', ...installedKeys].filter((k) => LIB[k]);
  const idx = (x) => ORDER.indexOf(x);
  return levels.map((lv, i) => {
    // 模板里没有的等级，命令归到上面最近的一级（朋友一起玩没有协管，协管的命令给管理员）；最上面一级把更高的也拿上
    const lo = i === 0 ? -1 : idx(levels[i - 1]);
    const hi = i === levels.length - 1 ? ORDER.length : idx(lv);
    const take = ORDER.filter((x) => idx(x) > lo && idx(x) <= hi);
    const nodes = [...new Set(libs.flatMap((k) => LIB[k].cmds.filter((c) => take.includes(c.level)).map((c) => c.node)))];
    const top = i === levels.length - 1 && levels.length > 1;
    return { id: GROUP_ID[lv], name: LEVELS.find((l) => l.id === lv).name, level: lv, members: top && owner ? [owner] : [], nodes: lv === 'owner' ? [...nodes, '*'] : nodes };
  });
}

/** 把界面传来的组整理干净（名字、节点只留认得的写法） */
function clean(groups) {
  const out = [];
  for (const g of Array.isArray(groups) ? groups.slice(0, 12) : []) {
    if (!g || !GROUP_RE.test(String(g.id || ''))) continue;
    out.push({
      id: String(g.id), name: String(g.name || g.id).slice(0, 24), level: ORDER.includes(g.level) ? g.level : 'player',
      members: [...new Set((g.members || []).map(String).filter((n) => NAME_RE.test(n)))].slice(0, 200),
      nodes: [...new Set((g.nodes || []).map(String).filter((n) => NODE_RE.test(n)))].slice(0, 500),
    });
  }
  return out;
}

// 各插件的命令写法
const SYNTAX = {
  luckperms: {
    create: (g) => (g === 'default' ? null : `lp creategroup ${g}`),
    parent: (g, p) => `lp group ${g} parent add ${p}`,
    allow: (g, n) => `lp group ${g} permission set ${n} true`,
    unset: (g, n) => `lp group ${g} permission unset ${n}`,
    member: (u, g) => `lp user ${u} parent set ${g}`,
  },
  groupmanager: {
    gid: (g) => (g === 'default' ? 'Default' : g.charAt(0).toUpperCase() + g.slice(1)),
    create: (g) => (g === 'Default' ? null : `mangadd ${g}`),
    parent: (g, p) => `mangaddi ${g} ${p}`,
    allow: (g, n) => `mangaddp ${g} ${n}`,
    unset: (g, n) => `mangdelp ${g} ${n}`,
    member: (u, g) => `manuadd ${u} ${g}`,
  },
  pex: {
    create: (g) => (g === 'default' ? null : `pex group ${g} create`),
    parent: (g, p) => `pex group ${g} parents set ${p}`,
    allow: (g, n) => `pex group ${g} add ${n}`,
    unset: (g, n) => `pex group ${g} remove ${n}`,
    member: (u, g) => `pex user ${u} group set ${g}`,
  },
};

/** 从上一次设好的（prev）变成这一次的（next）要发哪些命令 */
function commandsFor(plugin, next, prev = []) {
  const S = SYNTAX[plugin];
  if (!S) return [];
  const gid = (g) => (S.gid ? S.gid(g) : g);
  const out = [];
  const sorted = [...next].sort((a, b) => ORDER.indexOf(a.level) - ORDER.indexOf(b.level));
  sorted.forEach((g, i) => {
    const was = prev.find((x) => x.id === g.id);
    const c = S.create(gid(g.id));
    if (c && !was) out.push(c);
    if (i > 0 && (!was || !prev.length)) out.push(S.parent(gid(g.id), gid(sorted[i - 1].id)));
    for (const n of g.nodes) if (!was || !was.nodes.includes(n)) out.push(S.allow(gid(g.id), n));
    if (was) for (const n of was.nodes) if (!g.nodes.includes(n)) out.push(S.unset(gid(g.id), n));
    for (const u of g.members) if (!was || !was.members.includes(u)) out.push(S.member(u, gid(g.id)));
  });
  // 从某组里拿掉的人回到「玩家」组
  for (const was of prev) for (const u of was.members) if (!next.some((g) => g.members.includes(u)) && was.id !== 'default') out.push(S.member(u, gid('default')));
  return out;
}

/** 这个服务端装了哪些插件、库里有中文说明的是哪些（权限页签用） */
async function info(id) {
  const meta = await servers.get(id);
  const t = servers.TYPES[meta.type] || {};
  let plugins = [];
  if (t.plugins) { try { plugins = ((await require('./plugins').list(id)) || {}).plugins || []; } catch { plugins = []; } } // pitfall-ok：读不到插件就当没装
  let mods = [];
  if (t.mods) { try { mods = require('fs').readdirSync(require('path').join(servers.dirOf(id), 'mods')).filter((f) => f.endsWith('.jar')); } catch { mods = []; } } // pitfall-ok：没有 mods 文件夹
  const plugin = detect({ plugins, mods });
  const modKeys = mods.map((f) => keyOf(String(f).replace(/\.jar$/i, '').replace(/[-_+]\d.*$/, ''))).filter(Boolean);
  const keys = [...new Set([...plugins.map((p) => keyOf(p.name)), ...modKeys].filter(Boolean))];
  if (plugin === 'luckperms' && !keys.includes('luckperms')) keys.push('luckperms');
  // plugin.yml 里写了、中文库里没有的命令：给插件自己写的说明
  const extra = plugins.filter((p) => !keyOf(p.name)).map((p) => ({ plugin: p.name, cmds: (p.commands || []).map((c) => ({ cmd: `/${c.name}`, desc: c.description, usage: c.usage })) })).filter((x) => x.cmds.length);
  const perms = meta.perms || {};
  return {
    plugin, kind: t.plugins ? 'plugin' : t.mods ? 'mod' : 'vanilla', running: run.isRunning(id),
    groups: perms.groups || [], pending: (perms.pending || []).length, firstDone: !!meta.firstSetupDone, everReady: !!meta.everReady, owner: meta.owner || '',
    libs: ['minecraft', ...keys].filter((k) => LIB[k]).map((k) => ({ key: k, zh: LIB[k].zh, cmds: LIB[k].cmds })), levels: LEVELS, extra,
  };
}

/** 保存想要的组：开着马上发命令，关着记下来下次开服发。返回 { applied: 发了几条, queued: 排着几条 } */
async function save(id, groups) {
  const meta = await servers.get(id);
  const t = servers.TYPES[meta.type] || {};
  const i = await info(id);
  if (!i.plugin) throw new Error(t.plugins ? '还没装权限插件：先装 LuckPerms' : t.mods ? '这个 Mod 服还没有权限插件：可以装 LuckPerms 的 Mod 版' : '原版服务端没有权限插件，只有管理员（OP）');
  const next = clean(groups);
  const prev = (meta.perms && meta.perms.applied) || [];
  const cmds = commandsFor(i.plugin, next, prev);
  if (run.isRunning(id) && run.status(id).ready) {
    for (const c of cmds) run.command(id, c);
    await servers.update(id, (m) => ({ ...m, perms: { plugin: i.plugin, groups: next, applied: next, pending: [] } }));
    return { applied: cmds.length, queued: 0 };
  }
  const pending = [...((meta.perms && meta.perms.pending) || []), ...cmds].slice(-2000);
  await servers.update(id, (m) => ({ ...m, perms: { plugin: i.plugin, groups: next, applied: next, pending } }));
  return { applied: 0, queued: pending.length };
}

/** 核对 ops 列表里是否真的已有能对目标名字生效的 OP 记录 */
function isEffectiveOp(ops, owner, { format = 'json', onlineMode = false } = {}) {
  const admin = require('./admin');
  const name = String(owner || '').trim();
  if (!name || !Array.isArray(ops)) return false;
  if (format === 'txt') return ops.some((o) => String(o.name || '').toLowerCase() === name.toLowerCase());
  const offUuid = admin.offlineUuid(name);
  if (!onlineMode) {
    // 离线服原版按小写名字写 ops.json 时 UUID 会按小写重算，必须名字精确一致才算对该玩家生效
    return ops.some((o) => o && o.name === name && (!o.uuid || String(o.uuid).toLowerCase() === offUuid));
  }
  return ops.some((o) => o && String(o.name || '').toLowerCase() === name.toLowerCase() && o.uuid && String(o.uuid).toLowerCase() !== offUuid);
}

/** 开服开好（Done）以后：第一次的话记下来（第一次开服的卡片）；服主还没设管理员就设（确认写入才标 ownerOpped）；排着的权限命令发出去 */
async function onReady(id) {
  let meta;
  try { meta = await servers.get(id); } catch { return; } // pitfall-ok：服务端信息读不到就什么都不做
  const patch = {};
  if (!meta.everReady) patch.everReady = true;
  if (meta.owner && !meta.ownerOpped && NAME_RE.test(meta.owner)) {
    try {
      const admin = require('./admin');
      const { map } = await servers.readProps(id);
      const onlineMode = map['online-mode'] !== 'false';
      const cur = await admin.lists(id);
      if (isEffectiveOp(cur.ops, meta.owner, { format: cur.format, onlineMode })) {
        patch.ownerOpped = true;
      } else {
        const after = await admin.act(id, 'op', meta.owner);
        if (after && !after.note && isEffectiveOp(after.ops, meta.owner, { format: after.format, onlineMode })) {
          patch.ownerOpped = true;
        }
      }
    } catch (e) { console.warn('[perms] 设服主为管理员失败', e.message); }
  }
  const pending = (meta.perms && meta.perms.pending) || [];
  for (const c of pending) run.command(id, c);
  if (pending.length) patch.perms = { ...meta.perms, pending: [] };
  if (Object.keys(patch).length) await servers.update(id, (m) => ({ ...m, ...patch }));
}

/** 服主第一次进服时如果还没获得有效 OP（比如离线模式首次 op 被原版小写化了、或之前 op 没落盘），用进服时的真实玩家名补设 */
async function onPlayerJoin(id, playerName) {
  let meta;
  try { meta = await servers.get(id); } catch { return false; } // pitfall-ok：服务端信息读不到就不处理
  if (!meta.owner || meta.ownerOpped || !NAME_RE.test(playerName)) return false;
  if (String(playerName).toLowerCase() !== String(meta.owner).toLowerCase()) return false;
  if (!run.isRunning(id) || !run.status(id).ready) return false;
  try {
    const admin = require('./admin');
    const { map } = await servers.readProps(id);
    const onlineMode = map['online-mode'] !== 'false';
    const cur = await admin.lists(id);
    if (isEffectiveOp(cur.ops, playerName, { format: cur.format, onlineMode })) {
      await servers.update(id, (m) => ({ ...m, ownerOpped: true }));
      return true;
    }
    const after = await admin.act(id, 'op', playerName);
    if (after && isEffectiveOp(after.ops, playerName, { format: after.format, onlineMode })) {
      await servers.update(id, (m) => ({ ...m, ownerOpped: true }));
      return true;
    }
  } catch (e) { console.warn('[perms] 玩家进服补设服主 OP 失败', e.message); }
  return false;
}

module.exports = { detect, fromTemplate, clean, commandsFor, info, save, onReady, onPlayerJoin, isEffectiveOp, TEMPLATES };
