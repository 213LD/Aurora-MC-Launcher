'use strict';
/**
 * 一键联机真进游戏（两个真的 Minecraft 1.20.1 客户端，离线账户；要 AURORA_REGRESS_GAME_SRC、AURORA_REGRESS_JAVA_HOME，见 game-kit.js）：
 *   房主进程：开房间 → 用「开房间并启动游戏」的方式启动（p2pHost：本地皮肤服务放行离线朋友）→ 进世界 →
 *     等有人在游戏里「对局域网开放」（测试会停下来等：在游戏里按 T 输入 /publish，或者 Esc →「对局域网开放」）→ 从游戏日志认出端口；
 *   加入进程：用房间码加入 → 启动游戏并直接进房间（join）；
 *   房主游戏的日志里出现「Guest2 joined the game」才算真进来了。
 * 用法：electron scripts/regress/p2p-game.js（P2P_GAME_PUBLISH_WAIT 毫秒：等开局域网多久，默认 10 分钟）
 */
// 用 node 启动时自己换成 Electron
if (!process.versions.electron) {
  const r = require('child_process').spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], { stdio: 'inherit', env: process.env, windowsHide: true });
  process.exit(r.status === null ? 1 : r.status);
}

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { app } = require('electron');

const role = process.env.P2P_ROLE || '';
const WAIT_PUBLISH = Number(process.env.P2P_GAME_PUBLISH_WAIT) || 600000;

