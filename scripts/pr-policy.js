'use strict';
/**
 * PR 里要先和维护者商量的改动（CONTRIBUTING.md「要先商量的改动」）：查得出来的几种在这里查，CI 每个 PR 都跑。
 *   - 依赖和打包设置：package-lock.json 里的包、package.json 里除了 version 和 scripts 的任何一项（依赖、build 打包设置、auroraEdition……）
 *   - 新的二进制文件（图片除外）
 *   - src 里新出现的网址主机：启动器会不会去访问它，是隐私和供应链的决定
 *   - 免责声明、品牌配置或隐私承诺（src/main/disclaimer.js、src/shared/brand.js、build/免责声明.txt）
 *   - 认证与权限边界（microsoft.js 的 DEFAULT_CLIENT_ID、preload.js 的 NAMESPACES / EVENTS、issuelink.js）
 *   - 疑似敏感信息或本机绝对路径（私钥、常见令牌、本机用户路径）
 *   - 踩坑检查放宽：基线（scripts/pitfall-baseline.json）变多、pitfall-ok 变多
 *   - CI 已经有了以后，改 CI 和决定检查过不过的脚本（package.json 的 scripts、测试底座也算）
 *   - 改版本号、更新日志：发版时维护者改
 *
 *   node scripts/pr-policy.js [基准提交]          和 origin/main（或指定提交）比较已提交改动（HEAD）
 *   node scripts/pr-policy.js --check-templates   检查 .github/ISSUE_TEMPLATE/*.yml 基本格式与唯一 id
 *   node scripts/pr-policy.js --warn-i18n [提交]  若新增界面中文却未改 tr-en.js，只发警告不阻断
 *   node scripts/pr-policy.js --self-test         在临时仓库里自检全部规则，确认漏报和误报都受控
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

// 不转义中文路径；关掉颜色避免用户 git config 的 color.ui / color.grep=always 破坏计数解析
const git = (cwd, ...args) => execFileSync(
  'git',
  ['-c', 'core.quotePath=false', '-c', 'color.ui=false', '-c', 'color.grep=false', ...args],
  { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
);
const show = (cwd, rev, file) => { try { return git(cwd, 'show', `${rev}:${file}`); } catch { return null; } };
const json = (s) => { try { return s == null ? null : JSON.parse(s); } catch { return null; } };

const IMAGES = /\.(png|jpe?g|gif|webp|ico|bmp|svg)$/i;
const PACKED = /\.(exe|dll|sys|msi|cab|jar|class|node|so|dylib|wasm|zip|7z|rar|gz|tgz|xz|bz2|tar|bin|dat)$|\.min\.(js|css)$/i;
const DISCLAIMER_FILES = new Set(['src/main/disclaimer.js', 'src/shared/brand.js', 'build/免责声明.txt']);
const CI_FILES = /(^|\/)\.gitattributes$|^\.github\/workflows\/|^scripts\/(pr-policy|pitfall-check|undef-check|layer-check|build-credits)\.js$|^scripts\/regress\/(run|harness|editions|cdp|robust-ui|sandbox-run|sandbox-hook|impact)\.js$/;
const HOST = /https?:\/\/([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/gi;
const PLACEHOLDER_USERS = new Set(['user', 'username', 'yourname', 'name', 'runner', 'runneradmin', 'admin', 'administrator', 'owner', 'example', 'test', 'player', 'demo']);

const SECRET_PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, '疑似私钥片段'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{30,}\b/, '疑似 GitHub 令牌'],
  [/\bAKIA[0-9A-Z]{16}\b/, '疑似 AWS 访问密钥'],
  [/\bsk-[A-Za-z0-9_-]{20,}\b/, '疑似 API 密钥（sk-）'],
  [/\$2a\$10\$[A-Za-z0-9./]{40,}/, '疑似 CurseForge API Key'],
];

/** src 下面每个网址主机 -> 出现在哪些文件 */
function hostsAt(cwd, rev) {
  const out = new Map();
  let list = '';
  try { list = git(cwd, 'grep', '-I', '-i', '-o', '-E', 'https?://[A-Za-z0-9.-]+', rev, '--', 'src'); } catch (e) { if (e.status !== 1) throw e; }
  for (const line of list.split(/\r?\n/).filter(Boolean)) {
    const file = line.slice(rev.length + 1).replace(/:https?:\/\/.*$/i, '');
    for (const m of line.matchAll(HOST)) {
      const h = m[1].toLowerCase();
      if (!out.has(h)) out.set(h, new Set());
      out.get(h).add(file);
    }
  }
  return out;
}

