'use strict';
/**
 * 插件服的插件：按分类推荐（中文资料在 plugincatalog.js，跟启动器一起装）、搜索、下载进服务端的 plugins 文件夹。
 * 来源按顺序找第一个有这个游戏版本的：Modrinth（paper / purpur / spigot / bukkit 版）→ Hangar（Paper 官方，PAPER 平台）→
 * SpigotMC（经 Spiget；放在外链网站上的、付费的不能直接下，只给网页让玩家自己下）。
 * 下载失败的插件不影响建服务端：记下来告诉玩家，可以在「插件」页签里再装。
 */
const fsp = require('fs').promises;
const path = require('path');
const { getJson } = require('../../engine/net');
const { downloadFile } = require('../../engine/downloader');
const { fileNameOnly } = require('../../engine/fileops');
const modrinth = require('../modrinth');
const servers = require('./servers');
const { CATS, SLOTS, PLUGINS, CONFLICT_GROUPS } = require('./plugincatalog');

const HANGAR = 'https://hangar.papermc.io/api/v1';
const SPIGET = 'https://api.spiget.org/v2';
// 每种服务端能用哪些插件平台的版本（混合端跑的是 Bukkit / Spigot 接口，Paper 专用的插件不一定能用，放在后面）
const LOADERS = {
  paper: ['paper', 'spigot', 'bukkit', 'purpur'],
  purpur: ['purpur', 'paper', 'spigot', 'bukkit'],
  mohist: ['spigot', 'bukkit', 'paper'],
  arclight: ['spigot', 'bukkit', 'paper'],
  spigot: ['spigot', 'bukkit', 'paper'],
  craftbukkit: ['bukkit', 'spigot'],
  poseidon: ['bukkit'],
  crucible: ['spigot', 'bukkit'],
  thermos: ['spigot', 'bukkit'],
  catserver: ['spigot', 'bukkit'],
  spongevanilla: ['sponge'],
  spongeforge: ['sponge'],
  spongeneo: ['sponge'],
};
const isSpongeType = (type) => !!(servers.TYPES[type] && servers.TYPES[type].sponge);
const pluginDirRel = (mc, type) => servers.pluginDirRel(mc, type);
// 外链只认这些官方下载站（Hangar 上 Geyser、Floodgate 的下载在 GeyserMC 自己的站上）
const TRUSTED_EXTERNAL = [/^https:\/\/download\.geysermc\.org\//];

const byId = new Map(PLUGINS.map((p) => [p.id, p]));
// 版本号、服务端类型不对就别去问网站了（界面传错、坏数据）
function check(mc, type) {
  if (!/^(?:b)?\d+\.\d+(\.\d+)?$/.test(String(mc || ''))) throw new Error(`游戏版本写得不对：${String(mc).slice(0, 20)}`);
  if (!LOADERS[type]) throw new Error('这种服务端不能装插件');
}

/** 在 Modrinth 上找这个版本能用的 */
async function fromModrinth(slug, mc, type) {
  const ok = LOADERS[type] || LOADERS.paper;
  const list = (await modrinth.projectVersions(slug, { gameVersion: mc, type: 'plugin' })).filter((v) => v.loaders.some((l) => ok.includes(l)));
  const v = modrinth.bestVersion(list);
  if (!v) return null;
  const f = v.files.find((x) => x.primary) || v.files[0];
  if (!f) return null;
  const deps = (v.dependencies || []).filter((d) => d.type === 'required' || d.type === 'incompatible').map((d) => ({ projectId: d.projectId, type: d.type }));
  return { source: 'modrinth', version: v.number, file: f.filename, url: f.url, sha1: f.sha1, size: f.size, page: `https://modrinth.com/plugin/${slug}`, projectId: v.projectId, slug, deps };
}

// 同一个小版本（1.21.x）：很多插件在 Hangar 上只写每个小版本的最新一版（写 1.21.8，1.21.1 一样能用）
const sameMinor = (list, mc) => { const minor = String(mc).split('.').slice(0, 2).join('.'); return (list || []).some((x) => x === mc || x === minor || String(x).startsWith(`${minor}.`)); };

/**
 * 在 Hangar 上找（PAPER 平台、写着支持这个游戏版本的）。有的项目把下载放在自己 GitHub 的 Release 上（EssentialsX）：
 * 跟过去找 jar，asset 是要的那个文件名的正则（一个 Release 里有好几个 jar 时用）
 */
async function fromHangar(slug, mc, asset) {
  const r = await getJson(`${HANGAR}/projects/${encodeURIComponent(slug.split('/').pop())}/versions?limit=25&offset=0&platform=PAPER`, { timeout: 15000 });
  const fit = (r.result || []).filter((x) => sameMinor(x.platformDependencies && x.platformDependencies.PAPER, mc));
  const v = fit.find((x) => x.channel && /release/i.test(x.channel.name)) || fit[0];
  if (!v) return null;
  const d = v.downloads && v.downloads.PAPER;
  if (!d) return null;
  const page = `https://hangar.papermc.io/${slug.includes('/') ? slug : `${(v.author || '').trim()}/${slug}`}`;
  if (d.downloadUrl && d.fileInfo) return { source: 'hangar', version: v.name, file: fileNameOnly(d.fileInfo.name, `${slug}.jar`), url: d.downloadUrl, sha256: d.fileInfo.sha256Hash, size: d.fileInfo.sizeBytes, page };
  if (d.externalUrl && TRUSTED_EXTERNAL.some((re) => re.test(d.externalUrl))) return { source: 'hangar', version: v.name, file: `${slug.split('/').pop()}.jar`, url: d.externalUrl, page };
  const gh = d.externalUrl && /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/releases\/tags?\/([\w.+-]+)\/?$/.exec(d.externalUrl);
  if (gh) {
    const rel = await getJson(`https://api.github.com/repos/${gh[1]}/${gh[2]}/releases/tags/${encodeURIComponent(gh[3])}`, { timeout: 15000 });
    const re = asset ? new RegExp(asset) : /\.jar$/i;
    const a = (rel.assets || []).find((x) => re.test(x.name) && !/sources|javadoc/i.test(x.name));
    if (a) return { source: 'hangar', version: v.name, file: fileNameOnly(a.name, `${slug.split('/').pop()}.jar`), url: a.browser_download_url, size: a.size, page };
  }
  return { source: 'hangar', manual: true, page, version: v.name };
}

// SpigotMC 只写到「测过的大版本」（1.21），不是每个小版本都写；没写的当能用
const spigotFits = (tested, mc) => { const t = tested || []; const major = String(mc).split('.').slice(0, 2).join('.'); return !t.length || t.some((x) => x === mc || x === major || String(mc).startsWith(`${x}.`)); };

/** SpigotMC（Spiget）：直接放在 SpigotMC 上的 jar 能下；外链、付费的只给网页 */
async function fromSpigot(id, mc) {
  const r = await getJson(`${SPIGET}/resources/${Number(id)}`, { timeout: 15000 });
  if (!r || !r.id) return null;
  const page = `https://www.spigotmc.org/resources/${r.id}/`;
  const fits = spigotFits(r.testedVersions, mc);
  const icon = r.icon && r.icon.data ? `data:image/png;base64,${r.icon.data}` : null;
  if (r.premium) return { source: 'spigot', manual: true, premium: true, page, fits, icon };
  if (r.external || !r.file || r.file.type !== '.jar') return { source: 'spigot', manual: true, page, fits, icon };
  return { source: 'spigot', version: '', file: fileNameOnly(`${r.name || id}.jar`.replace(/[^\w.\- ]+/g, ''), `spigot-${id}.jar`), url: `${SPIGET}/resources/${r.id}/download`, page, fits, icon };
}

/** 一个插件在这个版本、这种服务端上去哪下：{ source, url, file, … } / { manual, page } / null（都没有） */
async function resolveOne(p, mc, type) {
  const errors = [];
  const sponge = isSpongeType(type);
  for (const [src, key] of Object.entries(p.src || {})) {
    if (sponge && src !== 'modrinth') continue; // Sponge 插件与 Bukkit / Paper 不通用，只查 Modrinth（sponge 分类）
    try {
      const hit = src === 'modrinth' ? await fromModrinth(key, mc, type)
        : src === 'hangar' ? await fromHangar(key, mc, p.asset)
          : src === 'spigot' ? await fromSpigot(key, mc) : null;
      if (hit && !hit.manual && hit.fits !== false) return hit;
      if (hit && hit.manual && !p._manual) p._manual = hit; // 先记着，后面都没有能直接下的再用它
    } catch (e) { errors.push(`${src}：${e.message}`); }
  }
  if (p._manual) { const m = p._manual; delete p._manual; return m; }
  return errors.length ? { error: errors.join('；') } : null;
}

/**
 * 推荐清单：每个分类的插件，带上这个版本能不能直接下（查不到的不显示）。
 * offline：服务端不做正版验证（离线服）时，登录插件默认勾
 */
async function catalog({ mc, type, offline }) {
  check(mc, type);
  const items = await Promise.all(PLUGINS.map(async (p) => {
    const r = await resolveOne({ ...p }, mc, type).catch((e) => ({ error: e.message }));
    return { ...p, on: p.offline ? !!offline && !!p.on : !!p.on, res: r };
  }));
  const valid = items.filter((x) => x.res && !x.res.error);
  const mrSlugs = [...new Set(valid.map((x) => x.src && x.src.modrinth).filter(Boolean))];
  const mrMeta = mrSlugs.length ? await modrinth.projects(mrSlugs).catch(() => []) : []; // pitfall-ok：图标与下载数补全失败不影响推荐清单加载
  const mrBySlug = new Map(mrMeta.map((m) => [String(m.slug || '').toLowerCase(), m]));
  for (const x of valid) {
    const mp = x.src && x.src.modrinth ? mrBySlug.get(String(x.src.modrinth).toLowerCase()) : null;
    if (mp) {
      x.icon = mp.icon || x.res.icon || null;
      x.downloads = mp.downloads || 0;
      x.author = mp.author || '';
      if (!x.projectId) x.projectId = mp.id;
    } else {
      x.icon = (x.res && x.res.icon) || null;
    }
  }
  const unsupported = items.filter((x) => !x.res).map((x) => ({ id: x.id, zh: x.zh, name: x.name }));
  return {
    cats: CATS,
    slots: SLOTS,
    items: valid,
    failed: items.filter((x) => x.res && x.res.error).map((x) => ({ id: x.id, error: x.res.error })),
    unsupported,
    conflicts: CONFLICT_GROUPS,
  };
}

/** 中文资料里有的：按名字对上（搜索结果显示中文名） */
const zhOf = (name) => { const n = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, ''); const p = PLUGINS.find((x) => x.name.toLowerCase().replace(/[^a-z0-9]/g, '') === n); return p ? p.zh : ''; };

