'use strict';
/** IPC：一键联机（开房间、加入、退出、对比和补装房主的配置、节点设置） */

const tasks = require('../engine/tasks');
const room = require('../core/p2p/room');
const easytier = require('../core/p2p/easytier');
const nodes = require('../core/p2p/nodes');
const profilesync = require('../core/p2p/profilesync');
const roomcode = require('../core/p2p/roomcode');
const { handle, send, startTask, installGuard } = require('./bus');
const { nm } = require('../../shared/i18n');

/** 联机组件没装就先装（任务中心里能看到下载进度） */
async function ensureComponent() {
  if (await easytier.installed()) return;
  await tasks.run({ title: `下载联机组件 EasyTier ${easytier.VERSION}`, kind: 'install', doneText: '已下载', failTitle: '联机组件下载失败' }, (task) => easytier.ensure(task));
}

function playerName() {
  try { const a = require('../core/auth/accounts').find(); return (a && a.name) || ''; } catch { return ''; }
}

function register() {
  room.setEmitter((ch, payload) => send(ch, payload));
  // 启动器上次被强杀时留下的联机进程：按记下的 PID 关掉
  setTimeout(() => easytier.cleanupOrphans().catch((e) => console.warn('[p2p] 清理上次留下的联机进程失败', e.message)), 3000).unref();

  handle('p2p:state', () => room.state());
  handle('p2p:component', async () => ({ installed: await easytier.installed(), version: easytier.VERSION, supported: !!easytier.asset() }));
  handle('p2p:host', async (opts = {}) => {
    await ensureComponent();
    const versionId = typeof opts.versionId === 'string' ? opts.versionId : '';
    return room.host({ name: playerName(), versionId, port: Number(opts.port) || 0, getProfile: () => profilesync.describe(room.state().versionId || versionId) });
  });
  handle('p2p:join', async (code) => {
    if (!roomcode.parse(code)) throw Object.assign(new Error('房间码不对'), { reason: { code: 'P2P_CODE', message: '房间码不对', hint: roomcodeHint(roomcode.problem(code)) } });
    await ensureComponent();
    return room.join(code, { name: playerName() });
  });
  handle('p2p:leave', () => room.leave());
  handle('p2p:setPort', (port) => room.setHostPort(port));
  handle('p2p:checkCode', (code) => ({ ok: !!roomcode.parse(code), problem: roomcode.problem(code) }));
  handle('p2p:compare', (versionId) => {
    const st = room.state();
    if (!st.hostProfile) return null;
    return profilesync.compare(st.hostProfile, versionId);
  });
  handle('p2p:apply', (versionId) => {
    const st = room.state();
    if (!st.hostProfile) throw new Error('没有房主的配置信息');
    const prof = st.hostProfile;
    return startTask(`按房主的配置补装 Mod（${nm(versionId)}）`, { kind: 'mod', meta: { name: versionId }, doneText: '补装完成', failTitle: '补装失败' },
      (task) => profilesync.apply(prof, versionId, task), () => send('mods:changed', { versionId }));
  });
  // 「复制一份配置再补装」：游戏版本一样就复制当前配置；不一样就按房主的版本和加载器新建，复制游戏设置（options.txt），再补装房主的 Mod
  handle('p2p:copyProfile', async (fromId, newName) => {
    const st = room.state();
    if (!st.hostProfile) throw new Error('没有房主的配置信息');
    const prof = st.hostProfile;
    const versions = require('../core/versions');
    const profiles = require('../core/profiles');
    const name = String(newName || '').trim();
    versions.validateName(name);
    const diff = await profilesync.compare(prof, fromId);
    if (!diff) throw new Error('没有房主的配置信息');
    return startTask(`按房主的配置新建「${nm(name)}」`, { kind: 'install', lock: name, meta: { name }, dir: versions.versionDir(name), doneText: '已建好', failTitle: '新建配置失败' }, async (task) => {
      if (diff.sameGame) {
        task.update({ detail: `复制「${nm(fromId)}」…`, progress: -1 });
        await profiles.duplicate(fromId, name, {});
      } else {
        const undo = await installGuard(name);
        try {
          const host = profilesync.sanitize(prof);
          await require('../core/loaders').install({ name, mc: host.mc, loader: host.loader || undefined }, task);
          await profiles.markProfile(name, host.loader ? 'custom' : 'vanilla', {});
          await require('../core/isolation').setPolicy(name, 'isolated');
          // 游戏设置（按键、画面）照搬，Mod 不搬：版本不一样，旧的 Mod 多半用不了
          const fs = require('fs');
          const path = require('path');
          const fromInfo = await versions.versionInfo(fromId);
          const toInfo = await versions.versionInfo(name);
          const src = path.join(versions.gameDirFor(fromId, fromInfo), 'options.txt');
          if (fromInfo && toInfo && fs.existsSync(src)) {
            const dst = path.join(versions.gameDirFor(name, toInfo), 'options.txt');
            await fs.promises.mkdir(path.dirname(dst), { recursive: true });
            if (!fs.existsSync(dst)) await fs.promises.copyFile(src, dst);
          }
        } catch (e) { await undo(); throw e; }
      }
      const r = await profilesync.apply(prof, name, task);
      return { name, ...r };
    }, () => { send('versions:changed'); send('mods:changed', { versionId: name }); });
  });
  handle('p2p:nodes', () => ({ defaults: nodes.DEFAULT_NODES, effective: nodes.effective() }));
  handle('p2p:validateNode', (s) => nodes.validate(s));
}

function roomcodeHint(problem) {
  return {
    empty: '先填房主发给你的房间码',
    io: '房间码里没有字母 I 和 O，多半是数字 1 和 0',
    chars: '房间码只有数字和大写字母',
    length: '房间码是 16 个字符（不算 U/ 和横线），看看是不是少抄了几个',
    checksum: '有一个字抄错了，对着房主发的再核对一下',
  }[problem] || '';
}

module.exports = register;
