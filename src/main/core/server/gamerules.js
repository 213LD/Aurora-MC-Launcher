'use strict';
/**
 * 服务端的常用游戏规则（火会不会蔓延、生物会不会破坏地形……）：面板上显示现在是什么、点一下改。
 * 规则名各版本不一样（新版本改成了下划线写法，有的版本还没有这条），所以不写死：
 *   开着时：发 gamerule <名字> 读回显（不进控制台），认不出的名字就是这个版本没有；
 *   没开时：读世界的 level.dat 里的 GameRules（26.x 起在 data/minecraft/game_rules.dat，名字带 minecraft: 前缀），改的时候直接写回（先留一份 _aurora 备份）。
 * 26.x 起「火会蔓延」变成了数字规则 fire_spread_radius_around_player（默认 128，0 = 不蔓延）。
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const nbt = require('../../engine/nbt');
const { writeFileSafe } = require('../../engine/fileops');
const servers = require('./servers');
const run = require('./run');

// on：「开着」时是 true 还是 false 算玩家想要的保护（界面上的开关按「允许」来写）
// alt：26.x 起改的名字；num：这个名字是数字规则（开 = on 的值，关 = 0）
const RULES = [
  { key: 'keepInventory', label: '死亡不掉落', desc: '死了背包里的东西留着', alt: ['keep_inventory'] },
  { key: 'doFireTick', label: '火会蔓延', desc: '关掉后火不会烧到旁边的方块（木屋不会被烧光）', alt: ['fire_spread_radius_around_player'], num: { fire_spread_radius_around_player: 128 } },
  { key: 'mobGriefing', label: '生物会破坏地形', desc: '苦力怕、恶魂、凋灵炸坑，末影人搬方块；关掉后都不会', alt: ['mob_griefing'] },
  { key: 'tntExplodes', label: 'TNT 会爆炸', desc: '关掉后 TNT 点燃也不炸（1.21.2 起才有这条）', alt: ['tnt_explodes'] },
  { key: 'doDaylightCycle', label: '昼夜交替', desc: '关掉后时间停住', alt: ['advance_time'] },
  { key: 'doWeatherCycle', label: '天气变化', desc: '关掉后天气不变', alt: ['advance_weather'] },
  { key: 'doMobSpawning', label: '自然刷怪', desc: '关掉后不会自己刷出生物', alt: ['spawn_mobs'] },
  { key: 'doInsomnia', label: '幻翼', desc: '几天不睡觉会刷幻翼', alt: ['spawn_phantoms'] },
  { key: 'announceAdvancements', label: '公布进度', desc: '有人拿到进度时在聊天栏里说', alt: ['show_advancement_messages'] },
];

/** 同一条规则可能的名字：老写法 doFireTick、26.x 起的新名字（命令里写不写 minecraft: 都行） */
function namesOf(key) {
  const r = RULES.find((x) => x.key === key);
  return [key, ...((r && r.alt) || [])];
}
const bare = (n) => String(n).replace(/^minecraft:/, '');
/** 数字规则读成开 / 关 */
const asBool = (rule, name, v) => (rule.num && rule.num[bare(name)] != null ? (Number(v) > 0 ? 'true' : 'false') : String(v));

const REPLY_RE = /(?:Game ?rule|Gamerule)\s+(\S+)\s+is (?:currently )?set to:?\s*(\S+)|^(?:\[[^\]]*\]\s*)*(?:\[[^\]]*\]:\s*)?([A-Za-z_:]+) = (\S+)$|Unknown|Incorrect|<--\[HERE\]|game ?rule/i;

function parseReply(line) {
  const m = /(?:Game ?rule|Gamerule)\s+(\S+)\s+is (?:currently )?set to:?\s*(\S+)/i.exec(line);
  if (m) return { name: m[1].replace(/[.,]$/, ''), value: m[2].replace(/[.,]$/, '') };
  const o = /:\s*([A-Za-z_:]+) = (\S+)\s*$/.exec(line); // 1.12 以前：doFireTick = true
  if (o) return { name: o[1], value: o[2] };
  return null;
}