/** 搜索三个站，合在一起（同名的只留下载量最高的那个来源），最多 30 个 */
async function search({ q, mc, type }) {
  check(mc, type);
  const query = String(q || '').trim().slice(0, 80);
  if (!query) return { hits: [] };
  const ok = LOADERS[type] || LOADERS.paper;
  const jobs = [
    modrinth.search({ query, type: 'plugin', gameVersion: mc, limit: 15, categories: [ok] }).then((r) => r.hits.map((x) => ({ source: 'modrinth', key: x.slug, slug: x.slug, projectId: x.id, name: x.title, summary: x.description, icon: x.icon || null, author: x.author || '', downloads: x.downloads, follows: x.follows || 0, categories: x.categories || [], updated: x.updated || '', page: `https://modrinth.com/plugin/${x.slug}` }))),
  ];
  if (!isSpongeType(type)) {
    jobs.push(
      getJson(`${HANGAR}/projects?q=${encodeURIComponent(query)}&limit=10&offset=0&platform=PAPER&version=${encodeURIComponent(mc)}`, { timeout: 15000 }).then((r) => (r.result || []).map((x) => ({ source: 'hangar', key: `${x.namespace.owner}/${x.namespace.slug}`, name: x.name, summary: x.description, icon: x.avatarUrl || null, author: (x.namespace && x.namespace.owner) || '', downloads: (x.stats || {}).downloads || 0, page: `https://hangar.papermc.io/${x.namespace.owner}/${x.namespace.slug}` }))),
      getJson(`${SPIGET}/search/resources/${encodeURIComponent(query)}?field=name&size=15&sort=-downloads&fields=id,name,tag,downloads,external,premium,file,testedVersions,icon`, { timeout: 15000 }).then((r) => (Array.isArray(r) ? r : []).filter((x) => spigotFits(x.testedVersions, mc)).map((x) => ({ source: 'spigot', key: String(x.id), name: x.name, summary: x.tag, icon: x.icon && x.icon.data ? `data:image/png;base64,${x.icon.data}` : null, downloads: x.downloads || 0, manual: !!(x.premium || x.external || !x.file || x.file.type !== '.jar'), page: `https://www.spigotmc.org/resources/${x.id}/` }))),
    );
  }
  const got = await Promise.allSettled(jobs);
  const errors = got.filter((g) => g.status === 'rejected').map((g) => g.reason && g.reason.message);
  const all = got.flatMap((g) => (g.status === 'fulfilled' ? g.value : []));
  const best = new Map();
  for (const x of all) {
    const k = x.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const cur = best.get(k);
    // 同名的：能直接下的优先，再看下载量
    if (!cur || (cur.manual && !x.manual) || (!!cur.manual === !!x.manual && x.downloads > cur.downloads)) best.set(k, x);
  }
  const hits = [...best.values()].sort((a, b) => b.downloads - a.downloads).slice(0, 30).map((x) => ({ ...x, zh: zhOf(x.name) }));
  if (!hits.length && errors.length === jobs.length) throw new Error(`插件站没连上：${errors[0]}`);
  return { hits, partial: errors.length ? errors : null };
}