/** 依赖一样不一样：package-lock 里不算自己的版本号 */
function lockPackages(s) {
  const lock = json(s);
  if (!lock) return s;
  const pk = { ...(lock.packages || {}) };
  if (pk['']) { pk[''] = { ...pk[''] }; delete pk[''].version; }
  return JSON.stringify({ packages: pk, dependencies: lock.dependencies });
}

/** 每个文件有几行写着 pitfall-ok */
function pitfallOk(cwd, rev) {
  let out = '';
  try { out = git(cwd, 'grep', '-c', 'pitfall-ok', rev, '--', 'src', 'scripts', ':!scripts/pr-policy.js'); } catch (e) { if (e.status !== 1) throw e; }
  return new Map(out.split(/\r?\n/).filter(Boolean).map((l) => { const i = l.lastIndexOf(':'); return [l.slice(rev.length + 1, i), Number(l.slice(i + 1))]; }));
}

function diffLines(cwd, base, file) {
  try {
    return git(cwd, 'diff', '--unified=0', base, 'HEAD', '--', file)
      .split(/\r?\n/)
      .filter((l) => /^[+-]/.test(l) && !/^(?:\+\+\+|---) /.test(l))
      .map((l) => l.slice(1));
  } catch { return []; }
}

function scanSecretsInDiff(cwd, base, add) {
  const raw = git(cwd, 'diff', '--unified=0', base, 'HEAD', '--', '.', ':!scripts/pr-policy.js', ':!scripts/edition.js', ':!scripts/regress');
  let curFile = '';
  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith('+++ b/')) { curFile = line.slice(6); continue; }
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    const text = line.slice(1);
    for (const [re, label] of SECRET_PATTERNS) {
      if (re.test(text)) { add('疑似敏感信息', curFile || '(diff)', label); break; }
    }
    const pm = /(?:[A-Za-z]:\\\\?Users\\\\?|\/(?:Users|home)\/)([A-Za-z0-9._-]{2,})/.exec(text);
    if (pm && !PLACEHOLDER_USERS.has(pm[1].toLowerCase())) {
      add('疑似敏感信息', curFile || '(diff)', `新增行包含本机用户路径（用户目录名 ${pm[1]}）`);
    }
  }
}

