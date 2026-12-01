'use strict';
/**
 * 游戏的「对局域网开放」：
 * - 房主这边找端口：游戏日志里的「Started serving on 51234」（1.13+；1.7 ~ 1.12 是「Started on 51234」），
 *   再听 224.0.2.60:4445 上本机游戏发的局域网广播（[MOTD]世界名[/MOTD][AD]端口[/AD]），两个哪个先到用哪个。
 * - 来加入的人这边：每 1.5 秒往 127.0.0.1:4445 发一条同样格式的消息，游戏的「多人游戏」列表里就会出现这个房间
 *   （游戏按消息来源的地址 + [AD] 里的端口连，来源是 127.0.0.1，正好是 EasyTier 转发到本机的端口）。
 */
const dgram = require('dgram');
const os = require('os');

const GROUP = '224.0.2.60';
const PORT = 4445;

/** 从一行游戏日志里认出局域网端口 */
function portFromLog(text) {
  const m = /Started (?:serving )?on (?:\*:|[\d.]+:|\[[^\]]*\]:)?(\d{2,5})\b/.exec(String(text || ''));
  if (!m) return 0;
  const p = Number(m[1]);
  return p > 0 && p <= 65535 ? p : 0;
}

/** 局域网广播的内容 → { motd, port } */
function parseAnnounce(buf) {
  const s = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf || '');
  const motd = /\[MOTD\]([\s\S]*?)\[\/MOTD\]/.exec(s);
  const ad = /\[AD\](\d{1,5})\[\/AD\]/.exec(s);
  if (!ad) return null;
  const port = Number(ad[1]);
  if (!(port > 0 && port <= 65535)) return null;
  return { motd: motd ? motd[1].slice(0, 100) : '', port };
}

const escapeMotd = (s) => String(s || '').replace(/\[\/?(MOTD|AD)\]/gi, '').slice(0, 64);
const announceText = (motd, port) => `[MOTD]${escapeMotd(motd)}[/MOTD][AD]${port}[/AD]`;

function localAddresses() {
  const out = new Set(['127.0.0.1', '::1']);
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) out.add(a.address.replace(/^::ffff:/, ''));
  return out;
}

/**
 * 听本机游戏发的局域网广播。onFound({ motd, port }) 每次收到都调。
 * 返回 close()。端口被占（极少）就静默放弃：日志里认端口照样能用
 */
function watchAnnounce(onFound) {
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  let closed = false;
  sock.on('error', () => { if (!closed) { closed = true; try { sock.close(); } catch { /* 已关 */ } } });
  sock.on('message', (msg, rinfo) => {
    // 只认这台电脑上的游戏；来自 127.0.0.1 的是加入别人房间时我们自己发的（游戏的局域网广播从网卡的地址发出）
    if (rinfo.address === '127.0.0.1' || !localAddresses().has(rinfo.address)) return;
    const a = parseAnnounce(msg);
    if (a) onFound(a);
  });
  try {
    sock.bind(PORT, () => {
      try {
        for (const list of Object.values(os.networkInterfaces())) {
          for (const a of list || []) if (a.family === 'IPv4' && !a.internal) { try { sock.addMembership(GROUP, a.address); } catch { /* 这块网卡加不了 */ } }
        }
        sock.addMembership(GROUP);
      } catch { /* 没有能用的网卡 */ }
    });
  } catch { closed = true; }
  return () => { if (!closed) { closed = true; try { sock.close(); } catch { /* 已关 */ } } };
}

/** 来加入的人：把房间放进游戏的局域网列表。返回 close() */
function announce(motd, port, { interval = 1500, target = '127.0.0.1' } = {}) {
  const sock = dgram.createSocket('udp4');
  const msg = Buffer.from(announceText(motd, port), 'utf8');
  let timer = null;
  sock.on('error', () => {});
  const send = () => { try { sock.send(msg, PORT, target); } catch { /* 已关 */ } };
  sock.bind(0, '127.0.0.1', () => { send(); timer = setInterval(send, interval); });
  return () => { if (timer) clearInterval(timer); timer = null; try { sock.close(); } catch { /* 已关 */ } };
}

module.exports = { portFromLog, parseAnnounce, announceText, watchAnnounce, announce, GROUP, PORT };
