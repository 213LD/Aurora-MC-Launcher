'use strict';
/**
 * 常用命令的中文说明（服务端「权限」页签、控制台常用命令用）。跟启动器一起装，断网也能看。
 * 每条：cmd 怎么打（<必填> [可选]）、zh 中文名、desc 一句话说明、ex 例子、node 权限节点、level 建议给哪一级：
 *   player 玩家 / helper 协管 / admin 管理员 / owner 服主（只给自己）
 * 插件按 plugin.yml 里的 name 对上（不分大小写，去掉空格和符号）；原版命令在 Paper 一类的服务端上的权限节点是 minecraft.command.<名字>
 * 权限节点：CoreProtect、GriefPrevention、AuthMe、Chunky、QuickShop 按它们 plugin.yml 里写的核对过；LuckPerms、WorldEdit、WorldGuard、
 * Multiverse、SkinsRestorer、HuskHomes 的权限在代码里注册（plugin.yml 里没有），照它们的文档写
 */
const LEVELS = [
  { id: 'player', name: '玩家', desc: '所有人都有' },
  { id: 'helper', name: '协管', desc: '帮忙管理、处理纠纷的朋友' },
  { id: 'admin', name: '管理员', desc: '能改世界、封人' },
  { id: 'owner', name: '服主', desc: '只给自己：关服、改权限' },
];

const C = (cmd, zh, desc, node, level, ex) => ({ cmd, zh, desc, node, level, ex: ex || '' });