function check(cwd, baseArg) {
  let base;
  try { base = git(cwd, 'merge-base', baseArg, 'HEAD').trim(); } catch {
    throw new Error(`找不到这个分支和 ${baseArg} 的共同提交：分支不是从 main 拉的（或者 ${baseArg} 不存在）。从最新的 main 重新拉分支，把自己的提交 cherry-pick 过去`);
  }
  const found = [];
  const add = (kind, file, msg) => found.push({ kind, file, msg });
  const same = base === git(cwd, 'rev-parse', 'HEAD').trim();
  const changed = git(cwd, 'diff', '--name-status', '--no-renames', base, 'HEAD').split(/\r?\n/).filter(Boolean).map((l) => { const [st, ...f] = l.split('\t'); return { st, file: f.join('\t') }; });
  const binary = new Set(git(cwd, 'diff', '--numstat', '--no-renames', base, 'HEAD').split(/\r?\n/).filter((l) => l.startsWith('-\t-\t')).map((l) => l.slice(4)));
  const files = new Set(changed.map((c) => c.file));
  // 目标分支上还没有任何 workflow 时（这个 PR 自己加进 CI 的时候）不算；按目录看，workflow 改名也照样算
  const ciAtBase = git(cwd, 'ls-tree', '--name-only', base, '.github/workflows/').trim() !== '';

  if (files.has('package.json')) {
    const a = json(show(cwd, base, 'package.json')) || {};
    const b = json(show(cwd, 'HEAD', 'package.json')) || {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (JSON.stringify(a[k]) === JSON.stringify(b[k])) continue;
      if (k === 'version') add('版本号和更新日志', 'package.json', `version 从 ${a.version} 改成了 ${b.version}`);
      else if (k === 'scripts') { if (ciAtBase) add('CI 和检查脚本', 'package.json', '「scripts」变了'); }
      else add('依赖和打包', 'package.json', `「${k}」变了`);
    }
  }
  if (files.has('src/renderer/js/home/changelog.js')) add('版本号和更新日志', 'src/renderer/js/home/changelog.js', '改了更新日志');
  if (files.has('package-lock.json') && lockPackages(show(cwd, base, 'package-lock.json')) !== lockPackages(show(cwd, 'HEAD', 'package-lock.json'))) add('依赖和打包', 'package-lock.json', '装的包变了');

  for (const { st, file } of changed) {
    if (st === 'D') continue;
    if (PACKED.test(file) || (binary.has(file) && !IMAGES.test(file))) add('二进制文件', file, st === 'A' ? '新加的' : '改过的');
  }
  if (ciAtBase) for (const { file } of changed) if (CI_FILES.test(file)) add('CI 和检查脚本', file, '改了');

  const before = hostsAt(cwd, base);
  for (const [h, where] of hostsAt(cwd, 'HEAD')) if (!before.has(h)) add('新的网址主机', [...where][0], `${h}（${[...where].join('、')}）`);

  for (const f of DISCLAIMER_FILES) if (files.has(f)) add('免责声明与品牌', f, '改了免责声明、品牌配置或隐私说明');

  if (files.has('src/main/core/auth/microsoft.js')) {
    const touched = diffLines(cwd, base, 'src/main/core/auth/microsoft.js').some((l) => /\bDEFAULT_CLIENT_ID\b/.test(l));
    if (touched) add('认证与接口边界', 'src/main/core/auth/microsoft.js', '改了内置微软 Client ID（DEFAULT_CLIENT_ID）');
  }
  if (files.has('src/main/preload.js')) {
    const touched = diffLines(cwd, base, 'src/main/preload.js').some((l) => /\b(NAMESPACES|EVENTS)\b/.test(l));
    if (touched) add('认证与接口边界', 'src/main/preload.js', '改了 IPC 白名单（NAMESPACES / EVENTS）');
  }
  for (const f of ['src/main/engine/issuelink.js', 'src/edition/public/main/engine/issuelink.js']) {
    if (files.has(f)) add('认证与接口边界', f, '改了反馈 Issue 目标地址');
  }

  scanSecretsInDiff(cwd, base, add);

  if (files.has('scripts/pitfall-baseline.json')) {
    const a = json(show(cwd, base, 'scripts/pitfall-baseline.json')) || {};
    const b = json(show(cwd, 'HEAD', 'scripts/pitfall-baseline.json')) || {};
    for (const [rule, per] of Object.entries(b)) for (const [f, n] of Object.entries(per || {})) {
      const was = (a[rule] && a[rule][f]) || 0;
      if (n > was) add('踩坑检查放宽', 'scripts/pitfall-baseline.json', `「${rule}」在 ${f} 从 ${was} 处变成 ${n} 处`);
    }
  }
  const okBefore = pitfallOk(cwd, base);
  const from = new Map(git(cwd, 'diff', '--name-status', '-M', base, 'HEAD').split(/\r?\n/).filter((l) => l.startsWith('R')).map((l) => { const [, a, b] = l.split('\t'); return [b, a]; }));
  const was = (f) => okBefore.get(from.get(f) || f) || 0;
  for (const [f, n] of pitfallOk(cwd, 'HEAD')) if (n > was(f)) add('踩坑检查放宽', f, `写着 pitfall-ok 的行从 ${was(f)} 处变成 ${n} 处`);
  return { base, found, same };
}