/** 浏览当前服务端版本与平台的热门插件（支持关键词、分类、排序与分页） */
async function browse({ mc, type, query = '', category = '', sort = 'downloads', offset = 0, limit = 18 } = {}) {
  check(mc, type);
  const q = String(query || '').trim().slice(0, 80);
  const ok = LOADERS[type] || LOADERS.paper;
  const off = Math.max(0, Number(offset) || 0);
  const lim = Math.min(30, Math.max(6, Number(limit) || 18));
  if (q && off === 0 && !category) {
    const res = await search({ q, mc, type });
    return { total: res.hits.length, offset: 0, hits: res.hits, partial: res.partial };
  }
  const facetsCat = category ? [category, ok] : [ok];
  const mr = await modrinth.search({
    query: q,
    type: 'plugin',
    gameVersion: mc,
    offset: off,
    limit: lim,
    sort: ['relevance', 'downloads', 'follows', 'newest', 'updated'].includes(sort) ? sort : 'downloads',
    categories: facetsCat,
  });
  const hits = (mr.hits || []).map((x) => ({
    source: 'modrinth',
    key: x.slug,
    slug: x.slug,
    projectId: x.id,
    name: x.title,
    summary: x.description,
    icon: x.icon || null,
    author: x.author || '',
    downloads: x.downloads || 0,
    follows: x.follows || 0,
    categories: x.categories || [],
    updated: x.updated || '',
    page: `https://modrinth.com/plugin/${x.slug}`,
    zh: zhOf(x.title),
  }));
  return { total: mr.total || hits.length, offset: mr.offset || off, hits };
}

