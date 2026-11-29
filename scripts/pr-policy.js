'use strict';
/**
 * PR 里要先和维护者商量的改动（CONTRIBUTING.md「先商量」）：查得出来的几种在这里查，CI 每个 PR 都跑。
 *   - 依赖和打包设置：package-lock.json 里的包、package.json 里除了 version 和 scripts 的任何一项（依赖、build 打包设置、auroraEdition……）
 *   - 新的二进制文件（图片除外）
 *   - src 里新出现的网址主机：启动器会不会去访问它，是隐私和供应链的决定
 *   - 改了免责声明（src/main/disclaimer.js）：那里写着对玩家的承诺
 *   - 踩坑检查放宽了：基线（scripts/pitfall-baseline.json）变多、pitfall-ok 变多
 *   - CI 已经有了以后，改 CI 和决定检查过不过的脚本（package.json 的 scripts 也算）：PR 跑的是它自己的那一份，改了就能让自己变绿
 *   - 改版本号、更新日志：发版时维护者改
 * 查到了不等于不能合并：维护者在 issue 里同意过的，PR 里链接那个 issue，由维护者看。
 *
 *   node scripts/pr-policy.js              和 origin/main 比（从分叉的地方算，只看这个分支自己的提交）
 *   node scripts/pr-policy.js <提交>       和这个提交比
 *   node scripts/pr-policy.js --self-test  在临时仓库里造每一种改动，确认都查得出来、正常改动不误报
 * 查的是已经提交的内容（HEAD），没提交的改动不算。
 * shortcut: 网址只认写成 http(s):// 开头的字面量；只写主机名的字符串（例如 'curse.tools'）和用模板字符串拼出来的主机查不到，靠审查
 * shortcut: pitfall-ok 按文件数行数；在已经写着 pitfall-ok 的那一行里加新代码查不到，靠审查
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

// 不转义中文路径（默认会写成 "\346\210\252..."，扩展名就认不出来了）；不带颜色和行号（用户的 color.grep、grep.lineNumber、grep.column 会改输出的格式）
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.quotePath=false', '-c', 'color.ui=false', '-c', 'color.grep=false', '-c', 'grep.lineNumber=false', '-c', 'grep.column=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
const show = (cwd, rev, file) => { try { return git(cwd, 'show', `${rev}:${file}`); } catch { return null; } };
const json = (s) => { try { return s == null ? null : JSON.parse(s); } catch { return null; } };

const IMAGES = /\.(png|jpe?g|gif|webp|ico|bmp)$/i;
// 不管 git 认不认成二进制都算：能运行的、装着别的东西的
const PACKED = /\.(exe|dll|sys|msi|cab|jar|class|node|so|dylib|wasm|zip|7z|rar|gz|tgz|xz|bz2|tar|bin|dat)$|\.min\.(js|css)$/i;
// 测试脚本本身照常审查；这几个决定整次检查过不过。.gitattributes 决定 git 把哪些文件当二进制（上面的检查靠它认）
const CI_FILES = /(^|\/)\.gitattributes$|^\.github\/workflows\/|^scripts\/(pr-policy|pitfall-check|undef-check|layer-check|build-credits)\.js$|^scripts\/regress\/(run|harness)\.js$/;
const HOST = /https?:\/\/([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/gi; // net.js 也不分大小写

/** src 下面每个网址主机 → 出现在哪些文件 */
function hostsAt(cwd, rev) {
  const out = new Map();
  let list = '';
  try { list = git(cwd, 'grep', '-I', '-i', '-o', '-E', 'https?://[A-Za-z0-9.-]+', rev, '--', 'src'); } catch (e) { if (e.status !== 1) throw e; } // 1 = 一个都没有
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

/** 依赖一样不一样：package-lock 里不算自己的版本号（发版时会变） */
function lockPackages(s) {
  const lock = json(s);
  if (!lock) return s;
  const pk = { ...(lock.packages || {}) };
  if (pk['']) { pk[''] = { ...pk[''] }; delete pk[''].version; }
  return JSON.stringify({ packages: pk, dependencies: lock.dependencies });
}

/** 每个文件有几行写着 pitfall-ok（踩坑检查跳过这些行） */
function pitfallOk(cwd, rev) {
  let out = '';
  try { out = git(cwd, 'grep', '-c', 'pitfall-ok', rev, '--', 'src', 'scripts', ':!scripts/pr-policy.js'); } catch (e) { if (e.status !== 1) throw e; }
  return new Map(out.split(/\r?\n/).filter(Boolean).map((l) => { const i = l.lastIndexOf(':'); return [l.slice(rev.length + 1, i), Number(l.slice(i + 1))]; }));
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
    // build 决定 exe 里装什么、打包时运行什么代码；auroraEdition 决定数据放在哪个文件夹
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (JSON.stringify(a[k]) === JSON.stringify(b[k])) continue;
      if (k === 'version') add('版本号和更新日志', 'package.json', `version 从 ${a.version} 改成了 ${b.version}`);
      else if (k === 'scripts') { if (ciAtBase) add('CI 和检查脚本', 'package.json', '「scripts」变了'); } else add('依赖和打包', 'package.json', `「${k}」变了`);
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

  if (files.has('src/main/disclaimer.js')) add('免责声明', 'src/main/disclaimer.js', '改了免责声明或隐私说明');

  if (files.has('scripts/pitfall-baseline.json')) {
    const a = json(show(cwd, base, 'scripts/pitfall-baseline.json')) || {};
    const b = json(show(cwd, 'HEAD', 'scripts/pitfall-baseline.json')) || {};
    for (const [rule, per] of Object.entries(b)) for (const [f, n] of Object.entries(per || {})) {
      const was = (a[rule] && a[rule][f]) || 0;
      if (n > was) add('踩坑检查放宽', 'scripts/pitfall-baseline.json', `「${rule}」在 ${f} 从 ${was} 处变成 ${n} 处`);
    }
  }
  const okBefore = pitfallOk(cwd, base);
  // 挪了位置、改了名字的文件按原来的名字比
  const from = new Map(git(cwd, 'diff', '--name-status', '-M', base, 'HEAD').split(/\r?\n/).filter((l) => l.startsWith('R')).map((l) => { const [, a, b] = l.split('\t'); return [b, a]; }));
  const was = (f) => okBefore.get(from.get(f) || f) || 0;
  for (const [f, n] of pitfallOk(cwd, 'HEAD')) if (n > was(f)) add('踩坑检查放宽', f, `写着 pitfall-ok 的行从 ${was(f)} 处变成 ${n} 处`);
  return { base, found, same };
}

async function selfTest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aurora-pr-policy-'));
  const write = (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); };
  const commit = () => { git(dir, 'add', '-A'); git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '--allow-empty', '-m', 'x'); return git(dir, 'rev-parse', 'HEAD').trim(); };
  const pkg = (deps) => JSON.stringify({ name: 'x', version: '1.0.0', devDependencies: deps }, null, 2);
  const lock = (ver, extra) => JSON.stringify({ name: 'x', version: ver, lockfileVersion: 3, packages: { '': { name: 'x', version: ver }, ...extra } });
  const results = [];
  const expect = (name, kinds) => {
    const got = check(dir, base).found.map((x) => x.kind).sort();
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
    expect('改免责声明', ['免责声明']);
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
    write('scripts/regress/run.js', '// 永远通过\n'); commit();
    expect('已经有 CI 以后改测试入口', ['CI 和检查脚本']);
    write('.gitattributes', '*.blob diff\n'); commit();
    expect('已经有 CI 以后改 .gitattributes', ['CI 和检查脚本']);
    write('scripts/build-credits.js', '// 不生成了\n'); commit();
    expect('已经有 CI 以后改 build-credits.js', ['CI 和检查脚本']);
    write('scripts/regress/harness.js', '// 结果都记成通过\n'); commit();
    expect('已经有 CI 以后改记结果的 harness.js', ['CI 和检查脚本']);
    write('package.json', JSON.stringify({ name: 'x', version: '1.0.0', devDependencies: { electron: '^44.0.0' }, scripts: { test: 'echo ok' } }, null, 2)); commit();
    expect('已经有 CI 以后改 package.json 的 scripts', ['CI 和检查脚本']);
    write('scripts/regress/unit.js', '// 新的测试\n'); commit();
    expect('加测试：不报', []);
    git(dir, 'mv', '.github/workflows/pr-checks.yml', '.github/workflows/ci.yml'); base = commit();
    write('scripts/pitfall-check.js', '// 又少一条规则\n'); commit();
    expect('workflow 改了名字以后改检查脚本：照样报', ['CI 和检查脚本']);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }); // 自己建的临时仓库；不用 rmSync（删中文目录崩过，见 pitfall-check.js）
  }
  const bad = results.filter((x) => !x).length;
  console.log(`自检：${results.length} 项，失败 ${bad}`);
  process.exitCode = bad ? 1 : 0;
}

