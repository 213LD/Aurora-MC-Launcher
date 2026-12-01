'use strict';
/**
 * 每种服务端能选哪些游戏版本（新建服务端「从零开始」的下拉框用）：问各家的接口，只留正式版，按新到旧排。
 * 拿不到时返回 error，界面退回手动填版本。结果在内存里缓存 30 分钟。
 */
const { getJson } = require('../../engine/net');
const mirrors = require('../../engine/mirrors');
const versions = require('../versions');
const loaders = require('../loaders');

const TTL = 30 * 60 * 1000;
const cache = new Map();

const spongeVersions = async (artifact) => {
  const r = await getJson([`https://dl-api.spongepowered.org/v2/groups/org.spongepowered/artifacts/${artifact}`], { timeout: 15000 });
  return (r && r.tags && r.tags.minecraft) || [];
};

const FETCH = {
  // 原版：1.2.5 起才有官方服务端
  vanilla: async () => null,
  paper: async () => {
    const j = await getJson(['https://fill.papermc.io/v3/projects/paper'], { timeout: 15000 });
    const v = j && j.versions;
    return Array.isArray(v) ? v : Object.values(v || {}).flat();
  },
  purpur: async () => ((await getJson(['https://api.purpurmc.org/v2/purpur'], { timeout: 15000 })) || {}).versions || [],
  fabric: async () => ((await getJson(['https://meta.fabricmc.net/v2/versions/game'], { timeout: 15000 })) || []).filter((x) => x.stable).map((x) => x.version),
  quilt: async () => ((await getJson(['https://meta.quiltmc.org/v3/versions/game'], { timeout: 15000 })) || []).filter((x) => x.stable).map((x) => x.version),
  forge: async () => {
    let keys = [];
    try { keys = Object.keys((await getJson('https://files.minecraftforge.net/net/minecraftforge/forge/maven-metadata.json', { timeout: 15000 })) || {}); } catch (e) {
      keys = (await getJson(`${mirrors.BMCL}/forge/minecraft`, { timeout: 15000 })) || [];
    }
    return keys;
  },
  neoforge: async () => {
    const r = await getJson('https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge', { timeout: 15000 });
    return ['1.20.1', ...new Set((r.versions || []).map((v) => loaders.neoMcVersion(v)))];
  },
  // Mohist 的版本列表里有还没有构建的（1.21.1 列着，下载接口 404）：一个个看有没有构建
  mohist: async () => {
    const names = ((await getJson(['https://api.mohistmc.com/project/mohist/versions'], { timeout: 15000 })) || []).map((x) => x.name);
    const ok = await Promise.all(names.map((n) => getJson([`https://api.mohistmc.com/project/mohist/${encodeURIComponent(n)}/builds`], { timeout: 15000, retries: 1 }).then((b) => Array.isArray(b) && b.length > 0).catch(() => true))); // pitfall-ok：查不到当有，下载时再说清楚
    return names.filter((n, i) => ok[i]);
  },
  // 怀旧和更多的（legacy.js）：只有固定的几个版本；水桶服看 BuildTools 能编哪些（1.8 起）
  spigot: async () => require('./legacy').buildToolsVersions(),
  craftbukkit: async () => require('./legacy').buildToolsVersions(),
  arclight: async () => {
    const rel = await getJson(['https://api.github.com/repos/IzzelAliz/Arclight/releases?per_page=60'], { timeout: 20000 });
    const out = new Set();
    for (const r of rel || []) for (const a of r.assets || []) { const m = /^arclight-(?:forge|neoforge|fabric)-(\d+\.\d+(?:\.\d+)?)-/.exec(a.name); if (m) out.add(m[1]); }
    return [...out];
  },
  spongevanilla: () => spongeVersions('spongevanilla'),
  spongeforge: () => spongeVersions('spongeforge'),
  spongeneo: () => spongeVersions('spongeneo'),
};

// 1.6.1 起是带 install_profile.json 的安装包（1.5.2 及更早只有旧压缩包）
const MIN = { vanilla: '1.2.5', forge: '1.6.1' };

const FIXED = { poseidon: ['b1.7.3'], crucible: ['1.7.10'], thermos: ['1.7.10'], catserver: ['1.18.2', '1.16.5', '1.12.2'] };

/** 返回 { versions: [...], error } */
async function supported(type) {
  if (FIXED[type]) return { versions: FIXED[type], error: '' };
  // 自己给的 jar：什么版本都行（版本号只用来挑 Java、起名字）
  if (type === 'custom') { try { return { versions: (await versions.getManifest()).versions.filter((v) => /release|old_beta|old_alpha/.test(v.type)).map((v) => v.id), error: '' }; } catch (e) { return { versions: [], error: e.message }; } }
  if (!FETCH[type]) return { versions: [], error: '不认识的服务端类型' };
  const hit = cache.get(type);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  let releases;
  try { releases = (await versions.getManifest()).versions.filter((v) => v.type === 'release').map((v) => v.id); } catch (e) { return { versions: [], error: `游戏版本列表没拿到：${e.message}` }; }
  let value;
  try {
    const got = await FETCH[type]();
    const set = got ? new Set(got.map(String)) : null;
    const min = MIN[type] ? releases.indexOf(MIN[type]) : -1;
    const list = releases.filter((id, i) => (!set || set.has(id)) && (min < 0 || i <= min));
    value = list.length ? { versions: list, error: '' } : { versions: [], error: '没有可选的版本' };
  } catch (e) {
    value = { versions: [], error: `没能拿到 ${type} 支持的版本：${e.message}` };
  }
  // 原版：1.2.5 以前内部版从存档下（legacy.js），公开版不列
  if (type === 'vanilla' && !value.error && !require('./legacy').PUBLIC) value = { versions: [...value.versions, ...require('./legacy').OLD_VANILLA], error: '' };
  if (!value.error) cache.set(type, { at: Date.now(), value });
  return value;
}

module.exports = { supported };