/**
 * 把选好的插件下载进服务端的 plugins 文件夹。picks：[{ id }]（中文资料里的）或 [{ source, key }]（搜来的）；下载地址在这里重新查，不用界面传来的。
 * 返回 { ok: [名字], manual: [{ name, page }], failed: [{ name, error }] }；一个失败不影响别的，也不让建服务端失败
 */
async function installInto(id, picks, { mc, type }, task) {
  const dir = path.join(servers.dirOf(id), pluginDirRel(mc, type));
  await fsp.mkdir(dir, { recursive: true });
  const out = { ok: [], manual: [], failed: [], issues: [] };
  const installedSources = {};
  const list = (Array.isArray(picks) ? picks : []).slice(0, 80);
  let i = 0;
  for (const pk of list) {
    i++;
    const p = pk.id ? byId.get(String(pk.id)) : null;
    const name = p ? `${p.zh}（${p.name}）` : String(pk.name || pk.key || '').slice(0, 80); // 名字只用来显示，下载按来源和项目重新查
    if (!p && !(pk.source && pk.key && ['modrinth', 'hangar', 'spigot'].includes(pk.source))) continue;
    try {
      if (task) task.update({ detail: `下载插件 ${i}/${list.length}：${name}`, progress: i / (list.length + 1) });
      const r = p ? await resolveOne({ ...p }, mc, type)
        : pk.source === 'modrinth' ? await fromModrinth(String(pk.key), mc, type)
          : pk.source === 'hangar' ? await fromHangar(String(pk.key), mc) : await fromSpigot(String(pk.key), mc);
      if (!r) { out.failed.push({ name, error: `没有 ${mc} 能用的版本` }); continue; }
      if (r.error) { out.failed.push({ name, error: r.error }); continue; }
      if (r.manual) { out.manual.push({ name, page: r.page }); continue; }
      const file = fileNameOnly(r.file, 'plugin.jar').replace(/\.jar$/i, '') + '.jar';
      await downloadFile({ urls: [r.url], path: path.join(dir, file), sha1: r.sha1, sha256: r.sha256, size: r.size }, { task, label: `下载插件 ${name}` });
      installedSources[file] = {
        source: r.source,
        ...(p ? { catalogId: p.id } : { key: String(pk.key || '') }),
        ...(r.projectId ? { projectId: r.projectId } : {}),
        ...(r.slug ? { slug: r.slug } : {}),
        ...(pk.icon || r.icon ? { icon: String(pk.icon || r.icon).slice(0, 500) } : {}),
        version: r.version || '',
        updatedAt: Date.now(),
      };
      out.ok.push(name);
    } catch (e) { out.failed.push({ name, error: e.message }); }
  }
  if (Object.keys(installedSources).length) {
    try {
      await servers.update(id, (m) => ({ ...m, pluginSources: { ...(m.pluginSources || {}), ...installedSources } }));
    } catch { /* pitfall-ok：来源记录写入失败不影响已下载好的插件 */ }
  }
  if (out.ok.length) {
    try {
      const checked = await require('./plugins').checkInstalled(id, { mc, type });
      out.issues = checked.issues || [];
    } catch { out.issues = []; } // pitfall-ok：下载完了才做兼容核对，检查失败不影响建服务端
  }
  return out;
}

