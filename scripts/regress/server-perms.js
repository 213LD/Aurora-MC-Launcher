'use strict';
/**
 * 服务端的权限组（后台，不联网、不开服：开服那一段用假的 run 代替）：
 * - 认出装的权限插件（LuckPerms 插件 / Mod 版、GroupManager、PermissionsEx）
 * - 模板：朋友一起玩两组、生存服四组（服主有 *）、从空白开始一组；服主进最上面一组；命令按「建议给哪一级」放
 * - 生成命令：三种插件各自的写法；改了以后只发差别（加了的、去掉的、换组的人）；坏名字、坏节点不进命令
 * - 保存：服务端关着时排进 pending，开好（Done）以后发出去、清空；开着时马上发
 * - 第一次开好：记下 everReady；服主自动设成管理员（ops.json 里有他）
 *   electron scripts/regress/server-perms.js（用 node 启动也行，会自己换成 Electron）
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

async function fakeJar(file, yml) {
  const { ZipWriter } = H.core('zip');
  const z = await ZipWriter.create(file);
  await z.addBuffer('plugin.yml', Buffer.from(yml, 'utf8'));
  await z.close();
}

app.whenReady().then(async () => {
  try {
    setup('server-perms');
    H.core('config').load();
    const perms = H.core('server/perms');
    const servers = H.core('server/servers');
    const run = H.core('server/run');

    check('权限', '认出权限插件：LuckPerms（插件、Mod 版的文件名）、GroupManager、PermissionsEx，没装是 null',
      perms.detect({ plugins: [{ name: 'LuckPerms' }] }) === 'luckperms' && perms.detect({ mods: ['LuckPerms-Fabric-5.4.jar'] }) === 'luckperms'
      && perms.detect({ plugins: [{ name: 'GroupManager' }] }) === 'groupmanager' && perms.detect({ plugins: [{ name: 'PermissionsEx' }] }) === 'pex' && perms.detect({ plugins: [{ name: 'Essentials' }] }) === null);

    const sv = perms.fromTemplate('survival', ['essentials', 'coreprotect'], { owner: 'Steve' });
    const fr = perms.fromTemplate('friends', ['essentials'], { owner: 'Steve' });
    const bl = perms.fromTemplate('blank', ['essentials'], { owner: 'Steve' });
    check('权限', '模板：生存服四组（服主有 * 和 Steve）、朋友一起玩两组（Steve 在管理员）、从空白开始一组（没有 *、没有人）',
      sv.map((g) => g.id).join() === 'default,helper,admin,owner' && sv[3].nodes.includes('*') && sv[3].members[0] === 'Steve' && !sv[2].nodes.includes('*')
      && fr.map((g) => g.id).join() === 'default,admin' && fr[1].members[0] === 'Steve' && bl.length === 1 && !bl[0].nodes.includes('*') && !bl[0].members.length,
      sv.map((g) => `${g.id}:${g.nodes.length}:${g.members}`));
    check('权限', '模板：玩家组有 /home，协管有回档查询没有回档，管理员能回档；朋友一起玩里协管的命令归到管理员',
      sv[0].nodes.includes('essentials.home') && sv[1].nodes.includes('coreprotect.lookup') && !sv[1].nodes.includes('coreprotect.rollback') && sv[2].nodes.includes('coreprotect.rollback') && fr[1].nodes.includes('essentials.tphere'));

    const lp = perms.commandsFor('luckperms', sv, []);
    const gm = perms.commandsFor('groupmanager', sv.slice(0, 2), []);
    const pex = perms.commandsFor('pex', sv.slice(0, 2), []);
    check('权限', '命令写法：LuckPerms 建组、继承、给权限、分人；GroupManager 的默认组叫 Default；PEX 用 pex group',
      lp.includes('lp creategroup helper') && lp.includes('lp group helper parent add default') && lp.includes('lp group default permission set essentials.home true') && lp.includes('lp user Steve parent set owner') && !lp.includes('lp creategroup default')
      && gm.includes('mangadd Helper') && gm.includes('mangaddp Default essentials.home') && gm.includes('mangaddi Helper Default') && pex.includes('pex group helper create') && pex.includes('pex group default add essentials.home'), { lp: lp.slice(0, 4), gm: gm.slice(0, 3), pex: pex.slice(0, 3) });
    const next = JSON.parse(JSON.stringify(sv)); next[1].members = ['Alex']; next[1].nodes = next[1].nodes.filter((n) => n !== 'coreprotect.lookup'); next[3].members = [];
    const diff = perms.commandsFor('luckperms', next, sv);
    check('权限', '改了以后只发差别：去掉的权限 unset、加进组的人、拿掉的人回到玩家组，不重新建组',
      diff.includes('lp group helper permission unset coreprotect.lookup') && diff.includes('lp user Alex parent set helper') && diff.includes('lp user Steve parent set default') && !diff.some((c) => /creategroup|permission set/.test(c)), diff);
    const cl = perms.clean([{ id: 'ok', name: 'x', level: 'admin', members: ['Good_1', 'bad name', 'a;b'], nodes: ['good.node', 'rm -rf', 'x y', 'a.*'] }, { id: 'Bad Id' }, null]);
    check('权限', '坏数据不进命令：名字带空格、分号的，节点带空格的都去掉；组的编号不对的丢掉', cl.length === 1 && cl[0].members.join() === 'Good_1' && cl[0].nodes.join() === 'good.node,a.*', cl);

    // 一个假的 Paper 服务端，装了 LuckPerms、Essentials
    const { id } = await servers.createDir('权限测试服');
    const dir = servers.dirOf(id);
    await servers.writeMeta(id, { name: id, type: 'paper', mc: '1.21.1', launch: { jar: 'server.jar' }, createdAt: Date.now(), memory: { auto: true }, owner: 'Steve' });
    fs.writeFileSync(path.join(dir, 'server.properties'), 'server-port=25565\nonline-mode=false\n');
    fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
    await fakeJar(path.join(dir, 'plugins', 'LuckPerms.jar'), 'name: LuckPerms\nversion: 5.5\nmain: x.M\n');
    await fakeJar(path.join(dir, 'plugins', 'EssentialsX.jar'), 'name: Essentials\nversion: 2.21\nmain: x.M\ncommands:\n  home:\n    description: go home\n');
    await fakeJar(path.join(dir, 'plugins', 'Weird.jar'), 'name: WeirdPlugin\nversion: 1\nmain: x.M\ncommands:\n  weird:\n    description: does weird things\n');
    const info = await perms.info(id);
    check('权限', '读服务端：认出 LuckPerms，命令库有原版、LuckPerms、EssentialsX；库里没有的插件命令单列（插件自己写的说明）',
      info.plugin === 'luckperms' && ['minecraft', 'luckperms', 'essentials'].every((k) => info.libs.some((l) => l.key === k)) && info.extra.some((x) => x.plugin === 'WeirdPlugin') && !info.everReady, { plugin: info.plugin, libs: info.libs.map((l) => l.key), extra: info.extra.map((x) => x.plugin) });

    // 关着：排进 pending
    const groups = perms.fromTemplate('friends', ['essentials', 'luckperms'], { owner: 'Steve' });
    const r1 = await perms.save(id, groups);
    const m1 = await servers.get(id);
    check('权限', '服务端关着保存：命令排进 pending，没有发出去', r1.applied === 0 && r1.queued > 5 && m1.perms.pending.length === r1.queued && m1.perms.groups.length === 2, r1);

    // 假装开服开好：run 的 command / isRunning / status 换成假的，验证：
    // 1. op 未真正写入 ops.json 时不能提前标 ownerOpped；2. 离线服写入小写 steve 时也不能标，直到玩家用真实大小写 Steve 进服补设才标 true
    const sent = [];
    const orig = { command: run.command, isRunning: run.isRunning, status: run.status };
    const admin = H.core('server/admin');
    let opMode = 'drop'; // drop: 模拟没写进去；lower: 模拟原版写小写；exact: 模拟玩家在线写精确大小写
    run.command = (sid, c) => {
      sent.push(c);
      if (c.startsWith('op ') && opMode !== 'drop') {
        const who = opMode === 'lower' ? c.slice(3).trim().toLowerCase() : c.slice(3).trim();
        fs.writeFileSync(path.join(dir, 'ops.json'), JSON.stringify([{ uuid: admin.offlineUuid(who), name: who, level: 4, bypassesPlayerLimit: false }]));
      }
      return true;
    };
    run.isRunning = () => true;
    run.status = () => ({ state: 'running', ready: true, players: [] });
    try {
      await perms.onReady(id);
      const mDrop = await servers.get(id);
      check('权限', 'op 命令没真正写进 ops.json 时不提前标 ownerOpped（下次开服会重试）',
        sent.length === r1.queued + 1 && mDrop.perms.pending.length === 0 && mDrop.everReady && !mDrop.ownerOpped && sent.includes('op Steve'),
        { sent: sent.length, ownerOpped: mDrop.ownerOpped });

      sent.length = 0;
      opMode = 'lower';
      await perms.onReady(id);
      const mLower = await servers.get(id);
      check('权限', '离线服原版按小写记了 ops.json 时也不标 ownerOpped（大小写不匹配不生效）',
        sent.includes('op Steve') && !mLower.ownerOpped, { sent, ownerOpped: mLower.ownerOpped });

      sent.length = 0;
      opMode = 'exact';
      const joinedOk = await perms.onPlayerJoin(id, 'Steve');
      const m2 = await servers.get(id);
      check('权限', '服主以真实大小写进服后立即补设 OP 并校验生效，标记 ownerOpped',
        joinedOk && sent.includes('op Steve') && m2.ownerOpped, { joinedOk, sent, ownerOpped: m2.ownerOpped });

      // 开着：马上发
      sent.length = 0;
      const g2 = JSON.parse(JSON.stringify(groups)); g2[1].members.push('Alex');
      const r2 = await perms.save(id, g2);
      check('权限', '服务端开着保存：马上发，只发差别（把 Alex 加进管理员）', r2.applied === 1 && r2.queued === 0 && sent.length === 1 && sent[0] === 'lp user Alex parent set admin', { r2, sent });
      sent.length = 0;
      await perms.onReady(id);
      await perms.onPlayerJoin(id, 'Steve');
      check('权限', '再开服或再进服：已生效不再重发 op', sent.length === 0, sent);
    } finally { Object.assign(run, orig); }

    // 没装权限插件的原版服：保存要说清楚
    const { id: id2 } = await servers.createDir('原版服');
    await servers.writeMeta(id2, { name: id2, type: 'vanilla', mc: '1.21.1', launch: { jar: 'server.jar' }, createdAt: Date.now(), memory: { auto: true } });
    const err = await perms.save(id2, groups).then(() => 'ok', (e) => e.message);
    const i2 = await perms.info(id2);
    check('权限', '原版服没有权限插件：保存说清楚，信息里只有原版命令', err !== 'ok' && /权限插件/.test(err) && i2.plugin === null && i2.kind === 'vanilla' && i2.libs.length === 1 && i2.libs[0].key === 'minecraft', { err, kind: i2.kind });
  } catch (e) {
    check('权限', '跑完没有出错', false, e.stack);
  }
  finish();
});
