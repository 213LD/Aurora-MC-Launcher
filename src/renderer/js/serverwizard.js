'use strict';
/*
 * 新建服务端向导：一步一步来，和新建游戏配置、Mod 配置器一样的步骤条和卡片。
 * - 按游戏配置生成：怎么建 → 服务端设置（游戏配置、类型、检查 Mod、名字和内存、存档）
 * - 从零开始：怎么建 → 游戏版本 → 玩法（原版 / 装 Mod / 装插件 / Mod + 插件）→ 推荐的服务端 → 名字和内存（原版没有「服务端」这一步）
 * 同一步里重画（选类型、勾「自动」内存……）时对话框的滚动位置不变；换步时回到顶上。
 */
(function () {
  const { h, icon, api, state, cmpMc } = A;

  const PLAYS = {
    vanilla: { types: ['vanilla', 'custom'], img: 'grass', title: '原版', desc: '和单人游戏一样的原版生存。朋友用原版游戏就能进' },
    mod: { types: ['neoforge', 'fabric', 'forge', 'quilt'], img: 'forge', title: '装 Mod', desc: '新物品、新生物、新玩法。朋友要装一样的 Mod 才进得来' },
    plugin: { types: ['paper', 'purpur', 'spigot', 'craftbukkit', 'poseidon', 'custom'], img: 'diamond', title: '装插件', desc: '原版玩法 + 领地、经济、传送、权限、小游戏。朋友用原版游戏就能进' },
    both: { types: ['arclight', 'mohist', 'crucible', 'thermos', 'catserver', 'custom'], img: 'neoforge', title: 'Mod + 插件', desc: 'Mod 和插件一起用（混合端）。容易出各种问题，不适合新手' },
  };
  const EXTENDED_PLAYS = {
    plugin: ['spongevanilla'],
    both: ['spongeforge', 'spongeneo'],
  };
  const PLAY_NAME = { vanilla: '原版服务端', mod: 'Mod 服', plugin: '插件服', both: '混合端' };
  // 从零开始时各服务端的说明和图标（按游戏配置生成时的说法见 typeDesc）
  const SCRATCH = {
    paper: { ico: 'zap', desc: '用的人最多：插件最多、性能好、更新快', why: '插件服里用的人最多、插件最多，性能好，更新也快' },
    purpur: { ico: 'palette', desc: '在 Paper 的基础上多了很多可调的玩法（骑乘、生物行为……），插件和 Paper 通用' },
    arclight: { ico: 'layers', desc: '能用 NeoForge / Forge / Fabric 的 Mod，加上 Bukkit 插件（按这个版本有的自动选加载器）', why: '混合端里还在更新、支持的新版本最多' },
    mohist: { ico: 'layers', desc: '只能用 Forge 的 Mod，加上 Bukkit 插件' },
  };
  Object.assign(SCRATCH, {
    vanilla: { ico: 'box', desc: '和单人游戏一样的原版生存', why: 'Mojang 官方的服务端' },
    spigot: { ico: 'wrench', desc: 'Paper 的前身（水桶服的后继），插件通用。没有现成的下载，要在你电脑上编译（几分钟到十几分钟）', why: '这个版本没有 Paper 时，插件最多的就是它' },
    craftbukkit: { ico: 'wrench', desc: '最早的插件服（水桶服），只有原版玩法 + 插件。要在你电脑上编译（几分钟到十几分钟）' },
    poseidon: { ico: 'history', desc: 'Beta 1.7.3 的插件服（水桶服的分支，还在更新）', why: 'Beta 1.7.3 唯一还在更新的插件服' },
    crucible: { ico: 'layers', desc: '1.7.10 的 Forge Mod + Bukkit 插件，还在更新', why: '1.7.10 的混合端里唯一还在更新的' },
    thermos: { ico: 'layers', desc: '1.7.10 的 Mod + 插件（Crucible 的前身，已经不更新）' },
    catserver: { ico: 'layers', desc: '1.12.2 / 1.16.5 / 1.18.2 的 Forge Mod + 插件（猫端，2023 年后不更新）' },
    spongevanilla: { ico: 'plug', desc: 'Sponge 独立插件端（与 Bukkit / Paper 插件不通用，需使用 Modrinth 上的 Sponge 插件）' },
    spongeforge: { ico: 'layers', desc: 'Forge Mod + Sponge 插件（混合端，插件需选 Sponge 版，不支持 Bukkit / Spigot 插件）' },
    spongeneo: { ico: 'layers', desc: 'NeoForge Mod + Sponge 插件（混合端，插件需选 Sponge 版，不支持 Bukkit / Spigot 插件）' },
    custom: { ico: 'folder', desc: '找不到下载的怀旧服务端：选你自己找到的服务端 jar，启动器帮你配好 Java、开服' },
  });
  // Mojang 已经不提供、要从第三方存档下的老原版（1.2.5 以前，只有内部版能下，见 core/server/legacy.js）
  const archiveVanilla = (mc) => /^(b1\.|1\.0$|1\.1$|1\.2\.[1-4]$)/.test(String(mc || ''));
  const LOADER_DESC = { neoforge: 'Forge 的继任者，1.20.2 起的主流', fabric: '轻量、更新快，性能优化 Mod 最多', forge: '老牌加载器，大型科技 / 魔法 Mod 多', quilt: '兼容大部分 Fabric Mod' };

  const typeName = (types, t) => (types && types[t] && types[t].name) || t;

  /** 按游戏配置生成时服务端类型的一句话说明（给新手看：能装 Mod 还是能装插件）。lt：那个配置的加载器 */
  function typeDesc(tp, lt) {
    if (lt && (tp === 'paper' || tp === 'purpur')) return `转成不带 Mod 的插件服：服务端里没有 Mod，可以装插件（配置里的 Mod 不动）${tp === 'purpur' ? '，比 Paper 多些可调的玩法' : ''}`;
    if (lt && tp === 'spongevanilla') return '转成不带 Mod 的 Sponge 插件服（仅兼容 Sponge 插件，与 Bukkit / Paper 不通用）';
    if (lt && (tp === 'arclight' || tp === 'mohist')) return '保留 Mod，还能装插件（混合端）：不稳定，不适合新手';
    if (lt && (tp === 'spongeforge' || tp === 'spongeneo')) return '保留 Mod，并叠加 Sponge 插件能力（仅兼容 Sponge 插件，不兼容 Bukkit / Paper 插件）';
    return {
      vanilla: '原版：没有 Mod，也不能装插件',
      paper: '插件服：原版玩法 + 插件（领地、经济、小游戏之类），性能更好；不能装 Mod',
      purpur: '插件服：在 Paper 的基础上多了些可调的玩法；不能装 Mod',
      spongevanilla: 'Sponge 插件服：仅支持 Sponge 插件，与 Bukkit / Paper 不通用；不能装 Mod',
      fabric: '纯 Mod 服：和客户端一样装 Fabric 的 Mod，不能装插件',
      quilt: '纯 Mod 服：和客户端一样装 Quilt（也能用大部分 Fabric）的 Mod，不能装插件',
      forge: '纯 Mod 服：和客户端一样装 Forge 的 Mod，不能装插件',
      neoforge: '纯 Mod 服：和客户端一样装 NeoForge 的 Mod，不能装插件',
      arclight: 'Mod + 插件混合端：不稳定，不适合新手',
      mohist: 'Mod + 插件混合端：不稳定，不适合新手',
      spongeforge: 'Forge Mod + Sponge 插件混合端：不稳定，不兼容 Bukkit 插件',
      spongeneo: 'NeoForge Mod + Sponge 插件混合端：不稳定，不兼容 Bukkit 插件',
    }[tp] || '';
  }

  /**
   * 最大内存：「自动」开关 + 滑动条（最多电脑总内存的 90%）。value 是 'auto' 或 MB 数；plan 是 servers:memoryPlan 的结果
   * 电脑总内存不到 8 GB 时提醒。onChange 之后由调用方原地换掉这一块（不要整个对话框重画）
   */
  function memoryField(plan, value, onChange) {
    const p = plan || { auto: 2048, cap: 8192, total: 16384, low: false };
    const auto = value === 'auto';
    const mb = auto ? p.auto : Math.min(Number(value) || 2048, p.cap);
    // 「（自动）」单独一段：和数字拼成一句，翻译查不到（英文界面会露出中文）
    const label = h('span.srv-mem-val', A.fmtMem(mb), auto ? h('span', '（自动）') : null);
    const slider = A.range({ min: 1024, max: Math.max(1024, p.cap), step: 256, value: mb, disabled: auto, onInput: (x) => { label.textContent = A.fmtMem(x); }, onChange: (x) => onChange(x) });
    slider.setAttribute('aria-label', '最大内存');
    return h('div.p2p-field.srv-mem',
      h('div.row', { style: { gap: '8px', alignItems: 'center' } }, h('label.faint', { style: { flex: 1 } }, '最大内存'), label),
      h('label.row', { style: { gap: '6px', alignItems: 'center' } }, h('input', { type: 'checkbox', checked: auto, onchange: (e) => onChange(e.target.checked ? 'auto' : p.auto), 'aria-label': '自动分配内存' }), h('span.p2p-small', '自动（按服务端类型和 Mod 数量，开服时再算）')),
      slider,
      h('div.faint.p2p-small', `最多可以给到电脑总内存（${A.fmtMem(p.total)}）的 90%`),
      p.low ? h('div.p2p-small', { style: { color: 'var(--warn)' } }, `这台电脑一共只有 ${A.fmtMem(p.total)} 内存：服务端和游戏一起开可能不够，人多或 Mod 多时会卡`) : null);
  }

  /** 内存那一块放进一个外壳，改了只换外壳里的内容（勾「自动」时对话框不会跳） */
  function memHolder(get) {
    const el = h('div.srv-mem-holder');
    const paint = () => { const { plan, value, set } = get(); A.mount(el, memoryField(plan, value, (x) => { set(x); paint(); })); };
    paint();
    el.repaint = paint;
    return el;
  }

  // 这个版本推荐哪个加载器：Mod 配置器的推荐版本表里有就照它，没有就按版本猜（1.20.2 起 NeoForge，更早 Forge）
  const recLoaders = (mc, recVersions) => {
    const hit = (recVersions || []).find((v) => v.mc === mc);
    if (hit) return hit.loaders;
    try { return cmpMc(mc, '1.20.2') >= 0 ? ['neoforge', 'fabric'] : ['forge', 'fabric']; } catch { return ['neoforge', 'fabric']; }
  };

  /** 打开向导。pre.profile：按这个游戏配置生成（一键开服用，直接到设置那一步）；pre.start：建好后直接开服 */
  async function open(pre = {}) {
    let types;
    let servers;
    try { [types, servers] = await Promise.all([api('servers:types'), api('servers:list')]); } catch (e) { A.errorToast('读服务端信息失败', e); return; }
    const vlist = state.installed.filter((v) => !(v.usedAsParent && !v.hasMeta && !v.loader));
    const cur = A.currentVersion();
    const S = {
      how: pre.profile ? 'profile' : null, // profile / scratch
      profile: pre.profile || (cur && vlist.some((v) => v.id === cur.id) ? cur.id : (vlist[0] || {}).id || ''),
      mc: '', play: '', type: '',
      name: '', nameAuto: true, memory: 'auto', memPlan: null,
      hybridOk: false, startAfter: pre.start !== false,
      world: '', worlds: [], check: null, checking: false,
      support: null, // 从零开始：type → { set, error }（这种服务端有哪些版本）
      recVersions: [],
      owner: ((A.currentAccount && A.currentAccount()) || {}).name || '', // 服主：第一次开服开好后自动设成管理员
      plug: {}, // 选插件这一步的状态（上一步再回来，勾选还在）
      modPlug: {}, // 纯 Mod 端选「工具 Mod（Mod 版插件）」的状态
      skipPlugins: false,
      extOpen: false,
    };
    const T = (t) => typeName(types, t);
    const uniqueName = (base) => { let n = base; for (let i = 2; servers.some((s) => s.id === n); i++) n = `${base} ${i}`; return n; };
    const infoOf = () => state.installed.find((v) => v.id === S.profile);

    const body = h('div.srv-wz');
    let stepKey = '';
    const m = A.modal({ title: '新建服务端', icon: 'server', width: 'clamp(780px, calc(100vw - 88px), 1120px)', className: 'srv-wz-dialog', body, actions: [] });
    const cancel = { label: '取消', value: null, left: true };

    /** 画一步：同一步里重画保留滚动位置，换步回到顶上 */
    function paint(key, steps, current, content, actions) {
      const same = key === stepKey;
      const keep = same ? m.body.scrollTop : 0;
      stepKey = key;
      m.setSteps({ items: steps, current });
      A.mount(body, content);
      m.body.scrollTop = keep;
      m.setActions(actions);
      if (!same && m.el.contains(document.activeElement) === false) m.el.focus({ preventScroll: true }); // 换步后焦点留在对话框里
    }
    const lead = (title, sub) => h('div.srv-wz-lead', h('div.srv-wz-title', title), sub ? h('div.srv-wz-sub', sub) : null);
    const back = (fn) => ({ label: '上一步', kind: 'ghost', onClick: () => { fn(); return false; } });
    const next = (fn, label = '下一步') => ({ label, kind: 'primary', onClick: () => { fn(); return false; } });

    // 原版：没有能直接下的原版服务端（公开版的老版本）时要选「自己的 jar」
    const PUB = state.info && state.info.edition === 'public';
    const needVanillaStep = () => S.play === 'vanilla' && (!hasType('vanilla') || (PUB && archiveVanilla(S.mc)));
    // 这种服务端能装插件：插件服、混合端
    const canPlug = () => !!(types[S.type] && types[S.type].plugins);
    // 从零开始各步的名字（玩原版没有「服务端」这一步；插件服、混合端多一步「插件」）
    // 装 Mod：选好加载器以后到 Mod 配置器里挑 Mod、建服务端
    const scratchSteps = () => (S.play === 'mod' ? ['怎么建', '游戏版本', '玩法', '服务端', '挑 Mod']
      : ['怎么建', '游戏版本', '玩法', ...(S.play === 'vanilla' && !needVanillaStep() ? [] : ['服务端']), ...(S.play === 'plugin' || S.play === 'both' ? ['插件'] : []), '名字和内存']);
    const profileSteps = () => ['怎么建', '服务端设置', ...(canPlug() ? ['插件'] : [])];
    // 离线服（联机设置里允许离线账户进，新建的服务端不做正版验证）：登录插件默认勾上
    const offlineServer = () => ((state.config && state.config.p2p) || {}).allowOffline !== false;

    const cleanSrvBase = (s) => String(s || '').replace(/\+/g, 'Plus').replace(/!/g, '').replace(/\s+/g, ' ').trim() || '服务端';
    const refreshName = () => { if (!S.nameAuto) return; S.name = uniqueName(S.how === 'profile' ? `${cleanSrvBase(S.profile || S.mc)}-服务端` : `${T(S.type || 'vanilla')}-${S.mc || '服务端'}`); };
    // 内存那一块：算出新的建议值后只换这一块
    let memEl = null;
    const memBlock = () => { memEl = memHolder(() => ({ plan: S.memPlan, value: S.memory, set: (x) => { S.memory = x; } })); return memEl; };
    const refreshMem = async () => {
      const mods = S.how === 'profile' && S.check && S.check.mods ? S.check.mods.filter((x) => x.include).length : 0;
      S.memPlan = await api('servers:memoryPlan', S.type || 'vanilla', types[S.type] && types[S.type].mods ? mods : 0).catch(() => S.memPlan); // pitfall-ok：拿不到就用上一次的
      if (memEl && memEl.isConnected) memEl.repaint();
    };

    // ── ① 怎么建 ──
    function stepHow() {
      const has = vlist.length > 0;
      S.play = '';
      paint('how', scratchSteps(), 0, h('div',
        lead('想怎么建这个服务端？', '两种都能改名字和内存；以后也能在服务端的「设置」里改'),
        h('div.choices.srv-wz-2',
          A.choice({ layout: 'tile', img: A.blockImage('fabric', 96), title: '按游戏配置生成', badge: has ? h('span.badge.accent', '推荐') : null, disabled: !has,
            desc: has ? '用你已经有的游戏配置：游戏版本、加载器、Mod 都和它一样，你和朋友用这个配置就能直接进' : '你还没有游戏配置。先在「版本」里新建一个，或者选右边的「从零开始」',
            onClick: () => { S.how = 'profile'; syncFromProfile(true); } }),
          A.choice({ layout: 'tile', img: A.blockImage('grass', 96), title: '从零开始',
            desc: '自己一步一步选：游戏版本 → 原版、Mod 还是插件 → 推荐的服务端',
            onClick: () => { S.how = 'scratch'; S.check = null; S.world = ''; S.type = ''; stepVersion(); } })),
        h('div.faint.p2p-small.srv-wz-gap', '还没有游戏配置也没关系：从零开始一样能建，朋友用同一个游戏版本就能进')),
      [cancel]);
    }

    // ── 按游戏配置生成：一页填完（和以前一样） ──
    const allowedFor = () => {
      const v = infoOf();
      const lt = v && v.loader && v.loader.type;
      if (!lt) return ['vanilla', 'paper', 'purpur'];
      // 装了 Mod 的配置：和客户端一样的 Mod 服；也可以转成不带 Mod 的插件服（配置里的 Mod 不动），或者保留 Mod 的混合端
      if (lt === 'fabric') return ['fabric', 'paper', 'purpur', 'arclight'];
      if (lt === 'quilt') return ['quilt', 'paper', 'purpur'];
      if (lt === 'forge') return ['forge', 'paper', 'purpur', 'arclight', 'mohist'];
      if (lt === 'neoforge') return ['neoforge', 'paper', 'purpur', 'arclight'];
      return [];
    };
    const profileExtFor = () => {
      const v = infoOf();
      const lt = v && v.loader && v.loader.type;
      if (lt === 'forge') return ['spongeforge', 'spongevanilla'];
      if (lt === 'neoforge') return ['spongeneo', 'spongevanilla'];
      if (!lt || lt === 'fabric' || lt === 'quilt') return ['spongevanilla'];
      return [];
    };
    const noVerBadge = (t) => (hasType(t) ? null : h('span.badge', `没有 ${S.mc}`));
    const extSection = (list, onPick) => {
      if (!list || !list.length) return null;
      const open = S.extOpen || list.includes(S.type);
      return h('details.srv-ext-box', {
        open,
        ontoggle: (e) => { S.extOpen = !!e.target.open; },
      },
      h('summary.srv-ext-sum',
        icon('puzzle', 14),
        h('span', '拓展选项（Sponge 生态）'),
        h('span.faint.p2p-small', 'SpongeVanilla / SpongeForge / SpongeNeo · 与 Bukkit / Paper 插件不通用')),
      h('div.srv-ext-body',
        h('div.choices.srv-wz-2', list.map((t) => A.choice({
          iconName: SCRATCH[t] && SCRATCH[t].ico,
          title: T(t),
          desc: S.how === 'profile' ? typeDesc(t, (infoOf() && infoOf().loader && infoOf().loader.type) || '') : (SCRATCH[t] && SCRATCH[t].desc),
          on: S.type === t,
          disabled: S.how === 'scratch' ? !hasType(t) : false,
          badge: S.how === 'scratch' ? noVerBadge(t) : (types[t] && types[t].hybrid ? h('span.badge.warn', '不稳定') : null),
          onClick: () => onPick(t),
        }))),
        h('div.faint.p2p-small.srv-wz-gap', '提示：Sponge 使用独立的 Sponge API（插件多在 Modrinth sponge 分类），不能直接加载 Paper / Spigot 的 Bukkit 插件。')));
    };
    /** 换了游戏配置（或刚进这一步，force）：类型、名字、存档、Mod 检查都按新配置来 */
    async function syncFromProfile(force) {
      const v = infoOf();
      S.mc = v ? v.mcVersion : S.mc;
      const allowed = allowedFor();
      const allProfile = [...allowed, ...profileExtFor()];
      if (!allProfile.includes(S.type)) S.type = allowed[0] || '';
      refreshName();
      S.world = '';
      S.worlds = [];
      S.check = null;
      drawProfile(force);
      refreshMem();
      const want = S.profile;
      const worlds = S.profile ? await api('servers:worlds', S.profile).catch(() => []) : []; // pitfall-ok：读不到存档就不给复制存档这一项
      if (want !== S.profile) return;
      S.worlds = worlds;
      drawProfile();
      runCheck();
    }
    // 一键检查 Mod：换了配置就重新查（联网查 Modrinth，没网时只按本地线索）
    async function runCheck() {
      const v = infoOf();
      if (!S.profile || !v || !v.loader || !v.loader.type) return;
      S.checking = true; drawProfile();
      const want = S.profile;
      try { const r = await api('servers:checkMods', S.profile); if (want === S.profile) S.check = r; } catch (e) { S.check = { error: e.message }; }
      S.checking = false; drawProfile();
      refreshMem(); // 「自动」内存按要放进服务端的 Mod 数算
    }
    const modLine = () => {
      if (!types[S.type] || !types[S.type].mods) return null;
      if (S.checking) return h('div.faint.p2p-small', h('span.spinner.xs'), ' 正在检查这个配置的 Mod 能不能放进服务端…');
      if (!S.check) return null;
      if (S.check.error) return h('div.faint.p2p-small', `没能检查 Mod：${S.check.error}`);
      const c = S.check;
      const inc = c.mods.filter((x) => x.include).length;
      return h('div.srv-modline', icon('puzzle', 14), h('span', `Mod：放进服务端 ${inc} 个，不放 ${c.mods.length - inc} 个`), c.counts.unknown ? h('span', `（${c.counts.unknown} 个判断不了，默认放）`) : null, c.online ? null : h('span', '（没连上 Modrinth，只按 Mod 自己写的判断）'),
        h('button.btn.sm', { onclick: async () => { const r = await A.serverUi.modCheckModal(c, `「${A.nm(S.profile)}」的 Mod`); if (r) { S.check = r; drawProfile(); refreshMem(); } } }, '查看和调整'));
    };
    const modPluginLine = () => {
      if (!types[S.type] || !types[S.type].mods || types[S.type].plugins) return null;
      const n = A.serverPlugins ? A.serverPlugins.picks(S.modPlug).length : 0;
      return h('div.srv-modline.srv-wz-gap', icon('sparkles', 14),
        h('span', `服务端工具 Mod（可选）：LuckPerms 权限、FTB Essentials、Flan 领地、spark 等${n ? ` · 已选 ${n} 个` : ''}`),
        h('button.btn.sm', {
          type: 'button',
          'data-net': '',
          onclick: () => A.serverPlugins && A.serverPlugins.openPickerModal && A.serverPlugins.openPickerModal({
            mc: S.mc,
            type: S.type,
            typeName: T(S.type),
            offline: offlineServer(),
            state: S.modPlug,
            onConfirm: () => drawProfile(true),
          }),
        }, n ? `调整工具 Mod（${n}）` : '挑选工具 Mod'));
    };
    /** 画「服务端设置」这一步；后台查完东西回来重画时（不带 force），已经换到别的步就不画 */
    function drawProfile(force) {
      if (!force && stepKey !== 'profile') return;
      const allowed = allowedFor();
      const extAllowed = profileExtFor();
      const v = infoOf();
      const lt = v && v.loader && v.loader.type;
      paint('profile', profileSteps(), 1, h('div',
        h('div.p2p-field', h('label.faint', '游戏配置'), A.select({ options: vlist.map((x) => ({ value: x.id, label: A.nm(x.id) })), value: S.profile, onChange: (x) => { S.profile = x; syncFromProfile(); }, block: true }),
          h('div.faint.p2p-small', v ? `${v.mcVersion}${lt ? ` · ${T(lt)} ${v.loader.version || ''}` : ' · 原版'}。服务端用一样的游戏版本和加载器，能放的 Mod 会复制过去（只装在客户端的不复制）` : '')),
        h('div.p2p-field', h('label.faint', '服务端类型'), allowed.length ? h('div.choices.cols-2', allowed.map((tp) => A.choice({
          title: T(tp), on: S.type === tp,
          desc: typeDesc(tp, lt),
          badge: types[tp] && types[tp].hybrid ? h('span.badge.warn', '不稳定') : null,
          onClick: () => { S.type = tp; S.hybridOk = false; refreshName(); drawProfile(); refreshMem(); },
        }))) : h('div.faint', '这个配置的加载器还不能生成服务端')),
        extSection(extAllowed, (tp) => { S.type = tp; S.extOpen = true; S.hybridOk = false; refreshName(); drawProfile(); refreshMem(); }),
        hybridWarn(),
        h('div.grid.cols-2', nameField(), memBlock()),
        // 装了 Mod 的配置转成插件服：说清楚 Mod 不会进服务端、朋友要怎么进
        lt && types[S.type] && !types[S.type].mods && S.type !== 'vanilla' ? h('div.alert.info.p2p-alert', icon('info', 16), h('div',
          h('div.p2p-title', `转成不带 Mod 的${T(S.type)}插件服`),
          h('div', `按「${A.nm(S.profile)}」的游戏版本 ${S.mc} 新建，服务端里一个 Mod 都没有，可以装插件。你的游戏配置和里面的 Mod 不会动。装了要服务端也装的 Mod 的配置进不了这个服务端，朋友要用原版或者只有客户端 Mod（小地图、光影这类）的配置进。`))) : null,
        modLine(),
        modPluginLine(),
        h('div.grid.cols-2', ownerField()),
        S.worlds.length ? h('div.p2p-field', h('label.faint', '世界'), A.select({ options: [{ value: '', label: '新生成一个世界' }, ...S.worlds.map((w) => ({ value: w.name, label: `复制存档「${w.name}」` }))], value: S.world, onChange: (x) => { S.world = x; }, block: true })) : null,
        startRow(),
        h('div.faint.p2p-small', '要下载服务端程序（几十 MB；Forge / NeoForge 还要下载不少库，可能要几分钟），进度在任务中心。')),
      [cancel, pre.profile ? null : back(stepHow), canPlug() ? next(() => stepPlugins()) : createAction()].filter(Boolean));
    }

    const nameField = () => h('div.p2p-field', h('label.faint', '服务端名字'), h('input.input', { value: S.name, oninput: (e) => { S.name = e.target.value; S.nameAuto = !S.name.trim(); }, 'aria-label': '服务端名字' }),
      h('div.faint.p2p-small', '只用来在启动器里认出它，朋友看不到'),
      S.how === 'profile' && /[!+]/.test(S.profile || '') ? h('div.faint.p2p-small', '提示：原配置名含 + 或 !，已自动替换为 Plus 或移除（Paper、Spigot、Arclight 等服务端不支持路径含 ! 或 +，否则无法启动）') : null);
    const ownerField = () => h('div.p2p-field', h('label.faint', '服主（管理员）'),
      h('input.input', { value: S.owner, placeholder: '你的玩家名', 'aria-label': '服主的玩家名', spellcheck: 'false', oninput: (e) => { S.owner = e.target.value.trim(); } }),
      h('div.faint.p2p-small', '第一次开服开好后自动设成管理员（OP）；可以留空不填，开服后也能在服务端「玩家」页签随时设置'));
    // 自己的 jar：选文件
    const jarField = () => h('div.p2p-field.srv-wz-gap', h('label.faint', '服务端的 jar 文件'),
      h('div.row', { style: { gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
        h('button.btn.sm', { onclick: async () => { const f = await api('dialog:file', '选服务端的 jar 文件', [{ name: '服务端 jar', extensions: ['jar'] }]).catch(() => null); if (f) { S.jarPath = Array.isArray(f) ? f[0] : f; stepType(); } } }, icon('folder', 14), S.jarPath ? '换一个' : '选文件…'),
        h('span.faint.p2p-small', { 'data-no-tr': '' }, S.jarPath || '还没选')),
      h('div.faint.p2p-small', '复制一份放进服务端文件夹，原文件不动；Java 按你选的游戏版本挑'));
    const startRow = () => h('label.row', { style: { gap: '8px' } }, h('input', { type: 'checkbox', checked: S.startAfter, onchange: (e) => { S.startAfter = e.target.checked; } }), '建好后直接开服（会先请你同意 Minecraft EULA）');
    const hybridWarn = () => (types[S.type] && types[S.type].hybrid ? h('div.alert.warn.p2p-alert', icon('alert', 16), h('div',
      h('div.p2p-title', 'Mod + 插件混合端非常不稳定'), h('div', '需要自己调试，可能遇到各种 bug（Mod 和插件互相冲突、世界出问题），非常不适合新手。只想和朋友一起玩 Mod，选和客户端一样的那个就行。'),
      h('label.row', { style: { gap: '8px', marginTop: '6px' } }, h('input', { type: 'checkbox', checked: S.hybridOk, onchange: (e) => { S.hybridOk = e.target.checked; } }), '我知道它不稳定，仍然要用'))) : null);

    // ── 从零开始 ② 游戏版本（和 Mod 配置器第 1 步一样的版本块） ──
    async function stepVersion() {
      if (!state.manifest && !S.manifestErr) {
        paint('version', scratchSteps(), 1, h('div.row', { style: { justifyContent: 'center', padding: '30px' } }, h('span.spinner')), [cancel]);
        try { state.manifest = await api('versions:manifest', false); } catch (e) { S.manifestErr = A.errText(e); }
        if (stepKey !== 'version') return;
      }
      // 版本列表拿不到（没网、接口变了）：手动填版本号，先填上正在用的配置的版本
      if (!state.manifest) {
        if (!S.mc) { const v = cur && cur.mcVersion; S.mc = /^\d+\.\d+/.test(String(v || '')) ? v : ''; }
        paint('version', scratchSteps(), 1, h('div',
          lead('选游戏版本', '你和朋友的游戏要用同一个版本才进得来'),
          h('div.p2p-field', h('label.faint', '游戏版本'), h('input.input', { value: S.mc, placeholder: '比如 1.21.1', 'aria-label': '游戏版本', oninput: (e) => { S.mc = e.target.value.trim(); S.support = null; } }),
            h('div.faint.p2p-small', `版本列表没拿到（${S.manifestErr}），可以手动填版本号`))),
        [cancel, back(stepHow), next(() => { if (!/^\d+\.\d+/.test(S.mc)) { A.toast({ level: 'warn', text: '游戏版本写得不对' }); return; } stepPlay(); })]);
        return;
      }
      if (!S.recVersions.length) { try { S.recVersions = (await api('planner:styles')).versions || []; } catch { S.recVersions = []; } }
      const releases = state.manifest.versions.filter((x) => x.type === 'release');
      const latest = state.manifest.latest && state.manifest.latest.release;
      const mine = new Set(state.installed.map((v) => v.mcVersion));
      const chips = [];
      if (latest) chips.push({ mc: latest, tag: '最新版本' });
      for (const v of S.recVersions) if (!chips.some((c) => c.mc === v.mc)) chips.push({ mc: v.mc, tag: v.tag });
      // 自己有配置的版本也放上来（最多两个），开服后自己就能直接进
      for (const id of [...mine].filter((x) => x && releases.some((r) => r.id === x) && !chips.some((c) => c.mc === x)).slice(0, 2)) chips.push({ mc: id, tag: '' });
      if (!S.mc) S.mc = (chips.find((c) => mine.has(c.mc)) || chips[0] || {}).mc || (releases[0] || {}).id || '';
      const inList = chips.some((c) => c.mc === S.mc);
      const pick = (mc) => { S.mc = mc; S.support = S.support && S.support.mc === mc ? S.support : null; stepVersion(); };
      paint('version', scratchSteps(), 1, h('div',
        lead('选游戏版本', '你和朋友的游戏要用同一个版本才进得来'),
        h('div.vchips',
          chips.map((c) => h('button', { type: 'button', class: `vchip ${S.mc === c.mc ? 'on' : ''}`, 'aria-pressed': String(S.mc === c.mc), onclick: () => pick(c.mc) },
            h('img', { src: A.blockImage('grass', 48), alt: '' }),
            h('div', h('div.vc-mc', c.mc), h('div.vc-tag', [c.tag, mine.has(c.mc) ? '你有配置' : ''].filter(Boolean).join(' · ') || '\u00a0')))),
          h('div', { class: `vchip other ${!inList ? 'on' : ''}` },
            A.select({ options: [...releases, ...state.manifest.versions.filter((x) => x.type === 'old_beta')].map((r) => ({ value: r.id, label: r.id, sub: `${r.type === 'old_beta' ? 'Beta · ' : ''}${A.fmtDate(r.releaseTime)}` })), value: inList ? null : S.mc, placeholder: '其他版本…', searchable: true, width: 150, small: true, onChange: (v) => pick(v) }))),
        h('div.faint.p2p-small.srv-wz-gap', '标着「你有配置」的：你已经有这个版本的游戏配置，开服后自己就能直接进去玩')),
      [cancel, back(stepHow), next(() => stepPlay())]);
    }

    // 这个版本每种服务端有没有（问一次，各家接口的结果在后台缓存半小时）
    async function loadSupport() {
      if (S.support && S.support.mc === S.mc) return;
      const want = S.mc;
      S.support = { mc: want, loading: true, by: {} };
      const all = [...new Set([...Object.values(PLAYS).flatMap((p) => p.types), ...Object.values(EXTENDED_PLAYS).flat()])];
      const res = await Promise.all(all.map((t) => api('servers:gameVersions', t).catch((e) => ({ versions: [], error: e.message }))));
      if (S.mc !== want) return;
      const by = {};
      all.forEach((t, i) => { by[t] = res[i].error ? { unknown: true, error: res[i].error } : { ok: res[i].versions.includes(want) }; });
      S.support = { mc: want, loading: false, by };
    }
    // 拿不到列表（没网、接口变了）当能用：开始建的时候再说清楚
    const hasType = (t) => !S.support || S.support.loading || !S.support.by[t] || S.support.by[t].unknown || S.support.by[t].ok;
    const playOk = (k) => [...PLAYS[k].types, ...(EXTENDED_PLAYS[k] || [])].some(hasType);

    // ── ③ 玩法 ──
    function stepPlay() {
      const draw = (force) => {
        if (!force && stepKey !== 'play') return; // 查完回来时已经换到别的步了
        const loading = S.support && S.support.loading;
        if (S.play && !loading && !playOk(S.play)) S.play = '';
        paint('play', scratchSteps(), 2, h('div',
          lead('想怎么玩？', `Minecraft ${S.mc}${loading ? ' · 正在查这个版本有哪些服务端…' : ''}`),
          h('div.choices.srv-wz-play', Object.entries(PLAYS).map(([k, p]) => {
            const ok = playOk(k);
            return A.choice({ layout: 'tile', img: A.blockImage(p.img, 96), title: p.title, desc: p.desc, on: S.play === k, disabled: !ok,
              badge: !ok ? h('span.badge', `没有 ${S.mc}`) : k === 'both' ? h('span.badge.warn', '不稳定') : null,
              onClick: () => { if (S.play !== k) { S.play = k; S.typePicked = false; } draw(); } });
          })),
          !loading && !Object.keys(PLAYS).some(playOk) ? A.alert({ level: 'warn', className: 'srv-wz-gap', text: `Minecraft ${S.mc} 现在还没有能自动下载的服务端。换一个版本试试。` }) : null),
        [cancel, back(stepVersion), next(() => {
          if (!S.play) { A.toast({ level: 'warn', text: '先选一种玩法' }); return; }
          if (S.play === 'vanilla' && !needVanillaStep()) { S.type = 'vanilla'; stepFinal(); } else stepType();
        })]);
      };
      draw(true);
      if (!S.support || S.support.mc !== S.mc) loadSupport().then(() => draw());
    }

    // ── ④ 推荐的服务端 ──
    function stepType() {
      const list = PLAYS[S.play].types;
      const extList = EXTENDED_PLAYS[S.play] || [];
      const combined = [...list, ...extList];
      if (!combined.includes(S.type) || !hasType(S.type)) S.type = combined.find(hasType) || '';
      const noVer = (t) => (hasType(t) ? null : h('span.badge', `没有 ${S.mc}`));
      let content;
      if (S.play === 'mod') {
        const rec = recLoaders(S.mc, S.recVersions);
        if (!S.typePicked) S.type = list.filter(hasType).sort((a, b) => (rec.indexOf(a) + 1 || 9) - (rec.indexOf(b) + 1 || 9))[0] || S.type;
        content = h('div',
          lead('推荐的 Mod 服务端', '选和朋友的游戏配置一样的加载器'),
          h('div.lcards.srv-wz-loaders', list.map((l) => {
            const ok = hasType(l);
            return h('button', { type: 'button', class: `lcard ${S.type === l ? 'on' : ''} ${ok ? '' : 'unavailable'}`, disabled: !ok, 'aria-pressed': String(S.type === l), onclick: () => { S.type = l; S.typePicked = true; stepType(); } },
              h('img', { src: A.blockImage(l, 64), alt: '' }),
              h('div', { style: { flex: 1, minWidth: 0 } },
                h('div.row.gap-s', h('b', T(l)), !ok ? noVer(l) : rec[0] === l ? A.recBadge(`Minecraft ${S.mc} 上这个加载器的 Mod 最多、最常用`) : rec.includes(l) ? h('span.badge', '常用') : null),
                h('div.lc-desc', LOADER_DESC[l])));
          })),
          A.alert({ level: 'info', compact: true, className: 'srv-wz-gap', title: '下一步到 Mod 配置器里挑 Mod', text: '按玩法挑一套 Mod（只要一个空的 Mod 服就点「全部自己挑」、什么都不加），最后一步建好服务端。想自己也玩，在配置器第一步选「两个都建」：你和朋友用同一套 Mod。' }),
          A.noSponsor('推荐的加载器'));
      } else {
        const both = S.play === 'both';
        const firstOk = list.find((t) => t !== 'custom' && hasType(t));
        content = h('div',
          lead(both ? '推荐的混合端' : S.play === 'vanilla' ? '原版服务端' : '推荐的插件服务端', both ? 'Mod 和插件一起用' : S.play === 'vanilla' ? `Mojang 已经不提供 ${S.mc} 的原版服务端了` : '装的插件一样，选不好就用推荐的'),
          h('div.choices.srv-wz-2', list.map((t) => A.choice({
            iconName: SCRATCH[t].ico, title: T(t), desc: SCRATCH[t].desc, on: S.type === t, disabled: !hasType(t) || (PUB && t === 'vanilla' && archiveVanilla(S.mc)),
            badge: noVer(t) || (t === firstOk ? A.recBadge(SCRATCH[t].why || '这个版本能用的里面最合适的') : types[t] && types[t].build ? h('span.badge', '要编译') : null),
            onClick: () => { S.type = t; S.hybridOk = false; stepType(); },
          }))),
          extSection(extList, (t) => { S.type = t; S.extOpen = true; S.hybridOk = false; stepType(); }),
          S.type === 'custom' ? jarField() : null,
          types[S.type] && types[S.type].build ? A.alert({ level: 'info', compact: true, className: 'srv-wz-gap', title: '要在你电脑上编译', text: '2014 年以后水桶服没有现成的下载：开始建时会下载官方的 BuildTools 和要用的工具，在这台电脑上编出来，几分钟到十几分钟，占 1 GB 左右（编完会清掉）。' }) : null,
          both ? hybridWarn() : null,
          A.noSponsor('推荐的服务端'));
      }
      paint('type', scratchSteps(), 3, content, [cancel, back(stepPlay), S.play === 'mod' ? { label: '去挑 Mod', kind: 'primary', icon: 'sparkles', onClick: () => {
        if (!S.type) { A.toast({ level: 'warn', text: '先选一个加载器' }); return false; }
        // 带着版本和加载器进 Mod 配置器，预选「只建服务端」
        const preset = { target: 'server', mc: S.mc, loader: S.type, name: uniqueName(`${T(S.type)}-${S.mc}`), styles: [] };
        setTimeout(() => A.go('planner', { fresh: true, preset }), 50);
        return true;
      } } : next(() => {
        if (!S.type) { A.toast({ level: 'warn', text: '先选一个服务端' }); return; }
        if (types[S.type].hybrid && !S.hybridOk) { A.toast({ level: 'warn', text: '混合端不稳定：要先勾选「我知道它不稳定，仍然要用」' }); return; }
        if (canPlug()) stepPlugins(); else stepFinal();
      })]);
    }

    // ── 插件（插件服、混合端）：按功能挑推荐的插件，也能搜 ──
    function stepPlugins() {
      S.skipPlugins = false;
      const steps = S.how === 'profile' ? profileSteps() : scratchSteps();
      const ctl = A.serverPlugins.step({ mc: S.mc, type: S.type, offline: offlineServer(), state: S.plug, typeName: T(S.type), test: pre.testPlugins });
      const prev = () => (S.how === 'profile' ? drawProfile(true) : stepType());
      const last = S.how === 'profile';
      paint('plugins', steps, steps.indexOf('插件'), ctl.el, [cancel, back(prev),
        { label: '跳过，不装插件', onClick: () => { S.skipPlugins = true; if (last) return createAction().onClick(); stepFinal(); return false; } },
        last ? createAction() : next(() => stepFinal())]);
    }

    // ── ⑤ 名字和内存 ──
    function stepFinal() {
      refreshName();
      const steps = scratchSteps();
      paint('final', steps, steps.length - 1, h('div',
        h('div.plan-summary.srv-wz-sum',
          h('div.ps-main', h('div.ps-title', { 'data-no-tr': '' }, S.name || '服务端'), h('div.faint.p2p-small', `Minecraft ${S.mc} · ${T(S.type)} ${PLAY_NAME[S.play] || ''}`)),
          h('div.ps-stats',
            h('div.ps-stat', h('b', S.mc), h('span', '游戏版本')),
            h('div.ps-stat', h('b', T(S.type)), h('span', '服务端')),
            h('div.ps-stat', h('b', types[S.type] && types[S.type].plugins ? '能' : '不能'), h('span', '装插件')),
            h('div.ps-stat', h('b', types[S.type] && types[S.type].mods ? '能' : '不能'), h('span', '装 Mod')),
            canPlug() ? h('div.ps-stat', h('b', String(pluginPicks().length)), h('span', '个插件')) : null)),
        S.type === 'vanilla' && archiveVanilla(S.mc) && !PUB ? A.alert({ level: 'info', compact: true, text: `Mojang 已经不提供 ${S.mc} 的原版服务端了：会从 BetaCraft 的服务端存档下载（第三方存档的副本，不是官方发布）` }) : null,
        h('div.grid.cols-2', nameField(), memBlock()),
        h('div.grid.cols-2', ownerField()),
        startRow(),
        h('div.faint.p2p-small', '要下载服务端程序（几十 MB；Forge / NeoForge 还要下载不少库，可能要几分钟），进度在任务中心。')),
      [cancel, back(() => (S.play === 'vanilla' && !needVanillaStep() ? stepPlay() : canPlug() ? stepPlugins() : stepType())), createAction()]);
      refreshMem();
    }

    const pluginPicks = () => (S.skipPlugins ? [] : A.serverPlugins.picks(S.plug));

    // ── 开始建 ──
    function createAction() {
      return { label: '开始建', kind: 'primary', icon: 'server', onClick: async () => {
        const type = S.type;
        const mc = S.mc;
        if (!type) { A.toast({ level: 'warn', text: '先选服务端类型' }); return false; }
        if (types[type].hybrid && !S.hybridOk) { A.toast({ level: 'warn', text: '混合端不稳定：要先勾选「我知道它不稳定，仍然要用」' }); return false; }
        if (!/^\d+\.\d+/.test(mc) && !/^\d{2}w\d{2}[a-z]$/.test(mc)) { A.toast({ level: 'warn', text: '游戏版本写得不对' }); return false; }
        const name = S.name.trim() || uniqueName(`${T(type)}-${mc}`);
        if (/[!+]/.test(name)) { A.toast({ level: 'warn', text: '服务端名字不能包含 ! 或 +' }); return false; }
        if (type === 'custom' && !S.jarPath) { A.toast({ level: 'warn', text: '先选服务端的 jar 文件' }); return false; }
        if (types[type].build && !(await A.confirm(`要在你电脑上编译 ${T(type)} ${mc}：会下载官方的 BuildTools 和要用的工具，几分钟到十几分钟，占 1 GB 左右（编完会清掉）。\n\n编译时可以做别的事，进度在任务中心。`, { okText: '开始编译' }))) return false;
        if (S.owner && !/^[A-Za-z0-9_]{1,16}$/.test(S.owner)) { A.toast({ level: 'warn', text: '服主的玩家名只能是 1~16 个字母、数字、下划线' }); return false; }
        const opts = { name, type, mc, memory: S.memory, world: S.how === 'profile' ? S.world : '', owner: S.owner, jarPath: type === 'custom' ? S.jarPath : '' };
        if (canPlug()) opts.plugins = pluginPicks();
        if (types[type] && types[type].mods && !types[type].plugins && A.serverPlugins) {
          const mp = A.serverPlugins.picks(S.modPlug);
          if (mp.length) { opts.modPlugins = mp; opts.syncModPluginsToProfile = true; }
        }
        if (S.how === 'profile' && S.check && S.check.mods) opts.modChoices = Object.fromEntries(S.check.mods.map((x) => [x.key, !!x.include]));
        const v = infoOf();
        if (S.how === 'profile') {
          opts.fromProfile = S.profile;
          if (v && v.loader && v.loader.type && ['fabric', 'quilt', 'forge', 'neoforge'].includes(type)) opts.loader = v.loader.version;
          if (type === 'arclight' && v && v.loader) opts.loaderType = v.loader.type;
        } else if (['fabric', 'quilt', 'forge', 'neoforge'].includes(type)) {
          try {
            const list = await api('loaders:list', type, mc);
            const best = (list || []).find((x) => x.stable) || (list || [])[0];
            if (!best) throw new Error(`${T(type)} 没有 ${mc} 的版本`);
            opts.loader = best.version || best.id;
          } catch (e) { A.errorToast('查加载器版本失败', e); return false; }
        }
        try {
          await api('servers:create', opts);
          if (S.startAfter) A.serverUi.startWhenReady(opts.name);
          A.toast({ level: 'info', text: S.startAfter ? '正在建服务端，建好后会请你同意 EULA，然后直接开服' : '正在建服务端，进度在任务中心', duration: 3500 });
          return true;
        } catch (e) { A.errorToast('新建失败', e); return false; }
      } };
    }

    if (pre.profile) syncFromProfile(true);
    else stepHow();
    return m;
  }

  /**
   * 新建游戏配置最后一步的「同时建一个服务端」。kindOf() 返回 'vanilla'（纯净版、纯净版+）或配置的加载器（fabric / forge…），返回 null 时不显示。
   * 纯净版、纯净版+：原版（默认）、Paper、Purpur，不给 Mod 服；装了 Mod 的：和配置一样的 Mod 服（默认）、插件服和原版（会丢掉 Mod）、混合端。
   * mcOf()：游戏版本。太老的版本自动建不了的类型不给：1.7.10 以前没有插件服和 Forge 服；Alpha / Classic 没有服务端；
   * 公开版里 1.2.5 以前的原版也没有（Mojang 不再提供）。一个都没有时不给勾，说明以后可以用「自己的 jar」建
   * get() → null（没勾）或 { type }
   */
  function serverBlock(kindOf, { mcOf } = {}) {
    let on = false;
    let type = '';
    const el = h('div.srv-block');
    const NAMES = { vanilla: '原版服务端', paper: 'Paper 插件服', purpur: 'Purpur 插件服', arclight: '混合端 Arclight', mohist: '混合端 Mohist' };
    const options = (k) => (['fabric', 'quilt', 'forge', 'neoforge'].includes(k)
      ? [[k, `Mod 服（${(A.LOADERS[k] || {}).name || k}）`, '和这个配置一样的 Mod（只装在客户端的不放）', 'rec'], ['paper', NAMES.paper, '不带 Mod，可以装插件'], ['purpur', NAMES.purpur, '不带 Mod，比 Paper 多些可调的玩法'], ['vanilla', NAMES.vanilla, '不带 Mod'],
        ...(k === 'quilt' ? [] : [['arclight', NAMES.arclight, 'Mod + 插件，不稳定', 'warn']]), ...(k === 'forge' ? [['mohist', NAMES.mohist, 'Mod + 插件，不稳定', 'warn']] : [])]
      : [['vanilla', NAMES.vanilla, '和这个配置一样的原版', 'def'], ['paper', NAMES.paper, '原版玩法 + 插件（领地、经济、传送……）'], ['purpur', NAMES.purpur, '比 Paper 多些可调的玩法']]);
    const PUB = state.info && state.info.edition === 'public';
    const fits = (mc) => {
      if (!mc) return () => true;
      if (/^(a|c|rd-|inf|in-)/.test(mc)) return () => false;
      const old = /^b/.test(mc) || (/^\d/.test(mc) && cmpMc(mc, '1.7.10') < 0);
      const oldForge = /^b/.test(mc) || (/^\d/.test(mc) && cmpMc(mc, '1.6.1') < 0);
      return (t) => (t === 'vanilla' ? !(PUB && archiveVanilla(mc)) : t === 'forge' ? !oldForge : !old);
    };
    const draw = () => {
      const k = kindOf();
      if (!k) { A.mount(el); el.hidden = true; return; }
      el.hidden = false;
      const mc = mcOf ? mcOf() : '';
      const opts = options(k).filter((o) => fits(mc)(o[0]));
      if (!opts.length) {
        on = false;
        A.mount(el, h('div.row.srv-block-head', icon('info', 16), h('div', { style: { flex: 1, minWidth: 0 } }, h('b', '同时建一个服务端'),
          h('div.faint.p2p-small', `Minecraft ${mc} 没有能自动下载的服务端。以后想开服，可以在「服务端」页新建，选「自己的 jar」`))));
        return;
      }
      if (!opts.some((o) => o[0] === type)) type = opts[0][0];
      const mod = opts[0][0] !== 'vanilla';
      A.mount(el,
        h('label.row.srv-block-head',
          h('input', { type: 'checkbox', checked: on, 'aria-label': '同时建一个服务端', onchange: (e) => { on = e.target.checked; draw(); } }),
          h('div', { style: { flex: 1, minWidth: 0 } }, h('b', '同时建一个服务端'), h('div.faint.p2p-small', '和朋友一起玩：配置装好后接着把服务端也建好，在侧边栏「服务端」里开服（可以以后再建）'))),
        on ? h('div.choices.srv-block-types', opts.map(([id, title, desc, b]) => A.choice({ title, desc, on: type === id, onClick: () => { type = id; draw(); },
          badge: b === 'rec' ? h('span.badge.accent', '推荐') : b === 'def' ? h('span.badge', '默认') : b === 'warn' ? h('span.badge.warn', '不稳定') : null }))) : null,
        on && mod && ['paper', 'purpur', 'vanilla'].includes(type) ? A.alert({ level: 'warn', compact: true, className: 'srv-wz-gap', text: '这种服务端里不会有这个配置的 Mod：你和朋友进服时要用原版或者只装了客户端 Mod（小地图、光影这类）的配置。游戏配置里的 Mod 不会动。' }) : null,
        on && ['arclight', 'mohist'].includes(type) ? A.alert({ level: 'warn', compact: true, className: 'srv-wz-gap', text: 'Mod + 插件混合端非常不稳定，要自己调试，不适合新手。只想和朋友一起玩 Mod，选第一个就行。' }) : null);
    };
    draw();
    return { el, refresh: draw, get: () => (on && kindOf() && options(kindOf()).filter((o) => fits(mcOf ? mcOf() : '')(o[0])).some((o) => o[0] === type) ? { type } : null) };
  }

  A.serverWizard = { open, memoryField, memHolder, typeDesc, serverBlock, PLAYS };
})();