/** 从下载中心按已选具体版本直接安装插件到服务端 */
async function installVersion(id, { source = 'modrinth', projectVersion, title = '', icon = '', slug = '', projectId = '' } = {}, task) {
  const run = require('./run');
  if (run.isRunning(id)) throw new Error('服务端还开着：先停服再安装插件');
  const meta = await servers.get(id);
  const st = servers.TYPES[meta.type];
  if (!st || !st.plugins) throw new Error('这种服务端不能装插件');
  const files = (projectVersion && projectVersion.files) || [];
  const f = files.find((x) => x.primary) || files[0];
  if (!f || !f.url) throw new Error('这个版本不支持直接下载，请点击查看网页');
  const dir = path.join(servers.dirOf(id), pluginDirRel(meta.mc, meta.type));
  await fsp.mkdir(dir, { recursive: true });
  const file = fileNameOnly(f.filename, 'plugin.jar').replace(/\.jar$/i, '') + '.jar';
  const dest = require('../../engine/fileops').safeJoin(dir, file, '插件文件');
  const urls = source === 'curseforge' ? require('../curseforge').cdnUrls(f.url) : [f.url];
  await downloadFile({ urls, path: dest, sha1: f.sha1, size: f.size }, { task, label: `下载插件 ${title || file}` });
  const srcEntry = {
    source: source === 'curseforge' ? 'curseforge' : 'modrinth',
    ...(slug ? { slug: String(slug).slice(0, 120), key: String(slug).slice(0, 120) } : {}),
    ...(projectId ? { projectId: String(projectId) } : {}),
    ...(icon && /^https?:\/\//i.test(String(icon)) ? { icon: String(icon).slice(0, 500) } : {}),
    version: (projectVersion && projectVersion.number) || '',
    updatedAt: Date.now(),
  };
  await servers.update(id, (m) => ({ ...m, pluginSources: { ...(m.pluginSources || {}), [file]: srcEntry } })).catch(() => {}); // pitfall-ok：写来源缓存失败不影响插件安装
  const checked = await require('./plugins').checkInstalled(id).catch(() => ({ issues: [] })); // pitfall-ok：兼容检查异常不挡完成提示
  return { installed: [file], issues: checked.issues || [] };
}

module.exports = { catalog, search, browse, installInto, installVersion, resolveOne, fromModrinth, fromHangar, fromSpigot, pluginDirRel, LOADERS, CATS, SLOTS, PLUGINS, byId };