/** 校验 .github/ISSUE_TEMPLATE/*.yml 基本结构和 id 唯一性（无第三方 YAML 依赖） */
function checkTemplates(cwd) {
  const dir = path.join(cwd, '.github', 'ISSUE_TEMPLATE');
  const errs = [];
  if (!fs.existsSync(dir)) return ['缺少 .github/ISSUE_TEMPLATE 目录'];
  const files = fs.readdirSync(dir).filter((f) => /\.(yml|yaml)$/i.test(f));
  if (!files.some((f) => f !== 'config.yml')) errs.push('至少要有一个 Issue 表单');
  const validTypes = new Set(['markdown', 'textarea', 'input', 'dropdown', 'checkboxes', 'upload']);
  for (const f of files) {
    const raw = fs.readFileSync(path.join(dir, f), 'utf8');
    if (/\t/.test(raw)) errs.push(`${f}：YAML 里不能用 Tab 缩进`);
    if (f === 'config.yml') {
      if (!/^blank_issues_enabled:\s*(true|false)\s*$/m.test(raw)) errs.push('config.yml：缺少 blank_issues_enabled');
      const urls = [...raw.matchAll(/^\s*url:\s*(.+)$/gm)].map((m) => m[1].trim());
      if (urls.some((u) => !/^https?:\/\//.test(u))) errs.push('config.yml：contact_links 的 url 必须是 http(s) 链接');
      continue;
    }
    if (!/^name:\s*\S+/m.test(raw)) errs.push(`${f}：缺少 name`);
    if (!/^description:\s*\S+/m.test(raw)) errs.push(`${f}：缺少 description`);
    if (!/^body:\s*$/m.test(raw)) errs.push(`${f}：缺少 body`);
    const types = [...raw.matchAll(/^\s{2}-\s+type:\s*([A-Za-z0-9_-]+)\s*$/gm)].map((m) => m[1]);
    if (!types.length) errs.push(`${f}：body 里没有表单项`);
    for (const tp of types) if (!validTypes.has(tp)) errs.push(`${f}：未知控件类型 ${tp}`);
    const ids = [...raw.matchAll(/^\s{4}id:\s*([A-Za-z0-9_-]+)\s*$/gm)].map((m) => m[1]);
    const seen = new Set();
    for (const id of ids) {
      if (seen.has(id)) errs.push(`${f}：重复的 id ${id}`);
      seen.add(id);
    }
  }
  return errs;
}

/** 改了界面中文文案但没改 tr-en.js 时给出非阻断提醒 */
function warnI18n(cwd, baseArg) {
  let base;
  try { base = git(cwd, 'merge-base', baseArg, 'HEAD').trim(); } catch { return; }
  const files = new Set(git(cwd, 'diff', '--name-only', base, 'HEAD').split(/\r?\n/).filter(Boolean));
  if (!files.size || files.has('src/shared/i18n/tr-en.js')) return;
  const uiFiles = [...files].filter((f) => f.startsWith('src/renderer/js/') && !f.includes('changelog.js'));
  if (!uiFiles.length) return;
  const zhAdded = uiFiles.filter((f) => diffLines(cwd, base, f).some((l) => !/^\s*(\/\/|\/?\*)/.test(l) && /[\u4e00-\u9fff]/.test(l)));
  if (!zhAdded.length) return;
  const msg = `改了 ${zhAdded.join('、')} 的界面代码，但没有同步更新 src/shared/i18n/tr-en.js；如果有新增中文界面文字请补英文译文`;
  console.log(process.env.GITHUB_ACTIONS ? `::warning file=${zhAdded[0]}::${msg}` : `提示：${msg}`);
}

async function selfTest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurora-pr-policy-'));
  const write = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
  const commit = () => { git(dir, 'add', '-A'); git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '--allow-empty', '-m', 'x'); return git(dir, 'rev-parse', 'HEAD').trim(); };
  const pkg = (deps) => JSON.stringify({ name: 'x', version: '1.0.0', devDependencies: deps }, null, 2);
  const lock = (ver, extra) => JSON.stringify({ name: 'x', version: ver, lockfileVersion: 3, packages: { '': { name: 'x', version: ver }, ...extra } });
  const results = [];
  const expect = (name, kinds) => {
    const got = [...new Set(check(dir, base).found.map((x) => x.kind))].sort();
    const ok = JSON.stringify(got) === JSON.stringify([...kinds].sort());
    results.push(ok);
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — 想要 [${kinds}]，查到 [${got}]`}`);
    git(dir, 'reset', '-q', '--hard', base);
  };
  let base;
  try {
    git(dir, 'init', '-q');
    write('package.json', pkg({ electron: '^44.0.0' }));
    write('package-lock.json', lock('1.0.0', { 'node_modules/electron': { version: '44.0.0' } }));
    write('src/main/net.js', "const A = 'https://api.modrinth.com/v2';\n");
    write('src/main/disclaimer.js', "module.exports = ['不收集数据'];\n");
    write('src/shared/brand.js', "module.exports = { name: 'Aurora MC Launcher', dataDirName: 'Aurora Launcher' };\n");
    write('src/main/core/auth/microsoft.js', "const DEFAULT_CLIENT_ID = '00000000-0000-0000-0000-000000000001';\nfunction f() {}\n");
    write('src/main/preload.js', "const NAMESPACES = ['app'];\nconst EVENTS = ['notify'];\nconst x = 1;\n");
    write('src/main/engine/issuelink.js', "module.exports = { issueUrl: () => 'https://example.invalid/issues' };\n");
    write('scripts/pitfall-baseline.json', JSON.stringify({ 直接写文件: { 'src/a.js': 1 } }));
    write('docs/a.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]));
    base = commit();

    write('src/main/net.js', "const A = 'https://api.modrinth.com/v2/project';\n// 不是网址的文字：http 和 https\n"); commit();
    expect('正常改代码、改已有的网址：什么都不报', []);
    write('package.json', JSON.stringify({ name: 'x', version: '1.0.1', devDependencies: { electron: '^44.0.0' } }, null, 2));
    write('package-lock.json', lock('1.0.1', { 'node_modules/electron': { version: '44.0.0' } })); commit();
    expect('改版本号：不算改依赖', ['版本号和更新日志']);
    write('src/renderer/js/home/changelog.js', "module.exports = ['新功能'];\n"); commit();
    expect('改更新日志', ['版本号和更新日志']);
    write('docs/b.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 2])); commit();
    expect('新加图片：不算二进制', []);
    write('package.json', pkg({ electron: '^44.0.0', lodash: '^4.0.0' })); commit();
    expect('package.json 加依赖', ['依赖和打包']);
    write('package-lock.json', lock('1.0.0', { 'node_modules/electron': { version: '44.0.1' } })); commit();
    expect('只改 package-lock 里的包', ['依赖和打包']);
    write('package.json', JSON.stringify({ name: 'x', version: '1.0.0', devDependencies: { electron: '^44.0.0' }, build: { afterPack: 'scripts/hook.js' } }, null, 2)); commit();
    expect('package.json 改打包设置', ['依赖和打包']);
    write('src/bin/helper.exe', 'MZ'); commit();
    expect('加 exe（哪怕是文本内容）', ['二进制文件']);
    write('src/x.dat2', Buffer.from([0, 1, 2, 0, 0, 3])); commit();
    expect('加不认识扩展名的二进制', ['二进制文件']);
    write('src/renderer/vendor/lib.min.js', 'var a=1;'); commit();
    expect('复制进来的压缩过的第三方库', ['二进制文件']);
    write('docs/截图.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 3])); commit();
    expect('中文名字的图片：不算二进制', []);
    write('src/工具.exe', 'MZ'); commit();
    expect('中文名字的 exe', ['二进制文件']);
    write('src/main/stats.js', "fetch('https://telemetry.example.org/v1?id=' + id);\n"); commit();
    expect('src 里新的网址主机', ['新的网址主机']);
    write('src/main/up.js', "get('HTTPS://Evil.Example.org/x');\n"); commit();
    expect('大写的网址也算', ['新的网址主机']);
    write('scripts/notes.md', 'https://telemetry.example.org\n'); commit();
    expect('src 外面的网址不算', []);
    write('src/main/disclaimer.js', "module.exports = ['匿名统计'];\n"); commit();
    expect('改免责声明', ['免责声明与品牌']);
    write('src/shared/brand.js', "module.exports = { name: 'Other', dataDirName: 'Other' };\n"); commit();
    expect('改品牌配置（brand.js）', ['免责声明与品牌']);
    write('src/main/core/auth/microsoft.js', "const DEFAULT_CLIENT_ID = '00000000-0000-0000-0000-000000000002';\nfunction f() {}\n"); commit();
    expect('改 microsoft.js 的 DEFAULT_CLIENT_ID', ['认证与接口边界']);
    write('src/main/core/auth/microsoft.js', "const DEFAULT_CLIENT_ID = '00000000-0000-0000-0000-000000000001';\nfunction f() { return 1; }\n"); commit();
    expect('改 microsoft.js 其他逻辑不误报', []);
    write('src/main/preload.js', "const NAMESPACES = ['app', 'evil'];\nconst EVENTS = ['notify'];\nconst x = 1;\n"); commit();
    expect('改 preload.js 白名单', ['认证与接口边界']);
    write('src/main/engine/issuelink.js', "module.exports = { issueUrl: () => 'https://example.invalid/issues/new' };\n"); commit();
    expect('改 issuelink.js', ['认证与接口边界']);
    write('src/main/leak.js', `const real = '${'AKIA' + 'IOSFODNN7EXAMPLE'}';\n`); commit();
    expect('PR 新增疑似密钥', ['疑似敏感信息']);
    write('src/main/pathleak.js', "const p = 'C:\\\\Users\\\\alice\\\\Desktop';\n"); commit();
    expect('PR 新增本机用户路径', ['疑似敏感信息']);
    write('src/main/pathok.js', "const p = 'C:\\\\Users\\\\YourName\\\\Desktop';\n"); commit();
    expect('占位符用户名 YourName 不误报', []);
    write('.github/workflows/pr-checks.yml', 'name: x\n'); commit();
    expect('目标分支还没有 CI 时加 CI：不报', []);
    write('scripts/pitfall-baseline.json', JSON.stringify({ 直接写文件: { 'src/a.js': 2 } })); commit();
    expect('踩坑基线变多', ['踩坑检查放宽']);
    write('src/main/a.js', 'fs.writeFileSync(p, s); // pitfall-ok：只是缓存\n'); commit();
    expect('多了 pitfall-ok', ['踩坑检查放宽']);
    write('src/main/old.js', 'x(); // pitfall-ok：旧的\n'); base = commit();
    write('src/main/old.js', 'x();\n'); write('src/main/a.js', 'y(); // pitfall-ok：新的\n'); commit();
    expect('删一处 pitfall-ok、别处加一处：总数没变也查得出', ['踩坑检查放宽']);
    git(dir, 'mv', 'src/main/old.js', 'src/main/moved.js'); commit();
    expect('写着 pitfall-ok 的文件改了名字：不报', []);
    write('scripts/pitfall-baseline.json', JSON.stringify({ 直接写文件: {} })); commit();
    expect('踩坑基线变少：不报', []);
    write('.github/workflows/pr-checks.yml', 'name: x\n'); base = commit();
    write('.github/workflows/pr-checks.yml', 'name: y\n'); commit();
    expect('已经有 CI 以后改 CI', ['CI 和检查脚本']);
    write('scripts/pitfall-check.js', '// 少一条规则\n'); commit();
    expect('已经有 CI 以后改检查脚本', ['CI 和检查脚本']);
    write('scripts/regress/cdp.js', '// 放水\n'); commit();
    expect('已经有 CI 以后改 cdp.js 测试底座', ['CI 和检查脚本']);
    write('scripts/regress/editions.js', '// 改差别表\n'); commit();
    expect('已经有 CI 以后改 editions.js 测试底座', ['CI 和检查脚本']);
    write('scripts/regress/unit.js', '// 新的测试\n'); commit();
    expect('加测试：不报', []);
    git(dir, 'mv', '.github/workflows/pr-checks.yml', '.github/workflows/ci.yml'); base = commit();
    write('scripts/pitfall-check.js', '// 又少一条规则\n'); commit();
    expect('workflow 改了名字以后改检查脚本：照样报', ['CI 和检查脚本']);

    write('.github/ISSUE_TEMPLATE/1-a.yml', "name: A\ndescription: D\nbody:\n  - type: upload\n    id: x\n");
    write('.github/ISSUE_TEMPLATE/config.yml', "blank_issues_enabled: true\ncontact_links:\n  - name: R\n    url: https://example.org\n    about: A\n");
    const tOk = checkTemplates(dir).length === 0;
    results.push(tOk);
    console.log(`${tOk ? 'PASS' : 'FAIL'} 模板校验：合法表单通过`);
    write('.github/ISSUE_TEMPLATE/1-a.yml', "name: A\ndescription: D\nbody:\n  - type: badtype\n    id: x\n  - type: input\n    id: x\n");
    const tBad = checkTemplates(dir);
    const tCaught = tBad.length >= 2;
    results.push(tCaught);
    console.log(`${tCaught ? 'PASS' : 'FAIL'} 模板校验：未知类型和重复 id 拦得住`);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }); // 自检清理自己建的临时仓库
  }
  const bad = results.filter((x) => !x).length;
  console.log(`自检：${results.length} 项，失败 ${bad}`);
  process.exitCode = bad ? 1 : 0;
}