if (!role) {
  const H = require('./harness');
  app.whenReady().then(async () => {
    const base = H.setup('p2p-game').root;
    const file = (n) => path.join(base, n);
    const out = (r) => (d) => fs.appendFileSync(file(`${r}.out`), d);
    const kid = (r, extra = {}) => { const p = spawn(process.execPath, [__filename], { env: { ...process.env, P2P_ROLE: r, P2P_DIR: base, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] }); p.stdout.on('data', out(r)); p.stderr.on('data', out(r)); return p; };
    const waitFile = async (n, ms) => { const t = Date.now(); while (!fs.existsSync(file(n))) { if (Date.now() - t > ms) return null; await H.sleep(500); } return JSON.parse(fs.readFileSync(file(n), 'utf8')); }; // pitfall-ok：轮询间隔
    const exited = (p, ms) => new Promise((res) => { if (p.exitCode !== null) { res(); return; } const t = setTimeout(res, ms); p.once('exit', () => { clearTimeout(t); res(); }); });
    const host = kid('host');
    const ready = await waitFile('host-ready.json', WAIT_PUBLISH + 400000);
    H.check('联机真游戏', '房主：进了世界、开了局域网、房间认出了端口', !!(ready && ready.port), ready || (fs.existsSync(file('host.out')) ? fs.readFileSync(file('host.out'), 'utf8').slice(-2000) : ''));
    if (ready && ready.port) {
      const guest = kid('guest', { P2P_CODE: ready.code });
      const g = await waitFile('guest-result.json', 600000);
      for (const c of (g && g.checks) || [{ name: '加入的人 10 分钟内有结果', ok: false }]) H.check('联机真游戏', c.name, c.ok, c.detail);
      const h = await waitFile('host-result.json', 120000);
      for (const c of (h && h.checks) || [{ name: '房主那边有结果', ok: false }]) H.check('联机真游戏', c.name, c.ok, c.detail);
      // 先让加入的人关掉自己的游戏再关房主：直接结束子进程的话，它开的游戏窗口会留下来，房主一走就停在「SocketException」断开画面
      fs.writeFileSync(file('guest-quit.json'), '{}');
      await exited(guest, 60000);
      if (guest.exitCode === null) guest.kill();
    }
    fs.writeFileSync(file('all-done.json'), '{}');
    await exited(host, 60000);
    if (host.exitCode === null) host.kill();
    H.finish();
  });
} else {
  const dir = path.join(process.env.P2P_DIR, role);
  process.env.AURORA_REGRESS_DIR = dir; // game-kit 的 setup 在这个目录下建 data / game
  const H = require('./harness');
  const kit = require('./game-kit');
  const out = (n, v) => fs.writeFileSync(path.join(process.env.P2P_DIR, n), JSON.stringify(v, null, 1));
  app.whenReady().then(async () => {
    const checks = [];
    try {
      const c = await kit.common(role);
      const accounts = H.core('auth/accounts');
      if (role === 'guest') { const a = await accounts.addOffline('Guest2'); if (a && a.id && accounts.select) await accounts.select(a.id); }
      await kit.makeProfile(c.game, 'LanTest');
      const vinfo = await c.versions.versionInfo('LanTest');
      const gameDir = c.versions.gameDirFor('LanTest', vinfo);
      await kit.writeOptions(gameDir);
      const room = H.core('p2p/room');
      const launcher = H.core('launcher');
      const tasks = H.core('tasks');
      if (role === 'host') {
        await kit.makeWorld(path.join(gameDir, 'saves'), 'LanWorld');
        c.config.setVersionSettings('LanTest', { gameArgs: '--quickPlaySingleplayer LanWorld' });
        const st = await room.host({ name: 'RegressPlayer', versionId: 'LanTest' });
        launcher.setEmitter((ch, payload) => room.onGameEvent(ch, payload)); // 平时是 ipc/launch.js 把游戏日志转给房间
        const game = await tasks.run({ title: '启动', kind: 'launch' }, (t) => launcher.launch('LanTest', t, { p2pHost: true }));
        const w = await kit.waitInWorld('LanTest', game.id);
        checks.push({ name: '房主：游戏进了世界（开房间方式启动，带本地皮肤服务）', ok: w.ok && launcher.getGame(game.id).p2pOffline === true, detail: w.ok ? { p2pOffline: launcher.getGame(game.id).p2pOffline } : w });
        // 等有人在游戏里开局域网（/publish 或 Esc → 对局域网开放）
        fs.writeFileSync(path.join(process.env.P2P_DIR, 'host-waiting-publish.json'), JSON.stringify({ pid: game.pid, code: st.code }));
        const t0 = Date.now();
        while (!room.state().serverPort && Date.now() - t0 < WAIT_PUBLISH) await H.sleep(1000); // pitfall-ok：等人在游戏里开局域网
        const port = room.state().serverPort;
        checks.push({ name: `房主：从游戏日志认出了局域网端口（${port}）`, ok: !!port, detail: room.state().phase });
        out('host-ready.json', { code: st.code, port });
        if (port) {
          const t1 = Date.now();
          let joined = false;
          while (!joined && Date.now() - t1 < 600000) { joined = launcher.getGame(game.id).lines.some((l) => /Guest2 joined the game/.test(l.text)); if (!joined) await H.sleep(1000); } // pitfall-ok：轮询间隔
          checks.push({ name: '房主游戏里：Guest2 joined the game（离线朋友经房间真进来了）', ok: joined, detail: launcher.getGame(game.id).lines.slice(-15).map((l) => l.text) });
          checks.push({ name: '房主：房间成员里有 Guest2', ok: room.state().members.some((m) => m.name === 'Guest2'), detail: room.state().members });
        }
        out('host-result.json', { checks });
        while (!fs.existsSync(path.join(process.env.P2P_DIR, 'all-done.json'))) await H.sleep(1000); // pitfall-ok：等总控说结束
        await kit.killAll();
        await room.leave();
      } else {
        await room.join(process.env.P2P_CODE, { name: 'Guest2' });
        const t0 = Date.now();
        while (!['ok', 'error'].includes(room.state().phase) && Date.now() - t0 < 200000) await H.sleep(1000); // pitfall-ok：轮询间隔
        const s = room.state();
        checks.push({ name: `加入的人：连上房间（${Math.round((Date.now() - t0) / 1000)} 秒）`, ok: s.phase === 'ok', detail: { phase: s.phase, error: s.error, net: s.net } });
        if (s.phase === 'ok') {
          const game = await tasks.run({ title: '启动', kind: 'launch' }, (t) => launcher.launch('LanTest', t, { join: s.address }));
          const t1 = Date.now();
          let inGame = false;
          while (!inGame && Date.now() - t1 < 300000) { const g = launcher.getGame(game.id); if (!g || g.state === 'exited') break; inGame = g.lines.some((l) => /Connecting to 127\.0\.0\.1|joined the game|logged in with entity id/.test(l.text)); if (!inGame) await H.sleep(1000); } // pitfall-ok：轮询间隔
          checks.push({ name: '加入的人：离线账户加入时也带了本地登录服务（不然报到失败、自己断开）', ok: launcher.getGame(game.id).skinService === true, detail: { skinService: launcher.getGame(game.id).skinService } });
          checks.push({ name: '加入的人：游戏启动后直接去连房间的地址（quickPlayMultiplayer）', ok: inGame, detail: launcher.getGame(game.id).lines.slice(-12).map((l) => l.text) });
          await H.sleep(20000); // pitfall-ok：让房主那边看到进来、进完世界
        }
        out('guest-result.json', { checks });
        while (!fs.existsSync(path.join(process.env.P2P_DIR, 'guest-quit.json'))) await H.sleep(1000); // pitfall-ok：等总控说结束
        await kit.killAll();
        await room.leave();
      }
    } catch (e) {
      checks.push({ name: `${role} 出错`, ok: false, detail: String(e.stack || e) });
      out(`${role}-result.json`, { checks });
      if (role === 'host') out('host-ready.json', { error: String(e.message) });
    }
    app.exit(0);
  });
}