async function levelFile(id) {
  const { map } = await servers.readProps(id);
  return path.join(servers.dirOf(id), path.basename(map['level-name'] || 'world'), 'level.dat');
}

async function readLevelRules(id) {
  const file = await levelFile(id);
  if (!fs.existsSync(file)) return null;
  const root = await nbt.readLevel(file);
  const d = root.value.Data && root.value.Data.value;
  const gr = d && d.GameRules && d.GameRules.value;
  if (gr) return { root, gr, file };
  // 26.x 起：world/data/minecraft/game_rules.dat 的 data 里，名字带 minecraft:
  const f2 = path.join(path.dirname(file), 'data', 'minecraft', 'game_rules.dat');
  if (!fs.existsSync(f2)) return null;
  const r2 = await nbt.readLevel(f2);
  const g2 = r2.value.data && r2.value.data.value;
  if (!g2) return null;
  const view = {};
  for (const [k, t] of Object.entries(g2)) view[bare(k)] = t;
  return { root: r2, gr: view, file: f2 };
}

const show = (tag) => (tag.type === nbt.T.BYTE ? (tag.value ? 'true' : 'false') : String(tag.value));

/** 现在的状态：{ source: 'running' | 'level' | 'none', rules: [{ key, label, desc, name, value }] }（name 为空 = 这个版本没有） */
async function list(id) {
  const base = RULES.map((r) => ({ ...r, name: '', value: null }));
  if (run.isRunning(id) && run.status(id).ready) {
    const cmds = [];
    for (const r of RULES) for (const n of namesOf(r.key)) cmds.push(`gamerule ${n}`);
    const lines = await run.query(id, cmds, REPLY_RE, 4000);
    const got = new Map();
    for (const l of lines) { const p = parseReply(l); if (p) got.set(bare(p.name), p.value); }
    for (const r of base) {
      const n = namesOf(r.key).find((x) => got.has(bare(x)));
      if (n) { r.name = bare(n); r.value = asBool(r, r.name, got.get(r.name)); }
    }
    return { source: 'running', rules: base };
  }
  const lv = await readLevelRules(id).catch(() => null); // pitfall-ok：世界还没生成、读不了就显示「开服后才知道」
  if (!lv) return { source: 'none', rules: base };
  for (const r of base) {
    const n = namesOf(r.key).find((x) => lv.gr[x]);
    if (n) { r.name = n; r.value = asBool(r, n, show(lv.gr[n])); }
  }
  return { source: 'level', rules: base };
}

/** 改一条规则（value 是 true / false）；开着发命令，没开写 level.dat。返回新的 list() */
async function set(id, key, value) {
  const rule = RULES.find((r) => r.key === key);
  if (!rule) throw new Error('不认识的游戏规则');
  const v = value === true || value === 'true';
  const cur = (await list(id)).rules.find((r) => r.key === key);
  if (!cur.name) throw new Error(`这个版本没有「${rule.label}」这条规则`);
  if (run.isRunning(id)) {
    if (!run.status(id).ready) throw new Error('服务端还在启动，开好以后再改');
    const numOn = rule.num && rule.num[cur.name];
    run.command(id, `gamerule ${cur.name} ${numOn != null ? (v ? numOn : 0) : v}`);
    await new Promise((res) => setTimeout(res, 600)); // pitfall-ok：等服务端改完再读
    return list(id);
  }
  const lv = await readLevelRules(id);
  if (!lv) throw new Error('世界还没生成：开一次服以后才能改');
  const tag = lv.gr[cur.name];
  const numOn = rule.num && rule.num[cur.name];
  if (tag.type === nbt.T.BYTE) tag.value = v ? 1 : 0;
  else if (tag.type === nbt.T.INT) tag.value = numOn != null ? (v ? numOn : 0) : v ? 1 : 0;
  else tag.value = String(v);
  const bak = `${lv.file}_aurora`;
  if (!fs.existsSync(bak)) await fsp.copyFile(lv.file, bak);
  await writeFileSafe(lv.file, zlib.gzipSync(nbt.serialize(lv.root)));
  return list(id);
}

module.exports = { RULES, namesOf, parseReply, list, set };