const WHY = {
  依赖和打包: '启动器没有运行时依赖，开发依赖只有 Electron 和 electron-builder，每多一个包就多一份要跟着更新的代码；打包设置决定 exe 里装什么、打包时运行什么、数据放在哪个文件夹',
  二进制文件: '仓库里的东西要能从源码看明白；看不了的文件没法审查',
  新的网址主机: '启动器只在玩家用到对应功能时访问第三方服务，没有自己的服务器、不检查更新、没有统计。给玩家点开的链接也会列出来，在 PR 里说明是哪一种',
  免责声明与品牌: '免责声明、brand.js 和打包免责声明写的是对玩家的承诺（不收集数据、与 Mojang 和微软无关）与不可改的数据目录名',
  认证与接口边界: '内置微软 Client ID、preload IPC 白名单和反馈仓库链接涉及账户与窗口权限边界，必须经过维护者确认',
  疑似敏感信息: '公开仓库和 PR 里不能出现令牌、私钥或本机绝对路径',
  踩坑检查放宽: '基线和 pitfall-ok 只许减少；新出现的命中要么改掉，要么在 PR 里逐条说明为什么没问题',
  'CI 和检查脚本': 'PR 跑的是它自己的那一份 CI 和检查脚本，改了可以让自己的检查变绿，要维护者先看',
  版本号和更新日志: '发版时维护者改，PR 里不要改',
};

