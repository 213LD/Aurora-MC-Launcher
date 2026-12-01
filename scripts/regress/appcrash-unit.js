'use strict';
/**
 * 启动器崩溃检测、日志脱敏、反馈链接隔离与 PR 检查脚本回归（2.3.3）：
 *   electron scripts/regress/appcrash-unit.js all
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { app } = require('electron');
const H = require('./harness');
const ED = require('./editions');

const { setup, core, ipc, check, finish, waitFor } = H;

app.whenReady().then(async () => {
  try {
    const { root } = setup('appcrash-unit');
    const config = core('config');
    config.load();
    config.set({ logs: { keepDays: 30 } });

    const redact = core('logredact');
    const gamelogs = core('gamelogs');
    const appcrash = core('appcrash');
    const issuelink = require(path.join(H.REPO, 'src', 'main', 'engine', 'issuelink'));
    const BRAND = require(path.join(H.REPO, 'src', 'shared', 'brand'));

    // ── 1. 日志脱敏 ──
    const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0MTIzNDU2Nzg5MCJ9.abcdef1234567890';
    const rawSample = [
      `--accessToken ${fakeJwt} --uuid 1234`,
      '(Session ID is token:secretTokenValue123456:abcdef0123456789abcdef0123456789)',
      'Authorization: Bearer verySecretBearerToken999',
      '{"access_token":"secret_acc","refresh_token":"secret_ref","name":"Steve"}',
      'https://example.invalid/auth?access_token=abc123&ok=1',
      '[12:00:00] [main/INFO]: normal log line stays intact',
      'Loading C:\\Users\\Alice\\AppData\\Roaming\\.minecraft and D:/Users/Bob Lee/mods; {"dir":"C:\\\\Users\\\\Carol\\\\x"} C:\\Users\\Public\\shared',
    ].join('\n');
    const cleaned = redact.redactText(rawSample);
    check('脱敏', '隐藏启动参数、Session ID、Authorization、JSON 凭据、URL 参数与 JWT，保留正常行数和文字',
      cleaned.split('\n').length === rawSample.split('\n').length
      && !cleaned.includes(fakeJwt)
      && !cleaned.includes('secretTokenValue123456')
      && !cleaned.includes('verySecretBearerToken999')
      && !cleaned.includes('secret_acc')
      && !cleaned.includes('secret_ref')
      && !cleaned.includes('abc123')
      && cleaned.includes('normal log line stays intact')
      && cleaned.includes('"name":"Steve"')
      && !/Alice|Carol/.test(cleaned) && !cleaned.includes('/Users/Bob') && cleaned.includes('AppData\\Roaming') && cleaned.includes('Users\\Public\\shared'),
      cleaned);

    // ── 2. gamelogs.exportTo 自动脱敏 ──
    const g = { id: 'redact-g1', versionId: 'Plain', startedAt: Date.now(), test: false, account: 'Steve' };
    gamelogs.begin(g);
    await waitFor(async () => (await gamelogs.list()).some((x) => x.id === g.logId), 10000);
    gamelogs.write(g, '[12:00:00] [main/INFO]: Setting user: Steve');
    gamelogs.write(g, `(Session ID is token:${fakeJwt}:0123456789abcdef0123456789abcdef)`);
    await gamelogs.finish(g);
    const gameOut = path.join(root, 'game-export.log');
    await gamelogs.exportTo(g.logId, gameOut);
    const exportedGame = fs.readFileSync(gameOut, 'utf8');
    check('游戏日志导出', '导出的游戏日志已自动隐藏令牌，正常行还在', !exportedGame.includes(fakeJwt) && exportedGame.includes('Setting user: Steve') && exportedGame.includes('[REDACTED]'), exportedGame);

    // ── 3. appcrash 记录、脱敏、防刷屏、意外退出、清理与路径安全 ──
    appcrash.noteBreadcrumb('launch:start');
    const c1 = await appcrash.recordRendererError({
      message: `Boom Bearer ${fakeJwt}`,
      where: 'app.js:10:2',
      stack: `Error: Boom\n--accessToken mySecretAccess999\n    at foo (app.js:10:2)`,
    });
    const cDup = await appcrash.recordRendererError({ message: `Boom Bearer ${fakeJwt}`, where: 'app.js:10:2' });
    let badErr = '';
    try { await appcrash.recordRendererError('bad-string'); } catch (e) { badErr = e.message; }
    check('捕获与防刷屏', '记录渲染错误且 30 秒内同错去重，坏参数明确拒绝',
      !!c1 && cDup === null && /无效/.test(badErr),
      { c1: !!c1, cDup, badErr });

    const r1 = await appcrash.read(c1.id);
    const joined = r1.lines.map((l) => l.text).join('\n');
    check('报告内容', '报告包含运行环境、操作面包屑，且敏感令牌已脱敏',
      joined.includes('launch:start') && joined.includes('版本：') && !joined.includes(fakeJwt) && !joined.includes('mySecretAccess999'),
      joined.slice(0, 400));

    // 上次非正常退出：没有对应记录时生成意外退出；有记录时不重复生成
    const u1 = await appcrash.onStartup(true, { prevPid: 999991, prevAt: Date.now() - 5 * 60000 });
    const u2 = await appcrash.onStartup(true, { prevPid: 999991, prevAt: Date.now() - 5 * 60000 });
    check('意外退出兜底', '上次异常退出会补记一条未读报告，同一个 PID 不重复记',
      !!u1 && u1.kind === 'unexpected-exit' && u1.seen === false && u2 === null,
      { u1: u1 && u1.id, u2 });

    const pending = await appcrash.drainPending();
    const pending2 = await appcrash.drainPending();
    check('开机提醒', 'drainPending 取出未读异常并标成已读，第二次不再重复弹',
      pending.some((x) => x.id === u1.id) && pending2.length === 0,
      { first: pending.length, second: pending2.length });

    const appOut = path.join(root, 'app-crash.log');
    await appcrash.exportTo(c1.id, appOut);
    check('导出崩溃报告', '可以导出启动器崩溃报告且不带原始令牌', fs.existsSync(appOut) && !fs.readFileSync(appOut, 'utf8').includes('mySecretAccess999'));

    // 路径穿越与按天清理
    const dir = appcrash.dir();
    const secret = path.join(root, 'outside.txt');
    fs.writeFileSync(secret, 'secret-outside');
    const store = core('jsonstore');
    await store.update(path.join(dir, 'index.json'), (idx) => {
      idx.items.push({ id: 'evil-app', file: path.relative(dir, secret), startedAt: Date.now(), kind: 'crash', title: 'x' });
      idx.items.push({ id: 'old-app', file: 'old-app.log', startedAt: Date.now() - 40 * 86400000, kind: 'crash', title: 'old' });
      return idx;
    }, { label: '启动器崩溃索引', fallback: { items: [] } });
    fs.writeFileSync(path.join(dir, 'old-app.log'), 'old crash\n');
    const evilRead = await appcrash.read('evil-app').then(() => 'leaked', (e) => e.message);
    const pruned = await appcrash.prune();
    const afterList = await appcrash.list();
    check('安全与清理', '索引路径指到目录外读不到；超过保留天数的崩溃报告会被清掉',
      evilRead !== 'leaked' && fs.existsSync(secret) && pruned === 1 && !afterList.some((x) => x.id === 'old-app'),
      { evilRead, pruned });

    // IPC 通道与总计
    const bus = ipc();
    const uAll = await bus.call('logs:usage');
    const issueRes = await bus.call('logs:issueUrl', 'crash');
    check('接口', 'logs:appList、logs:usage、logs:issueUrl 可用',
      bus.has('logs:appList') && bus.has('logs:reportError') && uAll.ok && uAll.data.count >= 2 && issueRes.ok && /template=1-crash\.yml/.test(issueRes.data),
      { uAll, issueRes });

    // ── 4. 反馈链接随版本隔离 ──
    const repo = issuelink.repoUrl();
    const url = issuelink.issueUrl('crash');
    check('版本链接', '公开版指公开仓库，内部版不指公开仓库',
      (ED.PUBLIC ? repo === BRAND.repo : repo !== BRAND.repo) && /^https:\/\/github\.com\//.test(repo) && /\/issues\/new\?template=1-crash\.yml$/.test(url),
      { public: ED.PUBLIC, repo, url });

    // ── 5. PR 策略脚本自检与 Issue 模板格式检查 ──
    const nodeEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    const policy = spawnSync(process.execPath, [path.join(H.REPO, 'scripts', 'pr-policy.js'), '--self-test'], { env: nodeEnv, encoding: 'utf8', windowsHide: true, timeout: 120000 });
    const tmpl = spawnSync(process.execPath, [path.join(H.REPO, 'scripts', 'pr-policy.js'), '--check-templates'], { env: nodeEnv, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    check('PR 检查脚本', 'pr-policy.js 自检与 Issue 表单校验全过', policy.status === 0 && tmpl.status === 0, { policy: policy.status, tmpl: tmpl.status, out: `${policy.stdout}${tmpl.stdout}`.slice(-400) });
  } catch (e) {
    check('脚本', '脚本运行出错', false, e.stack || String(e));
  }
  finish();
});
app.on('window-all-closed', () => {});