const LIB = {
  minecraft: { zh: '原版命令', cmds: [
    C('/list', '在线玩家', '看现在谁在线', 'minecraft.command.list', 'player'),
    C('/msg <玩家> <话>', '私聊', '悄悄话，只有对方看得到', 'minecraft.command.msg', 'player', '/msg Steve 来我家'),
    C('/me <动作>', '动作消息', '用第三人称说一句话', 'minecraft.command.me', 'player'),
    C('/tp <玩家> [目标]', '传送', '把人传到另一个人身边或某个坐标，不用对方同意', 'minecraft.command.teleport', 'helper', '/tp Steve Alex'),
    C('/gamemode <模式> [玩家]', '切游戏模式', '生存、创造、冒险、旁观之间切换', 'minecraft.command.gamemode', 'admin', '/gamemode creative Steve'),
    C('/give <玩家> <物品> [数量]', '给物品', '直接给玩家东西', 'minecraft.command.give', 'admin', '/give Steve diamond 64'),
    C('/time set <时间>', '改时间', '调成白天、晚上', 'minecraft.command.time', 'helper', '/time set day'),
    C('/weather <天气>', '改天气', '晴天、下雨、打雷', 'minecraft.command.weather', 'helper', '/weather clear'),
    C('/gamerule <规则> <值>', '改游戏规则', '死亡不掉落、火会不会蔓延……', 'minecraft.command.gamerule', 'admin', '/gamerule keepInventory true'),
    C('/difficulty <难度>', '改难度', '和平、简单、普通、困难', 'minecraft.command.difficulty', 'admin'),
    C('/kick <玩家> [原因]', '踢出', '把人踢下线，可以马上再进', 'minecraft.command.kick', 'helper'),
    C('/ban <玩家> [原因]', '封禁', '不让这个人再进来', 'minecraft.command.ban', 'admin'),
    C('/pardon <玩家>', '解封', '解除封禁', 'minecraft.command.pardon', 'admin'),
    C('/whitelist add <玩家>', '加白名单', '开了白名单时，只有名单上的人能进', 'minecraft.command.whitelist', 'admin'),
    C('/op <玩家>', '设管理员（OP）', '给最高权限，能用所有命令', 'minecraft.command.op', 'owner'),
    C('/deop <玩家>', '取消管理员', '收回 OP', 'minecraft.command.deop', 'owner'),
    C('/save-all', '立刻保存世界', '马上把世界存到硬盘', 'minecraft.command.save-all', 'admin'),
    C('/stop', '关服', '保存世界并关掉服务端', 'minecraft.command.stop', 'owner'),
  ] },

  luckperms: { zh: 'LuckPerms（权限管理）', cmds: [
    C('/lp user <玩家> parent set <组>', '把玩家分进组', '设玩家属于哪个权限组（启动器的「权限」页签就是用它）', 'luckperms.user.parent.set', 'owner', '/lp user Steve parent set helper'),
    C('/lp group <组> permission set <节点> true', '给组加权限', '让这个组能用某个命令', 'luckperms.group.permission.set', 'owner', '/lp group default permission set essentials.home true'),
    C('/lp creategroup <组>', '建权限组', '新建一个组', 'luckperms.creategroup', 'owner'),
    C('/lp user <玩家> info', '看玩家权限', '看这个人在哪些组、有哪些权限', 'luckperms.user.info', 'admin'),
    C('/lp editor', '网页编辑器', '打开一个网页改权限（要联网）', 'luckperms.editor', 'owner'),
  ] },

  essentials: { zh: 'EssentialsX（基础命令）', cmds: [
    C('/sethome [名字]', '设家', '把现在站的地方记成家', 'essentials.sethome', 'player', '/sethome 矿洞'),
    C('/home [名字]', '回家', '传送回你设的家', 'essentials.home', 'player', '/home 矿洞'),
    C('/delhome <名字>', '删家', '删掉一个家', 'essentials.delhome', 'player'),
    C('/spawn', '回出生点', '传送回服务器的出生点', 'essentials.spawn', 'player'),
    C('/tpa <玩家>', '请求传送', '请求传送到对方身边，对方同意才走', 'essentials.tpa', 'player', '/tpa Alex'),
    C('/tpaccept', '同意传送', '同意别人的传送请求', 'essentials.tpaccept', 'player'),
    C('/tpdeny', '拒绝传送', '拒绝别人的传送请求', 'essentials.tpdeny', 'player'),
    C('/back', '回到上一个位置', '传送回刚才的位置（死亡点也算）', 'essentials.back', 'player'),
    C('/warp <地点>', '去地标', '传送到管理员设的地标（主城、商店街……）', 'essentials.warps.*', 'player', '/warp 主城'),
    C('/setwarp <名字>', '设地标', '把现在的位置设成地标', 'essentials.setwarp', 'admin'),
    C('/msg <玩家> <话>', '私聊', '悄悄话（/r 回复）', 'essentials.msg', 'player'),
    C('/balance', '看余额', '看自己有多少钱', 'essentials.balance', 'player'),
    C('/pay <玩家> <钱>', '转账', '给别人转钱', 'essentials.pay', 'player', '/pay Alex 100'),
    C('/kit <名字>', '领礼包', '领管理员设好的物品礼包', 'essentials.kits.*', 'player'),
    C('/afk', '挂机', '告诉大家你在挂机', 'essentials.afk', 'player'),
    C('/fly [玩家]', '飞行', '生存模式也能飞', 'essentials.fly', 'helper'),
    C('/heal [玩家]', '回血', '血量回满', 'essentials.heal', 'helper'),
    C('/feed [玩家]', '吃饱', '饱食度回满', 'essentials.feed', 'helper'),
    C('/tphere <玩家>', '拉人过来', '把人传到你身边，不用对方同意', 'essentials.tphere', 'helper'),
    C('/invsee <玩家>', '看背包', '打开别人的背包', 'essentials.invsee', 'helper'),
    C('/mute <玩家> [时长]', '禁言', '让人一段时间不能说话', 'essentials.mute', 'helper', '/mute Griefer 10m'),
    C('/vanish', '隐身', '别人看不到你，在线列表里也没有', 'essentials.vanish', 'admin'),
    C('/god [玩家]', '无敌', '不会受伤', 'essentials.god', 'admin'),
    C('/eco give <玩家> <钱>', '发钱', '直接给玩家钱', 'essentials.eco', 'admin'),
    C('/setspawn', '设出生点', '把现在的位置设成出生点（要 EssentialsX Spawn）', 'essentials.setspawn', 'admin'),
  ] },

  coreprotect: { zh: 'CoreProtect（方块记录和回档）', cmds: [
    C('/co inspect', '查方块（侦探模式）', '开了以后点方块，看谁放的、谁拆的', 'coreprotect.inspect', 'helper'),
    C('/co lookup <条件>', '查记录', '按玩家、时间、范围查记录', 'coreprotect.lookup', 'helper', '/co lookup u:Griefer t:1h'),
    C('/co rollback <条件>', '回档', '把某个人、某段时间做的改动退回去', 'coreprotect.rollback', 'admin', '/co rollback u:Griefer t:1h r:50'),
    C('/co restore <条件>', '撤销回档', '回错了再恢复回来', 'coreprotect.restore', 'admin'),
    C('/co purge t:<时间>', '清旧记录', '删掉很久以前的记录，省硬盘', 'coreprotect.purge', 'owner', '/co purge t:30d'),
  ] },

  worldedit: { zh: 'WorldEdit（创世神）', cmds: [
    C('//wand', '拿选区斧', '拿一把木斧：左键点第一个角、右键点第二个角', 'worldedit.wand', 'admin'),
    C('//set <方块>', '填充', '把选区填满某种方块', 'worldedit.region.set', 'admin', '//set stone'),
    C('//replace <旧> <新>', '替换', '把选区里的一种方块换成另一种', 'worldedit.region.replace', 'admin', '//replace dirt grass_block'),
    C('//copy', '复制', '复制选区', 'worldedit.clipboard.copy', 'admin'),
    C('//paste', '粘贴', '在你站的地方粘贴', 'worldedit.clipboard.paste', 'admin'),
    C('//undo', '撤销', '撤销上一步', 'worldedit.history.undo', 'admin'),
  ] },

  griefprevention: { zh: 'GriefPrevention（领地）', cmds: [
    C('（金铲子右键两个角）', '圈地', '拿金铲子右键点领地的两个对角', 'griefprevention.createclaims', 'player'),
    C('/trust <玩家>', '信任', '让朋友能在你的领地里建造', 'griefprevention.claims', 'player', '/trust Alex'),
    C('/untrust <玩家>', '取消信任', '收回别人在你领地里的权限', 'griefprevention.claims', 'player'),
    C('/abandonclaim', '放弃领地', '不要脚下这块领地了', 'griefprevention.claims', 'player'),
    C('/trapped', '卡住了', '被困在别人领地里时传送出去', 'griefprevention.trapped', 'player'),
    C('/adminclaims', '管理员领地', '圈出来的地属于服务器（主城、出生点）', 'griefprevention.adminclaims', 'admin'),
    C('/ignoreclaims', '无视领地', '管理员临时无视领地保护', 'griefprevention.ignoreclaims', 'admin'),
    C('/deleteclaim', '删别人的领地', '删掉脚下这块领地', 'griefprevention.deleteclaims', 'admin'),
  ] },

  worldguard: { zh: 'WorldGuard（区域保护）', cmds: [
    C('/rg define <名字>', '建保护区', '把创世神的选区设成保护区', 'worldguard.region.define', 'admin', '/rg define spawn'),
    C('/rg flag <区域> <规则> <值>', '设区域规则', '比如禁止 PVP、禁止怪物', 'worldguard.region.flag.regions.*', 'admin', '/rg flag spawn pvp deny'),
    C('/rg addmember <区域> <玩家>', '加区域成员', '让玩家能在保护区里建造', 'worldguard.region.addmember.*', 'admin'),
  ] },

  multiverse: { zh: 'Multiverse（多世界）', cmds: [
    C('/mv tp <世界>', '去另一个世界', '传送到别的世界', 'multiverse.teleport.self.w', 'player', '/mv tp 资源世界'),
    C('/mv list', '世界列表', '看有哪些世界', 'multiverse.core.list.worlds', 'player'),
    C('/mv create <名字> <类型>', '建世界', '新建一个世界（normal、nether、the_end）', 'multiverse.core.create', 'admin', '/mv create 资源世界 normal'),
    C('/mv delete <世界>', '删世界', '把整个世界删掉', 'multiverse.core.delete', 'owner'),
  ] },

  authme: { zh: 'AuthMe（登录密码）', cmds: [
    C('/register <密码> <再输一次>', '注册', '第一次进服设密码', 'authme.player.register', 'player'),
    C('/login <密码>', '登录', '每次进服输密码', 'authme.player.login', 'player'),
    C('/changepassword <旧> <新>', '改密码', '改自己的密码', 'authme.player.changepassword', 'player'),
    C('/authme unregister <玩家>', '重置别人的密码', '玩家忘了密码时，删掉他的注册让他重新设', 'authme.admin.unregister', 'admin'),
  ] },

  skinsrestorer: { zh: 'SkinsRestorer（离线皮肤）', cmds: [
    C('/skin <正版玩家名>', '换皮肤', '换成某个正版玩家的皮肤', 'skinsrestorer.command', 'player', '/skin Notch'),
    C('/skin set <玩家> <皮肤>', '给别人换皮肤', '管理员帮别人换', 'skinsrestorer.admincommand', 'admin'),
  ] },

  chunky: { zh: 'Chunky（预生成地图）', cmds: [
    C('/chunky radius <格数>', '设范围', '要生成多大一片（半径）', 'chunky.command.radius', 'admin', '/chunky radius 3000'),
    C('/chunky start', '开始生成', '开始预生成地图', 'chunky.command.start', 'admin'),
    C('/chunky pause', '暂停', '先停一下', 'chunky.command.pause', 'admin'),
  ] },

  huskhomes: { zh: 'HuskHomes（家和传送）', cmds: [
    C('/sethome [名字]', '设家', '把现在站的地方记成家', 'huskhomes.command.sethome', 'player'),
    C('/home [名字]', '回家', '传送回你设的家', 'huskhomes.command.home', 'player'),
    C('/tpa <玩家>', '请求传送', '请求传送到对方身边', 'huskhomes.command.tpa', 'player'),
    C('/spawn', '回出生点', '传送回出生点', 'huskhomes.command.spawn', 'player'),
  ] },

  'quickshop-hikari': { zh: 'QuickShop（箱子商店）', cmds: [
    C('（拿着东西点箱子）', '开店', '拿着要卖的东西左键点箱子，按提示输价格', 'quickshop.create.sell', 'player'),
    C('/qs find <物品>', '找商店', '找附近卖这样东西的商店', 'quickshop.find', 'player'),
    C('/qs staff add <玩家>', '加店员', '让朋友帮你管这个商店', 'quickshop.staff', 'player'),
  ] },

  ftbessentials: { zh: 'FTB Essentials（Mod 版基础命令）', cmds: [
    C('/sethome [名字]', '设家', '把当前位置记成家', 'ftbessentials.home.set', 'player'),
    C('/home [名字]', '回家', '传回你设的家', 'ftbessentials.home.tp', 'player'),
    C('/tpa <玩家>', '请求传送', '向对方请求传送', 'ftbessentials.tpa', 'player'),
    C('/tpaccept', '同意传送', '同意对方的传送请求', 'ftbessentials.tpaccept', 'player'),
    C('/back', '返回上一处', '回到上一次传送前或死亡点', 'ftbessentials.back', 'player'),
    C('/rtp', '随机传送', '随机传到野外荒地探索', 'ftbessentials.rtp', 'player'),
    C('/fly [玩家]', '飞行', '开关生存飞行权限', 'ftbessentials.fly', 'helper'),
    C('/heal [玩家]', '回血', '补满玩家血量与饥饿度', 'ftbessentials.heal', 'helper'),
  ] },

  essentialcommands: { zh: 'Essential Commands（Fabric 基础命令）', cmds: [
    C('/sethome [名字]', '设家', '把当前位置设为家', 'essentialcommands.home.set', 'player'),
    C('/home [名字]', '回家', '传回家', 'essentialcommands.home.tp', 'player'),
    C('/tpa <玩家>', '请求传送', '请求传到另一个玩家附近', 'essentialcommands.tpa', 'player'),
    C('/back', '返回上一处', '回到前一个地点或死亡位置', 'essentialcommands.back', 'player'),
    C('/warp <地点>', '去地标', '前往设置好的公共传送点', 'essentialcommands.warp.tp', 'player'),
    C('/fly', '飞行', '允许生存模式飞行', 'essentialcommands.fly', 'helper'),
  ] },

  flan: { zh: 'Flan（Fabric 领地）', cmds: [
    C('（金锄右键对角）', '圈地', '用金锄先后右键点击两个对角划定领地', 'flan.claim.create', 'player'),
    C('/flan menu', '领地设置菜单', '打开脚下领地的权限配置菜单', 'flan.menu', 'player'),
    C('/flan trust <玩家>', '信任玩家', '允许朋友在你的领地里建筑与交互', 'flan.trust', 'player'),
    C('/flan deleteClaim', '删领地', '删除当前脚下这块领地', 'flan.claim.delete', 'player'),
    C('/flan bypass', '无视领地保护', '管理员临时绕过别人领地的保护限制', 'flan.bypass', 'admin'),
  ] },

  ledger: { zh: 'Ledger（Fabric 方块审计与回档）', cmds: [
    C('/lg inspect', '点查方块记录', '切换手查模式，右键或挖掘看是谁动过方块或箱子', 'ledger.commands.inspect', 'helper'),
    C('/lg search <条件>', '搜索日志', '按玩家、时间、方块类型筛选操作记录', 'ledger.commands.search', 'helper', '/lg search player:Griefer time:1h'),
    C('/lg rollback <条件>', '回档', '把指定玩家和时间的方块与容器改动还原', 'ledger.commands.rollback', 'admin', '/lg rollback player:Griefer time:1h range:30'),
    C('/lg restore <条件>', '撤销回档', '还原错误回档的操作', 'ledger.commands.restore', 'admin'),
  ] },
};

// plugin.yml 里的名字或 Mod 文件名（去掉空格和符号、小写）→ 上面的键
const ALIAS = { luckperms: 'luckperms', essentials: 'essentials', essentialsx: 'essentials', coreprotect: 'coreprotect', worldedit: 'worldedit', fastasyncworldedit: 'worldedit',
  griefprevention: 'griefprevention', worldguard: 'worldguard', multiversecore: 'multiverse', authme: 'authme', authmereloaded: 'authme', skinsrestorer: 'skinsrestorer',
  chunky: 'chunky', huskhomes: 'huskhomes', quickshop: 'quickshop-hikari', quickshophikari: 'quickshop-hikari',
  ftbessentials: 'ftbessentials', essentialcommands: 'essentialcommands', flan: 'flan', ledger: 'ledger' };
const ALIAS_KEYS = Object.keys(ALIAS).sort((a, b) => b.length - a.length);
const keyOf = (pluginName) => {
  const clean = String(pluginName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (ALIAS[clean]) return ALIAS[clean];
  for (const k of ALIAS_KEYS) if (clean.startsWith(k) || clean.includes(k)) return ALIAS[k];
  return null;
};

module.exports = { LEVELS, LIB, keyOf };
