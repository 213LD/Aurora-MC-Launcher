'use strict';
/**
 * 服务端的管理员和封禁：每个服务端自己的 ops.json、banned-players.json、banned-ips.json
 * （1.7.5 以前是 ops.txt、banned-players.txt、banned-ips.txt）。
 *   开着时：发 op / deop / ban / ban-ip / pardon / pardon-ip，服务端自己写文件，再读回来；
 *   没开时：直接改文件。离线模式按离线 UUID 写；正版验证开着时加人要正版 UUID，得开服后再加（解封、取消管理员都能直接改）。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { writeFileSafe } = require('../../engine/fileops');
const servers = require('./servers');
const run = require('./run');

const NAME_RE = /^[A-Za-z0-9_]{1,16}$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6 = /^[0-9a-fA-F:]{2,39}$/;
const isIp = (s) => IPV4.test(s) || (s.includes(':') && IPV6.test(s));

const FILES = { ops: 'ops', players: 'banned-players', ips: 'banned-ips' };

function offlineUuid(name) {
  const h = crypto.createHash('md5').update(`OfflinePlayer:${name}`).digest();
  h[6] = (h[6] & 0x0f) | 0x30;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/** 服务端文件里的时间格式：2026-11-28 12:00:00 +0800 */
function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${sign}${p(Math.floor(Math.abs(off) / 60))}${p(Math.abs(off) % 60)}`;
}

async function readJsonList(file) {
  try { const v = JSON.parse(await fsp.readFile(file, 'utf8')); return Array.isArray(v) ? v : []; } catch { return []; } // pitfall-ok：没有文件、写坏了都当空的
}

/** 老格式：一行一个，# 开头是注释；封禁是「名字|时间|来源|到期|原因」 */
async function readTxt(file) {
  try {
    return (await fsp.readFile(file, 'utf8')).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  } catch { return []; } // pitfall-ok：没有文件就是空的
}

function formatOf(dir) {
  const has = (n) => fs.existsSync(path.join(dir, n));
  if (has('ops.json') || has('banned-players.json') || has('banned-ips.json') || has('whitelist.json')) return 'json';
  if (has('ops.txt') || has('banned-players.txt') || has('banned-ips.txt') || has('white-list.txt')) return 'txt';
  return '';
}

/** 老版本（1.7.5 以前）用 txt：还没开过服、判断不了时按游戏版本猜 */
function legacyMc(mc) {
  const m = /^1\.(\d+)(?:\.(\d+))?/.exec(String(mc || ''));
  if (!m) return false;
  const a = Number(m[1]);
  return a < 7 || (a === 7 && Number(m[2] || 0) < 6);
}

/** { format, ops: [{ name, uuid, level }], players: [{ name, uuid, reason, created, expires }], ips: [{ ip, reason, created }], seen: { 名字: IP } } */
async function lists(id) {
  const meta = await servers.get(id);
  const dir = servers.dirOf(id);
  const format = formatOf(dir) || (legacyMc(meta.mc) ? 'txt' : 'json');
  const seen = (run.status(id) && run.status(id).ips) || {};
  if (format === 'txt') {
    const ops = (await readTxt(path.join(dir, 'ops.txt'))).map((n) => ({ name: n, uuid: '', level: 4 }));
    const players = (await readTxt(path.join(dir, 'banned-players.txt'))).map((l) => { const [name, created, , expires, reason] = l.split('|'); return { name, uuid: '', created: created || '', expires: expires || '', reason: reason || '' }; });
    const ips = (await readTxt(path.join(dir, 'banned-ips.txt'))).map((l) => { const [ip, created, , , reason] = l.split('|'); return { ip, created: created || '', reason: reason || '' }; });
    return { format, ops, players, ips, seen };
  }
  const ops = (await readJsonList(path.join(dir, 'ops.json'))).map((o) => ({ name: o.name || '', uuid: o.uuid || '', level: o.level || 4 }));
  const players = (await readJsonList(path.join(dir, 'banned-players.json'))).map((b) => ({ name: b.name || '', uuid: b.uuid || '', created: b.created || '', expires: b.expires || '', reason: b.reason || '' }));
  const ips = (await readJsonList(path.join(dir, 'banned-ips.json'))).map((b) => ({ ip: b.ip || '', created: b.created || '', reason: b.reason || '' }));
  return { format, ops, players, ips, seen };
}

const COMMANDS = { op: 'op', deop: 'deop', ban: 'ban', banIp: 'ban-ip', pardon: 'pardon', pardonIp: 'pardon-ip' };
const LABEL = { op: '设为管理员', deop: '取消管理员', ban: '封禁玩家', banIp: '封禁 IP', pardon: '解封玩家', pardonIp: '解封 IP' };

function checkTarget(action, target) {
  const t = String(target || '').trim();
  if (action === 'pardonIp' && !isIp(t)) throw new Error('IP 地址写得不对');
  if (action === 'banIp' && !isIp(t) && !NAME_RE.test(t)) throw new Error('要写 IP 地址，或者在线玩家的名字');
  if (!['banIp', 'pardonIp'].includes(action) && !NAME_RE.test(t)) throw new Error('玩家名只能是 1 ~ 16 个英文字母、数字或下划线');
  return t;
}

/** 管理员 / 封禁操作。action：op、deop、ban、banIp、pardon、pardonIp；target：玩家名或 IP；reason 只在封禁时用 */
async function act(id, action, target, reason = '') {
  if (!COMMANDS[action]) throw new Error('不认识的操作');
  const t = checkTarget(action, target);
  const why = String(reason || '').replace(/[\r\n|]+/g, ' ').trim().slice(0, 200);
  if (run.isRunning(id)) {
    if (!run.status(id).ready) throw new Error('服务端还在启动，开好以后再操作');
    const before = JSON.stringify(await lists(id));
    run.command(id, `${COMMANDS[action]} ${t}${why && (action === 'ban' || action === 'banIp') ? ` ${why}` : ''}`);
    // 等服务端写完文件：最多 4 秒，列表变了就不等了（没变的：本来就是这样，或者命令被拒绝了，控制台里有原因）
    let after = null;
    for (let i = 0; i < 20; i++) {
      await new Promise((res) => setTimeout(res, 200)); // pitfall-ok：等服务端写文件
      after = await lists(id);
      if (JSON.stringify(after) !== before) break;
    }
    // 离线模式下原版服务端没见过的玩家按小写名字记（离线 UUID 也跟着变）：他用带大写字母的名字进来时这条不生效
    if (action === 'op' || action === 'ban') {
      const list = action === 'op' ? after.ops : after.players;
      const hit = list.find((x) => x.name.toLowerCase() === t.toLowerCase());
      if (hit && hit.name !== t) after.note = `服务端没见过「${t}」，按「${hit.name}」记了：他用「${t}」这个写法进来时这条可能不生效。等他进来以后在在线玩家里点他再${LABEL[action]}更稳`;
    }
    return after;
  }
  await editStopped(id, action, t, why);
  return lists(id);
}

async function editStopped(id, action, t, why) {
  const meta = await servers.get(id);
  const dir = servers.dirOf(id);
  const format = formatOf(dir) || (legacyMc(meta.mc) ? 'txt' : 'json');
  const { map } = await servers.readProps(id);
  const online = map['online-mode'] !== 'false';
  if (action === 'banIp' && !isIp(t)) throw new Error('服务端没开：只能按 IP 地址封（按玩家名封 IP 要玩家在线）');
  if (online && format === 'json' && (action === 'op' || action === 'ban')) throw new Error(`正版验证开着：${LABEL[action]}要正版的 UUID，开服后再操作`);
  const reasonText = why || 'Banned by an operator.';
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

  if (format === 'txt') {
    const file = path.join(dir, `${action === 'op' || action === 'deop' ? 'ops' : action === 'banIp' || action === 'pardonIp' ? 'banned-ips' : 'banned-players'}.txt`);
    const lines = (await fsp.readFile(file, 'utf8').catch(() => '')).split(/\r?\n/).filter((l) => l.trim()); // pitfall-ok：没有文件就从空的开始
    const key = (l) => l.split('|')[0].trim();
    const rest = lines.filter((l) => l.startsWith('#') || !same(key(l), t));
    if (action === 'op') rest.push(t.toLowerCase());
    if (action === 'ban' || action === 'banIp') rest.push(`${t}|${stamp()}|(Unknown)|Forever|${reasonText}`);
    await writeFileSafe(file, `${rest.join('\n')}\n`);
    return;
  }
  const which = action === 'op' || action === 'deop' ? FILES.ops : action === 'banIp' || action === 'pardonIp' ? FILES.ips : FILES.players;
  const file = path.join(dir, `${which}.json`);
  let list = await readJsonList(file);
  if (which === FILES.ips) {
    list = list.filter((b) => !same(b.ip, t));
    if (action === 'banIp') list.push({ ip: t, created: stamp(), source: 'Server', expires: 'forever', reason: reasonText });
  } else {
    list = list.filter((b) => !same(b.name, t));
    if (action === 'op') list.push({ uuid: offlineUuid(t), name: t, level: 4, bypassesPlayerLimit: false });
    if (action === 'ban') list.push({ uuid: offlineUuid(t), name: t, created: stamp(), source: 'Server', expires: 'forever', reason: reasonText });
  }
  await writeFileSafe(file, JSON.stringify(list, null, 2));
}

module.exports = { lists, act, offlineUuid, stamp, isIp, LABEL };
