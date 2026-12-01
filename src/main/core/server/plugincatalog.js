'use strict';
/**
 * 插件服常用插件的中文资料（新建服务端「选插件」这一步、插件页签的中文名都用它）。跟启动器一起装，断网也能显示。
 * 每一项：
 *   id    自己的编号（Modrinth 的 slug 优先）
 *   zh    中文名；name 英文名（插件自己叫的）
 *   cat   分类（CATS 的 id）
 *   desc  一句话说明：能做什么（给新手看）
 *   why   为什么推荐（「推荐」标签停上去显示；没收赞助）
 *   src   去哪下：modrinth（slug）、hangar（作者/项目）、spigot（SpigotMC 资源编号）。按这个顺序找第一个有这个版本的
 *   on    分类选上时默认勾上
 *   lib   前置插件（别的插件要它才能用）；needs：要一起装的；conflicts：不能一起装的
 *   mcmod MC 百科上有（同时也是 Mod 的那些），有就显示「百科」
 *   offline  离线服（不做正版验证）才默认勾
 */
const CATS = [
  { id: 'base', ico: 'shield', name: '基础管理', desc: '权限分组、/home /tpa /spawn 这些常用命令' },
  { id: 'grief', ico: 'history', name: '防熊、防作弊和回档', desc: '记下谁动了哪个方块，被炸了能一键恢复；挡住飞行、透视之类的作弊' },
  { id: 'claim', ico: 'lock', name: '领地保护', desc: '圈一块地，别人拆不了你的房子' },
  { id: 'eco', ico: 'star', name: '经济和商店', desc: '金币、箱子商店、工作赚钱' },
  { id: 'build', ico: 'wrench', name: '建筑工具', desc: '创世神：大范围复制、粘贴、填充' },
  { id: 'worlds', ico: 'globe', name: '多个世界', desc: '资源世界、创造世界分开' },
  { id: 'join', ico: 'monitor', name: '更多人能进来', desc: '手机、主机（基岩版）和别的游戏版本的朋友也能加入' },
  { id: 'login', ico: 'user', name: '离线服登录和皮肤', desc: '离线服要的：进服先输密码，别人冒充不了你的名字；显示皮肤' },
  { id: 'perf', ico: 'zap', name: '性能和预生成', desc: '提前生成地图、限制世界大小，跑图不卡' },
  { id: 'fun', ico: 'sparkles', name: '好玩的', desc: '网页地图、语音聊天、死亡墓碑、悬浮字' },
];

const SLOTS = {
  perm: { name: '权限管理', requiredCat: 'base' },
  core: { name: '基础指令集', requiredCat: 'base' },
  claim: { name: '领地保护', requiredCat: 'claim' },
  build: { name: '建筑工具', requiredCat: 'build' },
  map: { name: '网页地图', requiredCat: 'fun' },
};

