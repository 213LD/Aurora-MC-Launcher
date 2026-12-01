'use strict';
/**
 * 插件服（Paper、Purpur、Mohist、Arclight）装了哪些插件：读 plugins/*.jar 里的 plugin.yml / paper-plugin.yml，
 * 拿名字、版本、作者、介绍、网址和它的命令（服务端控制台下面按插件列出常用命令）。
 * 插件的百科链接：插件自己写的网址、Modrinth、Hangar、SpigotMC 上按名字找到的项目页（联网查，查不到给搜索页）、BukkitDev 搜索页。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { withZip } = require('../../engine/zip');
const { getJson } = require('../../engine/net');
const { safeJoin, writeFileSafe, fileNameOnly } = require('../../engine/fileops');
const { downloadFile } = require('../../engine/downloader');
const { hashFile, pool, safeTrash, inUse, inUseError, capMap } = require('../../engine/util');
const modrinth = require('../modrinth');
const servers = require('./servers');
const run = require('./run');
const { PLUGINS, CONFLICT_GROUPS, KNOWN_PROVIDES } = require('./plugincatalog');

const PLUGIN_TYPES = Object.keys(servers.TYPES).filter((k) => servers.TYPES[k].plugins);
const isPluginServer = (meta) => !!(meta && servers.TYPES[meta.type] && servers.TYPES[meta.type].plugins);
const isSpongeServer = (meta) => !!(meta && servers.TYPES[meta.type] && servers.TYPES[meta.type].sponge);
const pluginDirRelOf = (meta) => servers.pluginDirRel(meta && meta.mc, meta && meta.type);
const configRootDir = (id, meta) => path.join(servers.dirOf(id), isSpongeServer(meta) ? 'config' : pluginDirRelOf(meta));
const BUILTIN_PLUGINS = new Set(['bukkit', 'spigot', 'paper', 'purpur', 'minecraft', 'craftbukkit', 'bungeecord', 'waterfall', 'velocity', 'sponge', 'spongeapi']);
const CONFIG_EXT_RE = /\.(yml|yaml|conf|toml|properties|json|cfg|txt|hocon|ini)$/i;
const MAX_CONFIG_BYTES = 512 * 1024;
const SKIP_CFG_DIRS = new Set(['logs', 'cache', 'caches', 'backups', 'backup', 'storage', 'web', 'userdata', 'playerdata', 'data', 'lang', 'locales', 'libs', 'libraries']);

const CONFIG_PROFILES = [
  {
    names: ['bluemap'],
    dirs: ['bluemap', 'BlueMap'],
    priority: ['core.conf', 'webserver.conf', 'webapp.conf', 'plugin.conf', 'maps/world.conf'],
    hint: '首次使用需在 core.conf 将 accept-download 设为 true 同意下载渲染资源；可在 webserver.conf 调网页端口（默认 8100）',
    reloadCmd: 'bluemap reload',
    setupBeforeJoin: true,
    inspect: async (files, dirPath) => {
      const core = files.find((f) => f.name.toLowerCase() === 'core.conf');
      if (!core) return null;
      try {
        const txt = (await fsp.readFile(path.join(dirPath, core.name), 'utf8')).slice(0, 65536);
        if (/^\s*accept-download\s*[:=]\s*false\b/m.test(txt)) {
          return {
            needsSetup: true,
            badge: '需要配置',
            notice: 'core.conf 里的 accept-download 目前为 false：改为 true（同意下载地图资源）并重载后网页地图才会生效',
          };
        }
      } catch { /* pitfall-ok：读不到配置文件就只用默认说明 */ }
      return null;
    },
  },
  {
    names: ['essentials', 'essentialsx'],
    dirs: ['Essentials', 'EssentialsX'],
    priority: ['config.yml', 'worth.yml', 'kits.yml', 'spawn.yml', 'rules.txt', 'motd.txt'],
    hint: '可在 config.yml 调整初始金币、/home 上限、传送冷却、经济格式与防刷设置',
    reloadCmd: 'essentials reload',
  },
  {
    names: ['luckperms'],
    dirs: ['LuckPerms'],
    priority: ['config.yml'],
    hint: '日常权限组可在「权限」页签直接配置；存储方式（SQLite / MySQL）等底层项在 config.yml 中修改',
    reloadCmd: 'lp sync',
  },
  {
    names: ['groupmanager'],
    dirs: ['GroupManager'],
    priority: ['config.yml', 'globalgroups.yml', 'worlds/world/groups.yml', 'worlds/world/users.yml'],
    hint: '权限组与成员可在「权限」页签配置，进阶世界继承可在 config.yml 中调整',
    reloadCmd: 'manload',
  },
  {
    names: ['permissionsex', 'pex'],
    dirs: ['PermissionsEx'],
    priority: ['config.yml', 'permissions.yml'],
    hint: '权限组与权限节点可在 config.yml / permissions.yml 中调整',
    reloadCmd: 'pex reload',
  },
  {
    names: ['griefprevention'],
    dirs: ['GriefPreventionData', 'GriefPrevention'],
    priority: ['config.yml', 'messages.yml'],
    hint: '可在 config.yml 设置金铲子圈地工具、初始领地格数、每小时增长与爆炸保护',
    reloadCmd: 'gp reload',
  },
  {
    names: ['residence'],
    dirs: ['Residence'],
    priority: ['config.yml', 'groups.yml', 'flags.yml'],
    hint: '可在 config.yml 与 groups.yml 设置领地大小上限、每格价格、默认权限标志',
    reloadCmd: 'res reload config',
  },
  {
    names: ['towny'],
    dirs: ['Towny'],
    priority: ['settings/config.yml', 'settings/townyperms.yml'],
    hint: '可在 config.yml 设置建镇费用、税收周期与领土扩展规则',
    reloadCmd: 'ta reload',
  },
  {
    names: ['lands'],
    dirs: ['Lands'],
    priority: ['config.yml'],
    hint: '可在 config.yml 调整领地税费、成员上限与战争机制',
    reloadCmd: 'lands admin reload',
  },
  {
    names: ['worldguard'],
    dirs: ['WorldGuard'],
    priority: ['config.yml', 'worlds/world/regions.yml'],
    hint: '可在 config.yml 调整全服保护策略、TNT/火蔓延限制与区域默认标志',
    reloadCmd: 'wg reload',
  },
  {
    names: ['quickshophikari', 'quickshop'],
    dirs: ['QuickShop-Hikari', 'QuickShop'],
    priority: ['config.yml'],
    hint: '可在 config.yml 调整开店手续费、税率、货币符号与商店数量上限',
    reloadCmd: 'qs reload',
  },
  {
    names: ['jobs', 'jobsreborn'],
    dirs: ['Jobs'],
    priority: ['generalConfig.yml', 'jobConfig.yml', 'restrictedBlocks.yml'],
    hint: '可在 jobConfig.yml 调整各职业挖矿/砍树/打怪的金币与经验奖励倍率',
    reloadCmd: 'jobs reload',
  },
  {
    names: ['vault', 'vaultunlocked'],
    dirs: ['VaultUnlocked', 'Vault'],
    priority: ['config.yml'],
    hint: '经济与权限接口前置；通常无需单独修改，遇到兼容问题可在此微调',
  },
  {
    names: ['cmi'],
    dirs: ['CMI'],
    priority: ['config.yml', 'Settings/Economy.yml', 'Settings/Homes.yml'],
    hint: '可在 config.yml 与 Economy.yml 中配置基础命令、经济货币与传送限制',
    reloadCmd: 'cmi reload',
  },
  {
    names: ['chestshop', 'shopkeepers', 'economyshopgui'],
    dirs: ['ChestShop', 'Shopkeepers', 'EconomyShopGUI'],
    priority: ['config.yml', 'shops.yml'],
    hint: '可在 config.yml 调整商店货币、价格限制与交易规则',
  },
  {
    names: ['geyser', 'geyserspigot'],
    dirs: ['Geyser-Spigot', 'Geyser'],
    priority: ['config.yml'],
    hint: '可在 config.yml 设置基岩版端口（默认 19132 UDP）、验证模式（auth-type）与欢迎信息',
    reloadCmd: 'geyser reload',
  },
  {
    names: ['floodgate'],
    dirs: ['floodgate', 'Floodgate'],
    priority: ['config.yml'],
    hint: '可在 config.yml 设置基岩版玩家名前缀（默认 .）与皮肤同步选项',
  },
  {
    names: ['coreprotect'],
    dirs: ['CoreProtect'],
    priority: ['config.yml'],
    hint: '可在 config.yml 设置记录保留内容、MySQL 数据库连接与默认回档参数',
    reloadCmd: 'co reload',
  },
  {
    names: ['authme', 'authmereloaded'],
    dirs: ['AuthMe'],
    priority: ['config.yml', 'messages_en.yml'],
    hint: '可在 config.yml 调整密码最小长度、会话保留时间、同 IP 注册上限',
    reloadCmd: 'authme reload',
  },
  {
    names: ['skinsrestorer'],
    dirs: ['SkinsRestorer'],
    priority: ['config.yml'],
    hint: '可在 config.yml 设置默认皮肤与更换冷却时间',
    reloadCmd: 'sr reload',
  },
  {
    names: ['voicechat', 'simplevoicechat'],
    dirs: ['voicechat'],
    priority: ['voicechat-server.properties'],
    hint: '可在 voicechat-server.properties 调整语音通信的 UDP 端口（默认 24454）与听力距离',
  },
  {
    names: ['tab'],
    dirs: ['TAB'],
    priority: ['config.yml', 'groups.yml', 'animations.yml'],
    hint: '可在 config.yml 与 groups.yml 自定义 Tab 列表头尾文字、前缀和计分板',
    reloadCmd: 'tab reload',
  },
  {
    names: ['dynmap', 'squaremap', 'pl3xmap'],
    dirs: ['dynmap', 'squaremap', 'Pl3xMap'],
    priority: ['configuration.txt', 'config.yml'],
    hint: '可在配置里设置网页地图端口、渲染清晰度与刷新间隔',
  },
  {
    names: ['multiversecore'],
    dirs: ['Multiverse-Core'],
    priority: ['config.yml', 'worlds.yml'],
    hint: '可在 config.yml 与 worlds.yml 调整各世界的生成模式、怪物开关与出生点设置',
    reloadCmd: 'mv reload',
  },
];

