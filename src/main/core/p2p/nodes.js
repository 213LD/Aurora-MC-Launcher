'use strict';
/**
 * EasyTier 的社区公共节点：只负责让房主和来加入的人找到对方（打洞），游戏数据走两边的直连。
 * 默认的前四个和陶瓦联机（HMCL 用的）一样：两边至少连上同一个节点才找得到对方，所以要保持一致；
 * 后面两个是实测能用的补充。节点都是个人运营的，随时可能下线：全部一起连，哪个通用哪个。
 * 玩家可以在设置里加自己的节点，也可以不用默认的。
 */
const config = require('../../engine/config');

const DEFAULT_NODES = [
  'tcp://public.easytier.top:11010',
  'tcp://public2.easytier.cn:54321',
  'https://etnode.zkitefly.eu.org/node1',
  'https://etnode.zkitefly.eu.org/node2',
  'tcp://us01.225284.xyz:11010',
  'tcp://sh.vomiku.com:7910',
];

const NODE_RE = /^(tcp|udp|ws|wss|quic|wg|https?):\/\/(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(:\d{1,5})?(\/[A-Za-z0-9._~\/-]*)?$/;

/** 检查玩家填的节点地址；不对返回原因 */
function validate(s) {
  const v = String(s || '').trim();
  if (!v) return '地址是空的';
  if (v.length > 200) return '地址太长';
  const m = NODE_RE.exec(v);
  if (!m) return '格式不对，应该像 tcp://example.com:11010';
  if (m[3]) { const p = Number(m[3].slice(1)); if (!(p > 0 && p <= 65535)) return '端口要在 1 ~ 65535 之间'; }
  if (!m[3] && !/^https?$/.test(m[1])) return '要写端口，比如 tcp://example.com:11010';
  return '';
}

/** 这次要连的节点：玩家自己的在前，再加默认的（可以关掉），去重 */
function effective(cfg = config.get().p2p || {}) {
  const mine = (Array.isArray(cfg.nodes) ? cfg.nodes : []).map((s) => String(s).trim()).filter((s) => !validate(s));
  const list = [...mine, ...(cfg.defaultNodes === false ? [] : DEFAULT_NODES)];
  return [...new Set(list)];
}

module.exports = { DEFAULT_NODES, validate, effective };