const PLUGINS = [
  // 基础管理
  { id: 'luckperms', zh: '权限管理（LuckPerms）', name: 'LuckPerms', cat: 'base', slot: 'perm', on: true, mcmod: true,
    desc: '主流权限插件：给玩家分组、设命令权限、支持网页编辑器与 SQLite/MySQL',
    why: '权限插件里用的人最多、还在更新；启动器的「权限」页签支持直接可视化设置', src: { modrinth: 'luckperms', spigot: 28140 } },
  { id: 'groupmanager', zh: '权限管理（GroupManager）', name: 'GroupManager', cat: 'base', slot: 'perm', conflicts: ['luckperms', 'permissionsex'],
    desc: '经典轻量的分世界权限插件：配置简单，老服主顺手；支持「权限」页签管理',
    why: '经典的 YML 权限插件，不折腾数据库时的轻量选择', src: { spigot: 38875 } },
  { id: 'permissionsex', zh: '权限管理（PermissionsEx）', name: 'PermissionsEx', cat: 'base', slot: 'perm', conflicts: ['luckperms', 'groupmanager'],
    desc: '老牌权限插件：按权限树与继承控制玩家指令与前缀，支持「权限」页签管理',
    why: '老版本与传统权限配置习惯的常用替代', src: { spigot: 108323 } },
  { id: 'essentialsx', zh: '基础命令合集', name: 'EssentialsX', cat: 'base', slot: 'core', on: true, conflicts: ['huskhomes', 'sunlight'],
    desc: '/home、/tpa、/spawn、/msg、/warp、/kit 等 100 多个常用命令',
    why: '最常用的基础命令插件，教程最多', src: { modrinth: 'essentialsx', hangar: 'EssentialsX/Essentials', spigot: 9089 }, asset: '^EssentialsX-[\\d.]+\\.jar$' },
  { id: 'essentialsx-spawn', zh: '出生点', name: 'EssentialsX Spawn', cat: 'base', on: true, needs: ['essentialsx'],
    desc: '设一个出生点（/setspawn），新玩家和死亡后都回到这里',
    why: 'EssentialsX 自带的扩展，和它一起装', src: { modrinth: 'essentialsx-spawn', hangar: 'EssentialsX/Essentials' }, asset: '^EssentialsXSpawn-[\\d.]+\\.jar$' },
  { id: 'huskhomes', zh: '家和传送', name: 'HuskHomes', cat: 'base', slot: 'core', conflicts: ['essentialsx', 'sunlight'],
    desc: '/home、/tpa、/warp：只想要传送、不想装 EssentialsX 时用',
    why: '轻量的传送插件，还在更新', src: { modrinth: 'huskhomes' } },
  { id: 'sunlight', zh: '综合基础插件（SunLight）', name: 'SunLight', cat: 'base', slot: 'core', conflicts: ['essentialsx', 'huskhomes'],
    desc: '带可视化菜单的家、传送、礼包、经济、计分板合集，EssentialsX 的轻量替代',
    why: '全中文友好的现代化综合基础插件', src: { spigot: 67733 } },
  { id: 'openinv', zh: '查看背包', name: 'OpenInv', cat: 'base',
    desc: '管理员能打开别人（离线的也行）的背包和末影箱',
    why: '查东西、帮玩家找回物品时常用', src: { modrinth: 'openinv' } },

  // 防熊、防作弊和回档
  { id: 'coreprotect', zh: '方块记录和回档', name: 'CoreProtect', cat: 'grief', on: true,
    desc: '查谁放了 / 拆了哪个方块、开了哪个箱子，一键回滚',
    why: '防熊插件里用的人最多，回档又快又准', src: { modrinth: 'coreprotect' } },
  { id: 'grimac', zh: '反作弊', name: 'GrimAC', cat: 'grief',
    desc: '挡住飞行、加速、杀戮光环之类的作弊客户端',
    why: '免费的反作弊里检测得准、误判少、还在更新', src: { modrinth: 'grimac' } },

  // 领地保护
  { id: 'griefprevention', zh: '领地（金铲子圈地）', name: 'GriefPrevention', cat: 'claim', slot: 'claim', on: true, conflicts: ['towny', 'residence'],
    desc: '拿金铲子圈一块地，别人拆不了、拿不走；新手不用学命令',
    why: '最容易上手的领地插件，生存服最常见', src: { modrinth: 'griefprevention' } },
  { id: 'towny', zh: '城镇', name: 'Towny', cat: 'claim', slot: 'claim', conflicts: ['griefprevention', 'residence'],
    desc: '玩家建城镇、国家，一起圈地、收税',
    why: '城镇玩法里最老牌、还在更新', src: { modrinth: 'towny' } },
  { id: 'residence', zh: '传统领地（Residence）', name: 'Residence', cat: 'claim', slot: 'claim', conflicts: ['griefprevention', 'towny'],
    desc: '国内老牌木锄圈地领地插件，支持细粒度权限标志（需前往作者发布页下载）',
    why: '老服玩家熟悉的木锄领地体系', src: { spigot: 11480 } },
  { id: 'worldguard', zh: '区域保护', name: 'WorldGuard', cat: 'claim', needs: ['worldedit'],
    desc: '管理员给一片区域设规则：禁止 PVP、禁止破坏、禁止刷怪（要先装创世神）',
    why: '保护主城、出生点用的人最多', src: { modrinth: 'worldguard' } },

  // 经济和商店
  { id: 'vaultunlocked', zh: '经济接口（前置）', name: 'VaultUnlocked', cat: 'eco', lib: true,
    desc: '经济、权限插件之间互通用的前置插件，很多插件要它',
    why: 'Vault 的接班人，支持新版本', src: { modrinth: 'vaultunlocked', spigot: 34315 } },
  { id: 'quickshop-hikari', zh: '箱子商店', name: 'QuickShop-Hikari', cat: 'eco', on: true, needs: ['vaultunlocked'],
    desc: '对着箱子开店，玩家之间买卖东西（钱用 EssentialsX 的经济）',
    why: '箱子商店里还在更新、支持的新版本最多', src: { modrinth: 'quickshop-hikari' } },
  { id: 'jobs-reborn', zh: '工作赚钱', name: 'Jobs Reborn', cat: 'eco', needs: ['vaultunlocked'],
    desc: '挖矿、种地、砍树都能赚钱，选一份工作升级',
    why: '工作插件里用的人最多', src: { spigot: 4216 } },

  // 建筑工具
  { id: 'worldedit', zh: '创世神', name: 'WorldEdit', cat: 'build', slot: 'build', on: true, mcmod: true, conflicts: ['fastasyncworldedit'],
    desc: '大范围选区、复制粘贴、填充替换',
    why: '建筑插件的标配，教程最多', src: { modrinth: 'worldedit' } },
  { id: 'fastasyncworldedit', zh: '快速创世神', name: 'FastAsyncWorldEdit', cat: 'build', slot: 'build', conflicts: ['worldedit'],
    desc: '更快的创世神，改很大一片也不卡服（和 WorldEdit 二选一）',
    why: '大工程比 WorldEdit 快很多，命令一样', src: { modrinth: 'fastasyncworldedit' } },

  // 多个世界
  { id: 'multiverse-core', zh: '多世界', name: 'Multiverse-Core', cat: 'worlds', on: true,
    desc: '建资源世界、创造世界，/mv tp 来回传送',
    why: '多世界插件里用的人最多', src: { modrinth: 'multiverse-core' } },
  { id: 'multiverse-portals', zh: '多世界传送门', name: 'Multiverse-Portals', cat: 'worlds', needs: ['multiverse-core'],
    desc: '做一个传送门，走进去就到另一个世界',
    why: 'Multiverse 自己的扩展', src: { modrinth: 'multiverse-portals' } },
  { id: 'multiverse-inventories', zh: '多世界分开背包', name: 'Multiverse-Inventories', cat: 'worlds', needs: ['multiverse-core'],
    desc: '每个世界用自己的背包，创造世界的东西带不回生存',
    why: 'Multiverse 自己的扩展', src: { modrinth: 'multiverse-inventories' } },

  // 更多人能进来
  { id: 'geyser', zh: '基岩版互通', name: 'Geyser', cat: 'join', on: true,
    desc: '手机、主机、Win10 版（基岩版）的朋友也能进来',
    why: 'Java 版和基岩版互通只有它最成熟，官方一直在更新', src: { modrinth: 'geyser', hangar: 'GeyserMC/Geyser' } },
  { id: 'floodgate', zh: '基岩版免 Java 正版', name: 'Floodgate', cat: 'join', on: true, needs: ['geyser'],
    desc: '基岩版玩家不用 Java 版正版账户就能进（和 Geyser 一起用）',
    why: 'Geyser 官方的配套插件', src: { hangar: 'GeyserMC/Floodgate' } },
  { id: 'viaversion', zh: '新版本也能进', name: 'ViaVersion', cat: 'join', on: true,
    desc: '用比服务端新的游戏版本也能进来',
    why: '跨版本进服的标配，一直跟着新版本更新', src: { modrinth: 'viaversion', hangar: 'ViaVersion/ViaVersion' } },
  { id: 'viabackwards', zh: '老版本也能进', name: 'ViaBackwards', cat: 'join', needs: ['viaversion'],
    desc: '用比服务端老的游戏版本也能进来（要和 ViaVersion 一起装）',
    why: 'ViaVersion 官方的配套插件', src: { modrinth: 'viabackwards', hangar: 'ViaVersion/ViaBackwards' } },

  // 离线服登录和皮肤
  { id: 'authmereloaded', zh: '登录密码', name: 'AuthMeReloaded', cat: 'login', on: true, offline: true,
    desc: '离线服必装：第一次进来设密码，以后输对密码才能动，别人冒充不了你的名字',
    why: '离线服登录插件里用的人最多', src: { modrinth: 'authmereloaded' } },
  { id: 'skinsrestorer', zh: '离线皮肤', name: 'SkinsRestorer', cat: 'login', on: true, offline: true,
    desc: '离线服也能显示皮肤，/skin 换成任何正版玩家的皮肤',
    why: '离线服显示皮肤用的人最多', src: { modrinth: 'skinsrestorer' } },

  // 性能和预生成
  { id: 'chunky', zh: '预生成地图', name: 'Chunky', cat: 'perf', on: true, mcmod: true,
    desc: '提前把一片地图生成好，跑图时不卡',
    why: '预生成插件里最快、最常用', src: { modrinth: 'chunky', spigot: 81534 } },
  { id: 'chunkyborder', zh: '世界边界', name: 'ChunkyBorder', cat: 'perf', needs: ['chunky'],
    desc: '给世界设一个边界，地图不会无限变大',
    why: 'Chunky 官方的配套插件', src: { modrinth: 'chunkyborder' } },
  { id: 'spark', zh: '性能分析（spark）', name: 'spark', cat: 'perf', mcmod: true,
    desc: '排查服务端卡顿元凶、CPU 占用与内存泄漏的诊断工具',
    why: '开服查 TPS 掉帧原因必备工具', src: { modrinth: 'spark' } },

  // 好玩的
  { id: 'bluemap', zh: '网页 3D 地图（BlueMap）', name: 'BlueMap', cat: 'fun', slot: 'map', mcmod: true, conflicts: ['dynmap', 'squaremap', 'pl3xmap'],
    desc: '在浏览器里看整个世界的 3D 立体地图',
    why: '网页地图里 3D 效果最好、还在更新', src: { modrinth: 'bluemap' } },
  { id: 'squaremap', zh: '轻量网页地图（squaremap）', name: 'squaremap', cat: 'fun', slot: 'map', conflicts: ['bluemap', 'dynmap', 'pl3xmap'],
    desc: '占用极低的服务端网页 2D 俯视地图，支持区块裁剪与玩家定位',
    why: '轻量不卡服的现代网页地图', src: { modrinth: 'squaremap' } },
  { id: 'dynmap', zh: '经典卫星图（Dynmap）', name: 'Dynmap', cat: 'fun', slot: 'map', mcmod: true, conflicts: ['bluemap', 'squaremap', 'pl3xmap'],
    desc: '老牌实时网页地图插件，支持 2D / 等轴测视角与大量领地拓展联动',
    why: '最经典、支持扩展最多的网页地图', src: { modrinth: 'dynmap' } },
  { id: 'pl3xmap', zh: '极速网页地图（Pl3xMap）', name: 'Pl3xMap', cat: 'fun', slot: 'map', conflicts: ['bluemap', 'squaremap', 'dynmap'],
    desc: '轻量快速的 2D 网页地图，内置多世界切换与极简界面',
    why: '配置简单、渲染快', src: { modrinth: 'pl3xmap' } },
  { id: 'simple-voice-chat', zh: '语音聊天', name: 'Simple Voice Chat', cat: 'fun', mcmod: true,
    desc: '游戏里按键说话，离得近才听得见（朋友的游戏里也要装同名 Mod）',
    why: '下载最多的语音插件', src: { modrinth: 'simple-voice-chat' } },
  { id: 'axgraves', zh: '死亡墓碑', name: 'AxGraves', cat: 'fun',
    desc: '死后东西放进墓碑，跑回去就能拿，不会掉一地消失',
    why: '墓碑插件里还在更新、支持的新版本最多', src: { modrinth: 'axgraves' } },
  { id: 'decentholograms', zh: '悬浮字', name: 'DecentHolograms', cat: 'fun',
    desc: '在空中放几行字（主城欢迎词、规则牌）',
    why: '悬浮字插件里用的人最多、还在更新', src: { modrinth: 'decentholograms' } },
  { id: 'tab-was-taken', zh: 'Tab 列表美化', name: 'TAB', cat: 'fun',
    desc: '按 Tab 时的玩家列表加上头衔、颜色、延迟',
    why: '用的人最多的 Tab 列表插件', src: { modrinth: 'tab-was-taken' } },
];