/**
 * 很小的 YAML 读法，只管 plugin.yml 里会出现的：缩进的键值、嵌套、[a, b] 和「- 项」列表、引号、| 和 > 多行文字、# 注释。
 * 读不懂的行跳过（插件信息是别人写的，不能因为一行写法怪就整个读不出来）
 */
function yamlLite(text) {
  const lines = String(text).replace(/\r/g, '').split('\n');
  const root = {};
  const stack = [{ indent: -1, obj: root }];
  const scalar = (v) => {
    const s = v.trim();
    if (!s) return '';
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1).replace(/''/g, "'").replace(/\\"/g, '"');
    if (s.startsWith('[') && s.endsWith(']')) return s.slice(1, -1).split(',').map((x) => scalar(x)).filter((x) => x !== '');
    return s.replace(/\s+#.*$/, '');
  };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim() || /^\s*#/.test(raw)) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    // 「- 项」可以和上面的键一样缩进（aliases:↵- a），所以先找最近的列表再退栈
    if (line.startsWith('- ')) {
      for (let k = stack.length - 1; k > 0; k--) {
        const e = stack[k];
        if (Array.isArray(e.obj) && e.indent <= indent) { stack.length = k + 1; e.obj.push(scalar(line.slice(2))); break; }
        if (e.indent < indent) break;
      }
      continue;
    }
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    const top = stack[stack.length - 1];
    const m = /^("[^"]*"|'[^']*'|[^:#]+?):(\s+(.*)|\s*)$/.exec(line);
    if (!m || Array.isArray(top.obj)) continue;
    const key = scalar(m[1]);
    const rest = (m[3] || '').trim();
    if (rest === '|' || rest === '>' || rest === '|-' || rest === '>-') {
      const buf = [];
      let j = i + 1;
      for (; j < lines.length; j++) { const l = lines[j]; if (l.trim() && l.length - l.trimStart().length <= indent) break; buf.push(l.trim()); }
      top.obj[key] = rest.startsWith('|') ? buf.join('\n').trim() : buf.join(' ').trim();
      i = j - 1;
      continue;
    }
    if (rest) { top.obj[key] = scalar(rest); continue; }
    // 下一行更深：是嵌套的表或列表
    const next = lines.slice(i + 1).find((l) => l.trim() && !/^\s*#/.test(l));
    const child = next && next.trim().startsWith('- ') ? [] : {};
    top.obj[key] = child;
    stack.push({ indent, obj: child });
  }
  return root;
}

const str = (v) => (Array.isArray(v) ? v.join(', ') : v == null ? '' : String(v));
const asList = (v) => (Array.isArray(v) ? v.map((x) => String(x || '').trim()).filter(Boolean)
  : typeof v === 'string' && v.trim() ? [v.trim()] : []);
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function parsePaperDeps(y) {
  const depend = [];
  const softdepend = [];
  const srv = y && y.dependencies && typeof y.dependencies === 'object' && !Array.isArray(y.dependencies) ? y.dependencies.server : null;
  if (!srv || typeof srv !== 'object' || Array.isArray(srv)) return { depend, softdepend };
  for (const [name, cfg] of Object.entries(srv)) {
    const req = cfg && typeof cfg === 'object' && !Array.isArray(cfg) && cfg.required != null
      ? String(cfg.required).toLowerCase() !== 'false'
      : true;
    if (req) depend.push(name);
    else softdepend.push(name);
  }
  return { depend, softdepend };
}

/** 比较 MC / 插件 api-version，比如 1.21.4 > 1.21.1、26.1 > 1.21.11、b1.7.3 < 1.8 */
function cmpMcVer(a, b) {
  const toParts = (v) => {
    const s = String(v || '').trim().toLowerCase();
    const m = /^(b)?(\d+)\.(\d+)(?:\.(\d+))?/.exec(s);
    if (!m) return null;
    return [m[1] ? 0 : 1, Number(m[2]), Number(m[3]), Number(m[4] || 0)];
  };
  const pa = toParts(a);
  const pb = toParts(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 4; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/** 一个插件 jar 的信息；Sponge 读 META-INF/sponge_plugins.json 或 mcmod.info，其余读 plugin.yml / paper-plugin.yml */
async function readPlugin(file, { sponge = false, modsFolder = false, strictSponge = false } = {}) {
  try {
    return await withZip(file, async (z) => {
      const spongeEntry = z.getEntry('META-INF/sponge_plugins.json');
      if (spongeEntry) {
        const j = JSON.parse((await z.read(spongeEntry)).toString('utf8'));
        const arr = Array.isArray(j && j.plugins) ? j.plugins : [];
        const p0 = arr[0];
        if (p0 && (p0.name || p0.id)) {
          const contribs = Array.isArray(p0.contributors) ? p0.contributors.map((c) => c && c.name).filter(Boolean) : [];
          const linksObj = p0.links || {};
          const home = str(linksObj.homepage || linksObj.source);
          const deps = Array.isArray(p0.dependencies)
            ? p0.dependencies.filter((d) => d && !d.optional && d.id && !/^(spongeapi|sponge|minecraft)$/i.test(String(d.id))).map((d) => String(d.id))
            : [];
          return {
            name: String(p0.name || p0.id).slice(0, 80),
            version: str(p0.version).slice(0, 40),
            description: str(p0.description).slice(0, 2000),
            authors: contribs.join(', ').slice(0, 200),
            website: /^https?:\/\//i.test(home) ? home.slice(0, 300) : '',
            commands: [],
            depend: deps.slice(0, 40),
            sponge: true,
          };
        }
      }

      const bukkitEntry = z.getEntry('plugin.yml');
      const paperEntry = z.getEntry('paper-plugin.yml');
      const entry = bukkitEntry || paperEntry;
      if (!entry) {
        if (sponge && modsFolder && (z.getEntry('META-INF/mods.toml') || z.getEntry('META-INF/neoforge.mods.toml'))) {
          return { skipMod: true };
        }
        const mcmod = z.getEntry('mcmod.info');
        if (sponge && mcmod) {
          const raw = JSON.parse((await z.read(mcmod)).toString('utf8'));
          const p0 = Array.isArray(raw) ? raw[0] : (raw && Array.isArray(raw.modList) ? raw.modList[0] : raw);
          if (p0 && (p0.name || p0.modid)) {
            const reqs = [...asList(p0.requiredMods), ...asList(p0.dependencies)];
            if (strictSponge && !reqs.some((x) => /spongeapi/i.test(x))) return { skipMod: true };
            const home = str(p0.url);
            return {
              name: String(p0.name || p0.modid).slice(0, 80),
              version: str(p0.version).slice(0, 40),
              description: str(p0.description).slice(0, 2000),
              authors: asList(p0.authorList || p0.authors).join(', ').slice(0, 200),
              website: /^https?:\/\//i.test(home) ? home.slice(0, 300) : '',
              commands: [],
              depend: reqs.filter((x) => !/^(forge|fml|mcp|minecraft|spongeapi)$/i.test(x)).slice(0, 40),
              sponge: true,
            };
          }
        }
        return null;
      }

      const y = yamlLite((await z.read(entry)).toString('utf8'));
      if (!y.name) return null;
      const commands = [];
      if (y.commands && typeof y.commands === 'object' && !Array.isArray(y.commands)) {
        for (const [name, c] of Object.entries(y.commands).slice(0, 60)) {
          const o = c && typeof c === 'object' && !Array.isArray(c) ? c : {};
          commands.push({ name: String(name).slice(0, 40), description: str(o.description).slice(0, 300), usage: str(o.usage).replace(/<command>/g, name).slice(0, 200), aliases: Array.isArray(o.aliases) ? o.aliases.slice(0, 8).map(String) : o.aliases ? [String(o.aliases)] : [] });
        }
      }
      const pDeps = parsePaperDeps(y);
      const depend = [...new Set([...asList(y.depend), ...pDeps.depend])].slice(0, 40);
      const softdepend = [...new Set([...asList(y.softdepend), ...pDeps.softdepend])].slice(0, 40);
      return {
        name: String(y.name).slice(0, 80), version: str(y.version).slice(0, 40), description: str(y.description).slice(0, 2000),
        authors: [str(y.author), str(y.authors)].filter(Boolean).join(', ').slice(0, 200), website: /^https?:\/\//i.test(str(y.website)) ? str(y.website).slice(0, 300) : '',
        commands, paper: entry.name === 'paper-plugin.yml',
        paperOnly: !!paperEntry && !bukkitEntry,
        bukkitPlugin: !!sponge,
        apiVersion: str(y['api-version']).slice(0, 20),
        depend,
        softdepend,
        loadbefore: asList(y.loadbefore).slice(0, 40),
        provides: asList(y.provides).slice(0, 40),
      };
    });
  } catch { return null; } // pitfall-ok：坏的 jar、不是插件的 jar 都只是不列
}

/** 分析已启用插件的冲突、版本兼容、前置依赖与损坏情况 */
function analyzePlugins(list, meta = {}) {
  const enabled = (list || []).filter((p) => p && p.enabled !== false);
  const issues = [];
  const push = (i) => issues.push(i);
  const provided = new Set();
  const byNorm = new Map();

  for (const p of enabled) {
    if (p.unreadable) {
      push({
        severity: 'warn', type: 'plugin-corrupt',
        title: `读不出插件信息：${p.file || p.name}`,
        detail: '这个 jar 里没有 plugin.yml（或压缩包已损坏），可能不是服务端插件或下载不完整',
        files: p.path ? [p.path] : [], plugins: [p.name], fix: null,
      });
      continue;
    }
    const k = norm(p.name);
    if (!k) continue;
    if (!byNorm.has(k)) byNorm.set(k, []);
    byNorm.get(k).push(p);
    provided.add(k);
    for (const pv of p.provides || []) provided.add(norm(pv));
    for (const pv of KNOWN_PROVIDES[k] || []) provided.add(norm(pv));
  }

  for (const [, arr] of byNorm) {
    if (arr.length < 2) continue;
    const files = arr.map((x) => x.path).filter(Boolean);
    push({
      severity: 'crit', type: 'plugin-dup',
      title: `装了重复的插件：${arr[0].name}`,
      detail: `plugins 文件夹里同时有 ${arr.map((x) => x.file || x.name).join('、')}`,
      files, plugins: [arr[0].name],
      fix: files.length > 1 ? { kind: 'disable-plugin', files: files.slice(1), label: '停用多余的' } : null,
    });
  }

  for (const p of enabled) {
    if (p.unreadable) continue;
    if (p.bukkitPlugin && isSpongeServer(meta)) {
      push({
        severity: 'crit', type: 'plugin-platform',
        title: `${p.name} 是 Bukkit / Paper 插件`,
        detail: `${meta.type} 只支持 Sponge 插件，与 Bukkit / Spigot / Paper 插件不兼容，开服时大概率无法加载`,
        files: p.path ? [p.path] : [], plugins: [p.name],
        fix: p.path ? { kind: 'disable-plugin', files: [p.path] } : null,
      });
      continue;
    }
    if (p.paperOnly && meta.type && !['paper', 'purpur'].includes(meta.type)) {
      push({
        severity: 'crit', type: 'plugin-platform',
        title: `${p.name} 是 Paper 专用插件`,
        detail: `这个插件只带了 paper-plugin.yml，在 ${meta.type} 上很可能无法加载，建议换用 Bukkit / Spigot 版`,
        files: p.path ? [p.path] : [], plugins: [p.name],
        fix: p.path ? { kind: 'disable-plugin', files: [p.path] } : null,
      });
    }
    if (p.apiVersion && meta.mc && /^\d+\.\d+(?:\.\d+)?$/.test(p.apiVersion.trim()) && cmpMcVer(p.apiVersion, meta.mc) > 0) {
      push({
        severity: 'crit', type: 'plugin-mc',
        title: `${p.name} 要求更新的游戏版本（${p.apiVersion}）`,
        detail: `当前服务端是 ${meta.mc}，这个插件声明的 api-version 是 ${p.apiVersion}，开服时大概率会报错或被跳过加载`,
        files: p.path ? [p.path] : [], plugins: [p.name],
        fix: p.path ? { kind: 'disable-plugin', files: [p.path] } : null,
      });
    }
    const missing = (p.depend || []).filter((d) => {
      const dk = norm(d);
      return dk && !BUILTIN_PLUGINS.has(dk) && !provided.has(dk);
    });
    if (missing.length) {
      push({
        severity: 'crit', type: 'plugin-dep',
        title: `${p.name} 缺少前置插件：${missing.join('、')}`,
        detail: '缺少必装的依赖插件，服务端加载这个插件时会报错跳过',
        files: p.path ? [p.path] : [], plugins: [p.name],
        fix: null,
      });
    }
  }

  for (const grp of CONFLICT_GROUPS) {
    const hits = [];
    for (const n of grp.names) {
      for (const p of byNorm.get(norm(n)) || []) {
        if (!hits.includes(p)) hits.push(p);
      }
    }
    if (hits.length < 2) continue;
    const files = hits.map((x) => x.path).filter(Boolean);
    push({
      severity: grp.severity || 'warn', type: 'plugin-conflict',
      title: `插件${grp.severity === 'crit' ? '冲突' : '功能重叠'}：${hits.map((x) => x.name).join('、')}`,
      detail: grp.reason,
      files, plugins: hits.map((x) => x.name),
      fix: files.length > 1 ? { kind: 'disable-plugin', files: [files[1]], label: `停用 ${hits[1].name}` } : null,
    });
  }

  return { issues };
}

async function listConfigFiles(dirPath, rootRel) {
  const out = [];
  const walk = async (cur, relPrefix, depth) => {
    let entries = [];
    try { entries = await fsp.readdir(cur, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= 40) return;
      if (e.isSymbolicLink()) continue;
      const lower = e.name.toLowerCase();
      if (e.isDirectory()) {
        if (depth >= 2 || SKIP_CFG_DIRS.has(lower) || lower.startsWith('.')) continue;
        await walk(path.join(cur, e.name), `${relPrefix}/${e.name}`, depth + 1);
      } else if (e.isFile()) {
        if (/\.aurora\.bak$|\.bak$|\.old$|\.tmp$/i.test(e.name)) continue;
        if (!CONFIG_EXT_RE.test(e.name)) continue;
        const st = await fsp.stat(path.join(cur, e.name)).catch(() => null); // pitfall-ok：读不到单个配置属性就跳过这一项
        if (!st || !st.isFile()) continue;
        const relInside = relPrefix === rootRel ? e.name : `${relPrefix.slice(rootRel.length + 1)}/${e.name}`;
        out.push({ rel: `${rootRel}/${relInside}`, name: relInside, size: st.size });
      }
    }
  };
  await walk(dirPath, rootRel, 0);
  return out;
}

function findProfile(name, jarFile) {
  const keys = new Set([norm(name), norm(String(jarFile || '').replace(/\.jar(\.disabled)?$/i, ''))].filter(Boolean));
  return CONFIG_PROFILES.find((p) => p.names.some((n) => keys.has(norm(n)))) || null;
}

/** 扫描一个插件在 plugins/ 下对应的配置文件和常用设置提示 */
async function scanPluginConfig(pluginsDir, p) {
  const prof = findProfile(p.name, p.file);
  let dirEntries = [];
  try { dirEntries = (await fsp.readdir(pluginsDir, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.isSymbolicLink()); } catch { dirEntries = []; } // pitfall-ok：还没开过服就没有 plugins 文件夹

  const candidates = [];
  if (prof) candidates.push(...prof.dirs);
  const rawBase = String(p.name || '').trim();
  const jarBase = String(p.file || '').replace(/\.jar(\.disabled)?$/i, '').replace(/[-_ ](?:\d[\d.]*|bukkit|spigot|paper).*$/i, '').trim();
  for (const x of [rawBase, jarBase]) if (x && !candidates.includes(x)) candidates.push(x);

  let matchedDir = '';
  for (const c of candidates) {
    const exact = dirEntries.find((e) => e.name === c);
    if (exact) { matchedDir = exact.name; break; }
  }
  if (!matchedDir) {
    const candNorms = new Set(candidates.map(norm).filter(Boolean));
    const fuzzy = dirEntries.find((e) => candNorms.has(norm(e.name)));
    if (fuzzy) matchedDir = fuzzy.name;
  }

  if (!matchedDir) {
    if (!prof) return null;
    return {
      dir: prof.dirs[0], exists: false, files: [],
      hint: prof.hint, reloadCmd: prof.reloadCmd || '',
      needsSetup: !!prof.setupBeforeJoin,
      badge: prof.setupBeforeJoin ? '开服后需配置' : '',
      notice: prof.setupBeforeJoin ? '先启动一次服务端生成配置文件，再在 core.conf 将 accept-download 改为 true' : '',
    };
  }

  const dirPath = path.join(pluginsDir, matchedDir);
  const files = await listConfigFiles(dirPath, matchedDir);
  const prio = (prof && prof.priority) || ['config.yml', 'config.yaml', 'core.conf', 'settings.yml', 'config.toml', 'config.json'];
  const score = (name) => {
    const idx = prio.findIndex((x) => x.toLowerCase() === name.toLowerCase());
    if (idx >= 0) return idx;
    if (/^(config|core|settings)\./i.test(name)) return 50;
    return name.includes('/') ? 200 : 100;
  };
  files.sort((a, b) => (score(a.name) - score(b.name)) || a.name.localeCompare(b.name));

  let inspectRes = null;
  if (prof && prof.inspect && files.length) {
    inspectRes = await prof.inspect(files, dirPath).catch(() => null); // pitfall-ok：额外状态检查失败不影响列配置文件
  }
  return {
    dir: matchedDir, exists: true, files: files.slice(0, 30),
    hint: (prof && prof.hint) || (files.length ? '可直接编辑配置文件或用系统默认编辑器打开' : ''),
    reloadCmd: (prof && prof.reloadCmd) || '',
    needsSetup: !!(inspectRes && inspectRes.needsSetup),
    badge: (inspectRes && inspectRes.badge) || '',
    notice: (inspectRes && inspectRes.notice) || '',
  };
}

/** 从 plugins/ 起逐级确认没有符号链接，防止目录联接逃出 plugins/ */
async function assertNoSymlink(pluginsRoot, fullPath) {
  const rootSt = await fsp.lstat(pluginsRoot);
  if (!rootSt.isDirectory() || rootSt.isSymbolicLink()) throw new Error('插件目录不可访问');
  const rel = path.relative(pluginsRoot, fullPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('配置文件路径不安全');
  let cur = pluginsRoot;
  for (const seg of rel.split(path.sep)) {
    cur = path.join(cur, seg);
    const st = await fsp.lstat(cur);
    if (st.isSymbolicLink()) throw new Error('不支持访问符号链接指向的插件配置');
  }
}

async function resolveConfigFile(id, relPath) {
  if (typeof id !== 'string' || !id.trim()) throw new Error('服务端参数不对');
  if (typeof relPath !== 'string' || !relPath.trim()) throw new Error('配置文件路径不对');
  const meta = await servers.get(id);
  if (!isPluginServer(meta)) throw new Error('这种服务端不支持插件配置');
  const pluginsRoot = configRootDir(id, meta);
  const full = safeJoin(pluginsRoot, relPath, '插件配置文件');
  if (!CONFIG_EXT_RE.test(full) || /\.aurora\.bak$/i.test(full)) throw new Error('只支持编辑常见的文本配置文件（yml / conf / toml / properties / json）');
  await assertNoSymlink(pluginsRoot, full);
  const st = await fsp.stat(full);
  if (!st.isFile()) throw new Error('目标不是配置文件');
  return { full, pluginsRoot, st, rel: path.relative(pluginsRoot, full).split(path.sep).join('/') };
}

/** 在启动器内读取插件配置文件（最大 512 KB，UTF-8） */
async function readConfig(id, relPath) {
  const { full, st, rel } = await resolveConfigFile(id, relPath);
  if (st.size > MAX_CONFIG_BYTES) throw new Error('配置文件超过 512 KB，请用系统编辑器打开');
  const content = await fsp.readFile(full, 'utf8');
  return { rel, name: path.basename(full), size: st.size, content };
}

/** 原子保存插件配置文件（自动在同目录保留 .aurora.bak 备份） */
async function writeConfig(id, relPath, content) {
  if (typeof content !== 'string') throw new Error('配置内容必须是文字');
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > MAX_CONFIG_BYTES) throw new Error('配置内容超过 512 KB 上限');
  const { full, rel } = await resolveConfigFile(id, relPath);
  const prev = await fsp.readFile(full, 'utf8').catch(() => null); // pitfall-ok：读不出原文件说明没法生成差异备份，照常写入新内容
  if (prev != null && prev !== content) {
    await writeFileSafe(`${full}.aurora.bak`, prev, 'utf8');
  }
  await writeFileSafe(full, content, 'utf8');
  return { rel, size: bytes, backedUp: prev != null && prev !== content };
}

/** 供系统编辑器打开配置文件或配置目录：严格校验在 plugins/ 内且非可执行文件 */
async function configPath(id, relPath, kind = 'file') {
  if (typeof id !== 'string' || !id.trim()) throw new Error('服务端参数不对');
  if (typeof relPath !== 'string' || !relPath.trim()) throw new Error('路径不对');
  if (kind === 'dir') {
    const meta = await servers.get(id);
    if (!isPluginServer(meta)) throw new Error('这种服务端不支持插件配置');
    const pluginsRoot = configRootDir(id, meta);
    const full = safeJoin(pluginsRoot, relPath, '插件配置文件夹');
    await assertNoSymlink(pluginsRoot, full);
    const st = await fsp.stat(full);
    if (!st.isDirectory()) throw new Error('插件配置文件夹还不存在（开一次服后会生成）');
    return full;
  }
  const { full } = await resolveConfigFile(id, relPath);
  return full;
}

async function scanPlugins(id, meta) {
  const dirRel = pluginDirRelOf(meta);
  const dir = path.join(servers.dirOf(id), dirRel);
  const cfgRoot = configRootDir(id, meta);
  const sponge = isSpongeServer(meta);
  const modsFolder = dirRel === 'mods';
  const strictSponge = meta && (meta.type === 'spongeforge' || meta.type === 'spongeneo');
  const sources = (meta && meta.pluginSources) || {};
  let files = [];
  try { files = (await fsp.readdir(dir)).filter((f) => /\.jar(\.disabled)?$/i.test(f)); } catch { files = []; } // pitfall-ok：还没开过服就没有插件或 Mods 文件夹
  const list = [];
  for (const f of files.slice(0, 300)) {
    if (modsFolder && /^(spongeforge|spongeneo)-/i.test(f)) continue;
    const full = path.join(dir, f);
    const st = await fsp.stat(full).catch(() => null); // pitfall-ok：个别文件读不到大小不影响列表
    const info = await readPlugin(full, { sponge, modsFolder, strictSponge });
    if (info && info.skipMod) continue;
    const base = f.replace(/\.disabled$/i, '');
    const saved = sources[base] || sources[f] || null;
    const item = {
      file: f, base, size: st ? st.size : 0, path: full, enabled: !/\.disabled$/i.test(f),
      icon: (saved && saved.icon) || '',
      projectId: (saved && saved.projectId) || '',
      slug: (saved && saved.slug) || '',
      source: (saved && saved.source) || '',
      ...(info || { name: f.replace(/\.jar(\.disabled)?$/i, ''), version: '', description: '', authors: '', website: '', commands: [], unreadable: true }),
    };
    item.config = await scanPluginConfig(cfgRoot, item);
    list.push(item);
  }
  list.sort((a, b) => a.name.localeCompare(b.name));
  const { issues } = analyzePlugins(list, meta);
  return { dir, list, issues };
}

/** 按文件 SHA-1 从 Modrinth 补全缺失的插件图标与项目出处 */
async function enrichIcons(id) {
  const meta = await servers.get(id);
  if (!isPluginServer(meta)) return { updated: 0 };
  const { list } = await scanPlugins(id, meta);
  const need = list.filter((p) => !p.icon && p.path);
  if (!need.length) return { updated: 0 };
  await pool(need, 6, async (p) => { p.sha1 = await hashFile(p.path, 'sha1').catch(() => ''); }); // pitfall-ok：单个读不到哈希跳过
  const hashes = need.map((p) => p.sha1).filter(Boolean);
  if (!hashes.length) return { updated: 0 };
  const ident = await modrinth.identify(hashes).catch(() => ({})); // pitfall-ok：离线或接口波动时不阻塞插件列表展示
  const pids = [...new Set(Object.values(ident).map((v) => v && v.projectId).filter(Boolean))];
  if (!pids.length) return { updated: 0 };
  const projs = await modrinth.projects(pids).catch(() => []); // pitfall-ok：批量拉取图标元数据失败时保留默认占位图标
  const byId = new Map(projs.map((p) => [p.id, p]));
  const patch = {};
  let updated = 0;
  for (const p of need) {
    const v = p.sha1 && ident[p.sha1];
    const mp = v && byId.get(v.projectId);
    if (!mp || !mp.icon) continue;
    patch[p.base] = {
      ...((meta.pluginSources && meta.pluginSources[p.base]) || {}),
      source: 'modrinth',
      projectId: mp.id,
      slug: mp.slug,
      icon: mp.icon,
      version: v.number || p.version || '',
    };
    updated++;
  }
  if (updated) {
    await servers.update(id, (m) => ({ ...m, pluginSources: { ...(m.pluginSources || {}), ...patch } })).catch(() => {}); // pitfall-ok：写图标缓存失败不影响列表显示
  }
  return { updated };
}

async function checkInstalled(id, overrideMeta = null) {
  const meta = { ...(await servers.get(id)), ...(overrideMeta || {}) };
  if (!isPluginServer(meta)) return { supported: false, count: 0, plugins: [], issues: [] };
  const { list, issues } = await scanPlugins(id, meta);
  return { supported: true, count: list.filter((p) => p.enabled).length, plugins: list, issues };
}

/** 这个服务端装的插件：[{ file, enabled, name, version, description, authors, website, commands }] */
async function list(id) {
  const meta = await servers.get(id);
  if (!isPluginServer(meta)) return { supported: false, plugins: [], issues: [] };
  const { list: raw, issues } = await scanPlugins(id, meta);
  const plugins = raw.map(({ path: _p, ...rest }) => rest);
  return { supported: true, plugins, issues };
}

const linkCache = new Map();

/** 按插件名在 Modrinth、Hangar、SpigotMC 上找项目页（名字对得上才算）；找不到的给搜索页 */
async function links(name) {
  const key = norm(name);
  if (!key) return [];
  if (linkCache.has(key)) return linkCache.get(key);
  const q = encodeURIComponent(name);
  const out = [];
  const tryOne = async (label, fn, fallback) => {
    try { const url = await fn(); out.push({ label, url: url || fallback, exact: !!url }); } catch { out.push({ label, url: fallback, exact: false }); } // pitfall-ok：查不到就给搜索页
  };
  await Promise.all([
    tryOne('Modrinth', async () => {
      const r = await getJson([`https://api.modrinth.com/v2/search?query=${q}&facets=${encodeURIComponent('[["project_type:plugin"]]')}&limit=5`], { timeout: 10000 });
      const hit = (r.hits || []).find((h) => norm(h.title) === key || norm(h.slug) === key);
      return hit ? `https://modrinth.com/plugin/${hit.slug}` : '';
    }, `https://modrinth.com/plugins?q=${q}`),
    tryOne('Hangar', async () => {
      const r = await getJson([`https://hangar.papermc.io/api/v1/projects?q=${q}&limit=5`], { timeout: 10000 });
      const hit = (r.result || []).find((p) => norm(p.name) === key);
      return hit && hit.namespace ? `https://hangar.papermc.io/${hit.namespace.owner}/${hit.namespace.slug}` : '';
    }, `https://hangar.papermc.io/?query=${q}`),
    tryOne('SpigotMC', async () => {
      const r = await getJson([`https://api.spiget.org/v2/search/resources/${q}?field=name&size=5`], { timeout: 10000 });
      const hit = (Array.isArray(r) ? r : []).find((p) => norm(p.name).startsWith(key));
      return hit ? `https://www.spigotmc.org/resources/${hit.id}/` : '';
    }, `https://www.spigotmc.org/search/?q=${q}&t=resource_update`),
  ]);
  out.push({ label: 'BukkitDev', url: `https://dev.bukkit.org/search?search=${q}`, exact: false });
  const order = ['Modrinth', 'Hangar', 'SpigotMC', 'BukkitDev'];
  out.sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label));
  linkCache.set(key, out);
  return out;
}

const CATALOG_ALIASES = {
  essentials: 'essentialsx',
  essentialsspawn: 'essentialsx-spawn',
  authme: 'authmereloaded',
  geyserspigot: 'geyser',
  voicechat: 'simple-voice-chat',
  fawe: 'fastasyncworldedit',
  quickshop: 'quickshop-hikari',
  jobs: 'jobs-reborn',
};
const catalogById = new Map(PLUGINS.map((p) => [p.id, p]));
const catalogByNorm = new Map(PLUGINS.map((p) => [norm(p.name), p]));
// 仅按服务端缓存最近一次查到的受信任更新来源（应用更新时不相信界面传来的下载地址）
const updateCache = new Map();

function parsePluginVer(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const m = /^v?(?:[a-z][a-z0-9_-]*[-_\s])?(\d+(?:\.\d+)+)(.*)$/i.exec(s);
  if (!m) return null;
  const nums = m[1].split('.').map((n) => Number(n));
  const tail = m[2].trim();
  const pre = /(?:^|[-_.+])(alpha|beta|rc|dev|snapshot|pre)/i.test(tail);
  const tailNums = [...tail.matchAll(/\d+/g)].map((x) => Number(x[0]));
  return { nums, pre, tailNums };
}

/** 保守比较插件版本号：只认清楚更大的版本，看不懂时不误报 */
function isNewerVersion(curRaw, latRaw) {
  const a = parsePluginVer(curRaw);
  const b = parsePluginVer(latRaw);
  if (!a || !b) return false;
  const len = Math.max(a.nums.length, b.nums.length);
  for (let i = 0; i < len; i++) {
    const av = a.nums[i] || 0;
    const bv = b.nums[i] || 0;
    if (bv !== av) return bv > av;
  }
  if (a.pre !== b.pre) return a.pre && !b.pre;
  if (a.pre && b.pre && a.tailNums.length && b.tailNums.length && a.tailNums.length === b.tailNums.length) {
    for (let i = 0; i < a.tailNums.length; i++) {
      if (b.tailNums[i] !== a.tailNums[i]) return b.tailNums[i] > a.tailNums[i];
    }
  }
  return false;
}

function matchCatalogPlugin(p, pluginSources) {
  const saved = pluginSources && (pluginSources[p.base] || pluginSources[p.file]);
  if (saved && saved.catalogId && catalogById.has(saved.catalogId)) {
    return { cat: catalogById.get(saved.catalogId), saved };
  }
  if (saved && saved.source && saved.key) return { cat: null, saved };
  const k = norm(p.name);
  const cat = catalogByNorm.get(k) || (CATALOG_ALIASES[k] ? catalogById.get(CATALOG_ALIASES[k]) : null) || null;
  return { cat, saved: saved || null };
}

/** 校验要删除/替换的插件文件确实位于该服务端的 plugins 目录内，且不是符号链接 */
async function resolvePluginFile(id, fileName) {
  if (typeof id !== 'string' || !id.trim()) throw new Error('服务端参数不对');
  if (typeof fileName !== 'string' || !fileName.trim() || /[\\/]/.test(fileName)) throw new Error('插件文件名不对');
  const meta = await servers.get(id);
  if (!isPluginServer(meta)) throw new Error('这种服务端不支持管理插件');
  const dir = path.join(servers.dirOf(id), pluginDirRelOf(meta));
  const full = safeJoin(dir, fileName, '插件文件');
  if (path.dirname(full) !== path.resolve(dir) || !/\.jar(\.disabled)?$/i.test(full)) {
    throw new Error('只能操作 .jar 插件文件');
  }
  await assertNoSymlink(dir, full);
  const st = await fsp.stat(full);
  if (!st.isFile()) throw new Error('插件文件不存在');
  const file = path.basename(full);
  return { meta, dir, full, file, base: file.replace(/\.disabled$/i, ''), enabled: !/\.disabled$/i.test(file) };
}

/** 仅在关服时删除插件文件（默认进回收站；保留 plugins/ 下的配置文件夹） */
async function removePlugin(id, fileName, { permanent = false, deps = {} } = {}) {
  if (run.isRunning(id)) throw new Error('服务端还开着：先停服再删除插件');
  const { meta, full, file, base } = await resolvePluginFile(id, fileName);
  const trash = deps.safeTrash || safeTrash;
  if (permanent) {
    if (await inUse(full)) throw inUseError(full);
    await fsp.rm(full, { force: true });
  } else {
    await trash(full);
  }
  if (meta.pluginSources && (meta.pluginSources[base] || meta.pluginSources[file])) {
    await servers.update(id, (m) => {
      const next = { ...(m.pluginSources || {}) };
      delete next[base];
      delete next[file];
      return { ...m, pluginSources: next };
    }).catch(() => {}); // pitfall-ok：清理来源记录失败不影响插件删除结果
  }
  const cached = updateCache.get(id);
  if (cached && cached.items) cached.items.delete(file);
  return { removed: file, permanent: !!permanent };
}

/** 检查已安装插件更新：先按 Modrinth 文件哈希批量识别，再用已记录来源或内置资料库补充比对 */
async function checkUpdates(id, { deps = {} } = {}) {
  const meta = await servers.get(id);
  if (!isPluginServer(meta)) throw new Error('这种服务端不支持管理插件');
  const hub = deps.pluginhub || require('./pluginhub');
  const mr = deps.modrinth || modrinth;
  const { list } = await scanPlugins(id, meta);
  if (!list.length) {
    updateCache.delete(id);
    return { updates: [], checked: 0, skipped: 0 };
  }
  await pool(list, 6, async (p) => { p.sha1 = await hashFile(p.path, 'sha1'); });

  const loaders = (hub.LOADERS && hub.LOADERS[meta.type]) || ['paper', 'spigot', 'bukkit'];
  const hashes = list.map((p) => p.sha1).filter(Boolean);
  const errors = [];
  let current = {};
  let latest = {};
  if (hashes.length) {
    try {
      [current, latest] = await Promise.all([
        mr.identify(hashes),
        mr.updates(hashes, loaders, meta.mc),
      ]);
    } catch (e) { errors.push(e.message); }
  }

  const matchedFiles = new Set();
  const candidates = new Map();
  let checked = 0;

  for (const p of list) {
    const c = current[p.sha1];
    if (!c) continue;
    matchedFiles.add(p.file);
    checked++;
    const l = latest[p.sha1];
    if (!l || l.id === c.id) continue;
    if (new Date(l.published) <= new Date(c.published)) continue;
    const f = (l.files || []).find((x) => x.primary) || (l.files || [])[0];
    if (!f || !f.url) continue;
    candidates.set(p.file, {
      file: p.file,
      base: p.base,
      name: p.name,
      current: p.version || c.number || '',
      latest: l.number || '',
      source: 'modrinth',
      newFile: fileNameOnly(f.filename, p.base),
      url: f.url,
      sha1: f.sha1,
      size: f.size,
      projectId: l.projectId,
      catalogId: (meta.pluginSources && meta.pluginSources[p.base] && meta.pluginSources[p.base].catalogId) || undefined,
      key: (meta.pluginSources && meta.pluginSources[p.base] && meta.pluginSources[p.base].key) || undefined,
      page: c.projectId ? `https://modrinth.com/project/${c.projectId}` : '',
      manual: false,
    });
  }

  const rest = list.filter((p) => !matchedFiles.has(p.file));
  const sources = meta.pluginSources || {};
  await pool(rest, 4, async (p) => {
    const { cat, saved } = matchCatalogPlugin(p, sources);
    if (!cat && !(saved && saved.source && saved.key)) return;
    try {
      const r = cat
        ? await hub.resolveOne({ ...cat }, meta.mc, meta.type)
        : saved.source === 'modrinth'
          ? await hub.fromModrinth(saved.key, meta.mc, meta.type)
          : saved.source === 'hangar'
            ? await hub.fromHangar(saved.key, meta.mc)
            : await hub.fromSpigot(saved.key, meta.mc);
      if (!r || r.error) { if (r && r.error) errors.push(r.error); return; }
      checked++;
      if (r.sha1 && p.sha1 && r.sha1 === p.sha1) return;
      if (!r.version || !isNewerVersion(p.version, r.version)) return;
      if (r.manual) {
        candidates.set(p.file, {
          file: p.file, base: p.base, name: p.name, current: p.version, latest: r.version,
          source: r.source, manual: true, page: r.page || '',
        });
        return;
      }
      if (!r.url) return;
      candidates.set(p.file, {
        file: p.file,
        base: p.base,
        name: p.name,
        current: p.version,
        latest: r.version,
        source: r.source,
        newFile: fileNameOnly(r.file, p.base).replace(/\.jar$/i, '') + '.jar',
        url: r.url,
        sha1: r.sha1,
        sha256: r.sha256,
        size: r.size,
        projectId: r.projectId,
        catalogId: cat ? cat.id : (saved && saved.catalogId),
        key: saved && saved.key,
        page: r.page || '',
        manual: false,
      });
    } catch (e) { errors.push(e.message); }
  });

  if (checked === 0 && errors.length) {
    throw new Error(`检查插件更新失败：${errors[0]}`);
  }
  updateCache.set(id, { at: Date.now(), items: candidates });
  capMap(updateCache, 50);
  const updates = [...candidates.values()].map(({ url: _u, sha1: _s1, sha256: _s2, size: _sz, ...pub }) => pub);
  return { updates, checked, skipped: Math.max(0, list.length - checked) };
}

/** 关服状态下应用插件更新：按服务端缓存的受信任来源下载并替换，保留启用/停用状态 */
async function applyUpdates(id, files, task, { deps = {} } = {}) {
  if (run.isRunning(id)) throw new Error('服务端还开着：先停服再更新插件');
  const req = Array.isArray(files) ? [...new Set(files.filter((x) => typeof x === 'string' && x))].slice(0, 80) : [];
  if (!req.length) throw new Error('没有要更新的插件');
  const cached = updateCache.get(id);
  if (!cached || !cached.items) throw new Error('请先点击「检查更新」获取最新插件信息');

  const dl = deps.downloadFile || downloadFile;
  const trash = deps.safeTrash || safeTrash;
  const updated = [];
  const nextSources = {};
  const removedOldKeys = [];

  let i = 0;
  for (const fileName of req) {
    const entry = cached.items.get(fileName);
    if (!entry) throw new Error(`「${fileName}」没有待更新记录，请先重新检查更新`);
    if (entry.manual || !entry.url) throw new Error(`「${entry.name}」需要在网站手动下载新版本`);
    const cur = await resolvePluginFile(id, fileName);
    if (await inUse(cur.full)) throw inUseError(cur.full);

    const newBase = fileNameOnly(entry.newFile, cur.base).replace(/\.jar$/i, '') + '.jar';
    const destName = cur.enabled ? newBase : `${newBase}.disabled`;
    const dest = safeJoin(cur.dir, destName, '插件文件');
    if (path.dirname(dest) !== path.resolve(cur.dir)) throw new Error('插件目标路径不安全');

    i++;
    if (task) task.update({ detail: `更新插件 ${i}/${req.length}：${entry.name}`, progress: (i - 1) / req.length });
    await dl({ urls: [entry.url], path: dest, sha1: entry.sha1, sha256: entry.sha256, size: entry.size }, { task, label: `更新插件 ${entry.name}` });

    if (path.resolve(dest) !== path.resolve(cur.full)) {
      await trash(cur.full).catch(() => fsp.rm(cur.full, { force: true })); // pitfall-ok：旧版 jar 已被新文件替代，回收站不可用时直接删除
      removedOldKeys.push(cur.base);
      removedOldKeys.push(cur.file);
    }
    nextSources[newBase] = {
      source: entry.source,
      ...(entry.catalogId ? { catalogId: entry.catalogId } : entry.key ? { key: entry.key } : {}),
      ...(entry.projectId ? { projectId: entry.projectId } : {}),
      version: entry.latest || '',
      updatedAt: Date.now(),
    };
    cached.items.delete(fileName);
    updated.push({ oldFile: cur.file, file: destName, name: entry.name, version: entry.latest });
  }

  await servers.update(id, (m) => {
    const next = { ...(m.pluginSources || {}) };
    for (const k of removedOldKeys) delete next[k];
    Object.assign(next, nextSources);
    return { ...m, pluginSources: next };
  }).catch(() => {}); // pitfall-ok：来源记录更新失败不影响已下载好的插件

  const checked = await checkInstalled(id).catch(() => ({ issues: [] })); // pitfall-ok：兼容复核失败不影响更新结果
  return { updated, issues: checked.issues || [] };
}

module.exports = {
  list, links, yamlLite, readPlugin, analyzePlugins, checkInstalled, isPluginServer, cmpMcVer,
  readConfig, writeConfig, configPath, scanPluginConfig, removePlugin, checkUpdates, applyUpdates, enrichIcons, isNewerVersion,
  PLUGIN_TYPES, CONFIG_PROFILES,
};