const WHY = {
  依赖和打包: '启动器没有运行时依赖，开发依赖只有 Electron 和 electron-builder，每多一个包就多一份要跟着更新的代码；打包设置决定 exe 里装什么、打包时运行什么、数据放在哪个文件夹',
  二进制文件: '仓库里的东西要能从源码看明白；看不了的文件没法审查',
  新的网址主机: '启动器只在玩家用到对应功能时访问第三方服务，没有自己的服务器、不检查更新、没有统计。给玩家点开的链接也会列出来，在 PR 里说明是哪一种',
  免责声明: '免责声明写的是对玩家的承诺（不收集数据、没有后台服务器、不检测更新、与 Mojang 和微软无关），改它是改规矩',
  踩坑检查放宽: '基线和 pitfall-ok 只许减少；新出现的命中要么改掉，要么在 PR 里逐条说明为什么没问题',
  'CI 和检查脚本': 'PR 跑的是它自己的那一份 CI 和检查脚本，改了可以让自己的检查变绿，要维护者先看',
  版本号和更新日志: '发版时维护者改，PR 里不要改',
};

function main() {
  const arg = process.argv[2];
  if (arg === '--self-test') { selfTest().catch((e) => { console.log(e.stack); process.exitCode = 1; }); return; }
  const cwd = path.resolve(__dirname, '..');
  let base; let found; let same;
  try { ({ base, found, same } = check(cwd, arg || 'origin/main')); } catch (e) { console.log(`PR 检查：${e.message}`); process.exitCode = 1; return; }
  // 推送到 main 本身时就是这样（上游发版），不算错；在 fork 的 main 上直接提交的贡献者，看这一行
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