/**
 * 常见互斥 / 功能重叠插件组：向导选插件（包含搜出来的插件）和服务端一键排查共用这一份规则。
 * names 使用归一化后的名字（小写、去掉符号和空格）来匹配
 */
const CONFLICT_GROUPS = [
  { severity: 'crit', names: ['worldedit', 'fastasyncworldedit', 'fawe'], reason: '创世神与快速创世神不能同时装，二选一' },
  { severity: 'crit', names: ['luckperms', 'groupmanager', 'permissionsex', 'pex', 'ultrapermissions', 'bpermissions'], reason: '不要同时装多个权限插件，权限会互相冲突' },
  { severity: 'crit', names: ['essentialsx', 'essentials', 'cmi', 'sunlight'], reason: '基础命令合集功能重叠，命令和经济系统会冲突' },
  { severity: 'crit', names: ['essentialsx', 'essentials', 'huskhomes'], reason: '和基础命令合集的 /home、/tpa 等传送命令重复，只留一个' },
  { severity: 'crit', names: ['authme', 'authmereloaded', 'nlogin', 'loginsecurity', 'fastlogin'], reason: '不要同时装多个登录验证插件，会导致进服验证冲突' },
  { severity: 'crit', names: ['vault', 'vaultunlocked'], reason: 'Vault 与 VaultUnlocked 提供同一个经济接口，不要同时装' },
  { severity: 'warn', names: ['griefprevention', 'residence', 'lands', 'towny', 'claimchunk', 'griefdefender'], reason: '同时装多个领地插件容易抢占圈地工具和保护范围，建议只留一个' },
  { severity: 'warn', names: ['bluemap', 'dynmap', 'squaremap', 'pl3xmap'], reason: '同时装多个网页地图插件会占用大量硬盘和 CPU，建议只留一个' },
  { severity: 'warn', names: ['quickshop', 'quickshophikari', 'chestshop', 'shopkeepers'], reason: '同类商店插件功能重叠，建议确认是否需要同时使用' },
];

/** 兼容替代插件：例如装了 VaultUnlocked 就能满足依赖 Vault 的插件 */
const KNOWN_PROVIDES = {
  vaultunlocked: ['vault'],
  fastasyncworldedit: ['worldedit'],
  essentialsx: ['essentials'],
  authmereloaded: ['authme'],
};

module.exports = { CATS, SLOTS, PLUGINS, CONFLICT_GROUPS, KNOWN_PROVIDES };