function main() {
  const arg = process.argv[2];
  const cwd = path.resolve(__dirname, '..');
  if (arg === '--self-test') { selfTest().catch((e) => { console.log(e.stack); process.exitCode = 1; }); return; }
  if (arg === '--check-templates') {
    const errs = checkTemplates(cwd);
    if (errs.length) { console.log(`Issue 模板检查失败：\n- ${errs.join('\n- ')}`); process.exitCode = 1; }
    else console.log('Issue 模板检查通过');
    return;
  }
  if (arg === '--warn-i18n') { warnI18n(cwd, process.argv[3] || 'origin/main'); return; }
  let base; let found; let same;
  try { ({ base, found, same } = check(cwd, arg || 'origin/main')); } catch (e) { console.log(`PR 检查：${e.message}`); process.exitCode = 1; return; }
  if (same) { console.log(`PR 检查：HEAD 就是 ${arg || 'origin/main'}，没有可比的提交。如果你是在 fork 的 main 上直接提交的，从 main 拉一个新分支再推`); return; }
  if (!found.length) { console.log(`PR 检查：和 ${base.slice(0, 10)} 比，没有要先商量的改动`); return; }
  console.log(`PR 检查：和 ${base.slice(0, 10)} 比，有 ${found.length} 处要处理（CONTRIBUTING.md「要先商量的改动」）：\n`);
  for (const [kind, why] of Object.entries(WHY)) {
    const mine = found.filter((x) => x.kind === kind);
    if (!mine.length) continue;
    console.log(`【${kind}】${why}`);
    for (const x of mine) {
      console.log(`  ${x.file}：${x.msg}`);
      if (process.env.GITHUB_ACTIONS) console.log(`::error file=${x.file}::${kind}：${x.msg}。${why}`);
    }
  }
  console.log('\n版本号、更新日志：改回去。其他的：维护者已经在 issue 里同意过，就在 PR 描述里链接那个 issue，这一项红着交给维护者看；还没问过，先开 issue。');
  process.exitCode = 1;
}

main();
