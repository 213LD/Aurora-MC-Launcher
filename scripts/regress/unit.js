'use strict';
/**
 * 纯逻辑的单元测试（2.0.0-pre8 之后，全面测试中优先级）。比端到端快得多，边界也容易覆盖。
 * electron scripts/regress/unit.js all（npm test 里跑）
 */
const path = require('path');
const { app } = require('electron');
const H = require('./harness');

const { setup, core, check, finish } = H;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** 一张表：[输入, 期望]，全对才算过，错了列出来 */
function table(id, name, fn, rows) {
  const bad = [];
  for (const [input, want] of rows) {
    let got;
    try { got = fn(...(Array.isArray(input) ? input : [input])); } catch (e) { got = `抛错：${e.message}`; }
    if (!same(got, want)) bad.push({ input, want, got });
  }
  check(id, `${name}（${rows.length} 条）`, bad.length === 0, bad.slice(0, 4));
}
const throws = (fn) => (...a) => { try { fn(...a); return false; } catch { return true; } };

app.whenReady().then(async () => {
  const { root } = setup('unit');
  const base = path.join(root, 'r');
  const { cmpMc } = require(path.join(H.REPO, 'src', 'shared', 'mcver'));
  const rules = require(path.join(H.REPO, 'src', 'shared', 'pathrules'));
  const util = core('util');
  const fo = core('fileops');
  const envelope = core('envelope');
  const versions = core('versions');
  const javafit = core('javafit');
  const fmt = core('optionsfmt');
  const ts = core('troubleshoot');

  table('版本比较', 'Minecraft 版本比较', cmpMc, [
    [['1.20.1', '1.20.1'], 0], [['1.20.1', '1.20'], 1], [['1.20', '1.20.1'], -1], [['1.9', '1.10'], -1], [['1.8.9', '1.12.2'], -1], [['1.21-pre1', '1.21'], 0],
    [['26.3', '1.21.5'], 1], [['1.21.5', '26.3'], -1], [['24w14a', '1.20.4'], 1], [['b1.7.3', '1.0'], -1], [['rd-132211', '1.0'], -1],
  ]);
  table('版本比较', '启动器版本比较（pre、rc、正式）', envelope.cmpVer, [
    [['2.0.0-pre1', '2.0.0-pre2'], -1], [['2.0.0-pre10', '2.0.0-pre9'], 1], [['2.0.0-rc1', '2.0.0-pre9'], 1], [['2.0.0', '2.0.0-rc9'], 1], [['1.10.10', '1.9.9'], 1], [['1.10.10', '2.0.0-pre1'], -1], [['2.0.0', '2.0.0'], 0],
  ]);

  // ── 两个版本（内部 2.x ↔ 公开 1.x，shared/edition.js；导出文件里的版本比较，engine/envelope.js）──
  // 按这份代码是哪个版本（editions.js）来造「自己」和「另一个版本」导出的文件，两个版本里都跑
  {
    const ED = require('./editions');
    const EV = require(path.join(H.REPO, 'src', 'shared', 'edition'));
    table('两个版本', '版本号换算：内部 → 公开', EV.toPublic, [['2.0.0', '1.0.0'], ['2.0.1', '1.0.1'], ['2.3.0-rc1', '1.3.0-rc1'], ['10.2.3', '9.2.3'], ['', ''], ['abc', 'abc']]);
    table('两个版本', '版本号换算：公开 → 内部，换回去不变', (v) => [EV.toInternal(v), EV.toPublic(EV.toInternal(v))], [['1.0.0', ['2.0.0', '1.0.0']], ['1.4.2-pre3', ['2.4.2-pre3', '1.4.2-pre3']], ['9.0.0', ['10.0.0', '9.0.0']]]);
    table('两个版本', '放在一起比之前换成内部写法（没写版本的文件是公开以前的内部版）', (v, e) => EV.comparable(v, e), [[['1.0.0', 'public'], '2.0.0'], [['2.0.0', 'internal'], '2.0.0'], [['2.0.0-rc16', undefined], '2.0.0-rc16']]);
    const pkgVer = JSON.parse(require('fs').readFileSync(path.join(H.REPO, 'package.json'), 'utf8')).version;
    const keepVer = app.getVersion;
    app.getVersion = () => pkgVer; // 打包后 getVersion 就是 package.json 的版本；直接用 electron 跑脚本时不是
    try {
      const me = ED.name; const other = ED.PUBLIC ? 'internal' : 'public';
      const internalNow = EV.comparable(pkgVer, me); // 这份代码换成内部写法
      const as = (edition, internalVer) => (edition === 'public' ? EV.toPublic(internalVer) : internalVer);
      const bump = (v) => v.replace(/^(\d+)\.(\d+)\..*$/, (m, a, b) => `${a}.${+b + 1}.0`);
      const fileOf = (edition, app) => { const f = JSON.parse(envelope.seal('mod-list', { x: 1 })); f.app = app; if (edition) f.edition = edition; else delete f.edition; return JSON.stringify(f); };
      const warned = (txt) => (envelope.open(txt, 'mod-list').problems || []).map((p) => p.code);
      const sealed = JSON.parse(envelope.seal('mod-list', { x: 1 }));
      check('两个版本', `导出的文件写着是哪个版本（${me}），版本号是这份代码自己的`, sealed.edition === me && sealed.app === pkgVer, { edition: sealed.edition, app: sealed.app });
      const rows = [
        ['同一个版本、同一个号', fileOf(me, pkgVer), []],
        [`另一个版本（${other}）的同一份代码`, fileOf(other, as(other, internalNow)), []],
        [`另一个版本（${other}）更新的代码`, fileOf(other, as(other, bump(internalNow))), ['newerApp']],
        ['公开以前的内部版文件（没写 edition）、比现在旧', fileOf(null, '2.0.0-rc16'), []],
        ['公开以前的内部版文件（没写 edition）、比现在新', fileOf(null, bump(internalNow)), ['newerApp']],
      ];
      const bad = rows.filter(([, txt, want]) => JSON.stringify(warned(txt).filter((c) => c === 'newerApp')) !== JSON.stringify(want)).map(([n, txt]) => ({ n, got: warned(txt) }));
      check('两个版本', `导入另一个版本导出的文件：按同一种写法比版本，同一份代码不提示「更新的启动器」，真的更新才提示（${rows.length} 条）`, !bad.length, bad);
      const t = JSON.parse(fileOf(me, pkgVer)); t.edition = other;
      check('两个版本', '「哪个版本」不算进校验值：老版本的启动器不认识这一项，打开新文件不会说被改过', !warned(JSON.stringify(t)).includes('hash'), warned(JSON.stringify(t)));
    } finally { app.getVersion = keepVer; }
  }

  table('路径', '配置 id 只能是一层名字：能过的', (x) => fo.oneSegment(x), [['1.20.1', '1.20.1'], ['My Profile', 'My Profile'], ['我的配置', '我的配置'], ['a.b-c_d', 'a.b-c_d'], ['😀', '😀']]);
  table('路径', '配置 id 只能是一层名字：要拦的', throws((x) => fo.oneSegment(x)), [
    ['', true], ['.', true], ['..', true], ['...', true], ['.. ', true], [' ', true], ['a/b', true], ['a\\b', true], ['C:', true], ['a:b', true], ['a\0b', true], ['x'.repeat(256), true], [null, true], [undefined, true], [5, true], [{}, true], [[['a']], true],
  ]);
  table('路径', '别人给的相对路径：能过的', (x) => path.relative(base, fo.safeJoin(base, x)).split(path.sep).join('/'), [['a', 'a'], ['a/b/c.txt', 'a/b/c.txt'], ['a\\b', 'a/b'], ['./a', 'a'], ['a/./b', 'a/b'], ['世界/level.dat', '世界/level.dat']]);
  table('路径', '别人给的相对路径：要拦的', throws((x) => fo.safeJoin(base, x)), [
    ['', true], ['.', true], ['..', true], ['../x', true], ['..\\x', true], ['a/../../x', true], ['.. /x', true], ['.../x', true], ['C:\\x', true], ['C:x', true], ['/x', true], ['\\x', true], ['\\\\srv\\share', true], ['CON', true], ['a/NUL.txt', true], ['a\0b', true], [`${'x'.repeat(256)}/y`, true],
  ]);
  table('路径', 'under：在不在里面', (p, b) => fo.under(path.join(base, p), path.join(base, b)), [
    [['backups/a', 'backups'], true], [['backups', 'backups'], true], [['backups2/a', 'backups'], false], [['a', 'a/b'], false], [['BACKUPS/a', 'backups'], true],
  ]);
  // 崩溃原因：显卡不支持 OpenGL 的几种日志原话（rc11：真实启动 Forge 时碰到，游戏窗口开在远程控制软件的虚拟显示器上，
  // 以前的提示只说更新驱动）。提示里要提到远程控制这种情况
  const crashHint = (line) => { const r = core('launcher').CRASH_RULES.find(([re]) => re.test(line)); return r ? r[1] : ''; };
  table('崩溃原因', '显卡驱动不支持 OpenGL：认得出，而且提到远程控制软件的虚拟显示器', (x) => { const m = crashHint(x); return /不支持 OpenGL/.test(m) && /远程控制/.test(m) && /虚拟显示器/.test(m); }, [
    ['Trying 4.6: GLFW error: [0x10006]WGL: The driver does not appear to support OpenGL', true],
    ['GLFW error 65542: WGL: The driver does not appear to support OpenGL.', true],
    ['Pixel format not accelerated', true],
    ['[Render thread/INFO]: Backend library: LWJGL version 3.3.1 build 7', false],
  ]);
  // 崩溃原因规则的样本都是公开 issue 里的原文，来源写在每条上面（GitHub 的 仓库#编号）。期望值是命中的「全部」规则，
  // 所以每条新规则也在别的规则的样本和正常日志上试过：不该命中的地方不命中
  const crashHits = (text) => core('launcher').CRASH_RULES.filter(([re]) => re.test(text)).map(([, m]) => m.split('：')[0]);
  table('崩溃原因', 'JVM 崩溃、磁盘满、加载器版本、ID 上限、文件被占用：真实日志认得出，别的日志不误报', crashHits, [
    // AMD：IrisShaders/Iris#2370
    [['# Problematic frame:',
      '# C  [atio6axx.dll+0x346fb0]'].join('\n'), ['显卡驱动崩溃']],
    // NVIDIA：CaffeineMC/sodium#1651
    [['# Problematic frame:',
      '# C  [nvoglv64.dll+0x1855fc0]'].join('\n'), ['显卡驱动崩溃']],
    // Intel：BlueStaggo/Beta1.8.X#5
    [['# Problematic frame:',
      '# C  [ig9icd64.dll+0x14e053]'].join('\n'), ['显卡驱动崩溃']],
    // Intel 的另一个文件名：adoptium/adoptium-support#1167
    [['# Problematic frame:',
      '# C  [ig75icd64.dll+0x1a1db6]'].join('\n'), ['显卡驱动崩溃']],
    // 中文 Windows 上启动器收到的整段输出：前面那行 latest.log 被占用不是原因，后面崩在 AMD 驱动里。Meloong-Git/PCL#4515
    [['2024-08-10 16:54:59,637 main ERROR Unable to delete file C:\\Users\\atar\\Desktop\\PCL\\.minecraft\\logs\\latest.log: java.nio.file.FileSystemException C:\\Users\\atar\\Desktop\\PCL\\.minecraft\\logs\\latest.log: 另一个程序正在使用此文件，进程无法访问。',
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#',
      '#  EXCEPTION_ACCESS_VIOLATION (0xc0000005) at pc=0x00007ff8cd763365, pid=13088, tid=0x0000000000002e04',
      '#',
      '# JRE version: Java(TM) SE Runtime Environment (8.0_421) (build 1.8.0_421-b09)',
      '# Java VM: Java HotSpot(TM) Server VM (25.421-b09 mixed mode windows-amd64 compressed oops)',
      '# Problematic frame:',
      '# C  [atio6axx.dll+0x2153365]'].join('\n'), ['显卡驱动崩溃']],
    // 出错的不是显卡驱动：CaffeineMC/sodium#1894
    [['# Problematic frame:',
      '# C  [jemalloc.dll+0x1c706]'].join('\n'), ['Java 虚拟机崩溃']],
    // 正常的日志里也会出现驱动文件名（Sodium 启动时列出显卡）：KiltMC/Kilt-Archive#116
    ['[21:15:10] [main/INFO] (Sodium-GraphicsAdapterProbe) Found graphics adapter: AdapterInfo{vendor=INTEL, description=\'Intel(R) UHD Graphics 620\', adapterType=0x0000032B, openglIcdFilePath=\'C:\\Windows\\System32\\DriverStore\\FileRepository\\iigd_dch.inf_amd64_8b084a4c4c96a30f\\ig9icd64.dll\', openglIcdVersion=31.0.101.2121}', []],
    // 磁盘满了，表面上是本地库加载失败：MultiMC/Launcher#3590
    ['Caused by: java.lang.UnsatisfiedLinkError: Could not load library. Reasons: [no jansi in java.library.path, There is not enough space on the disk]', ['磁盘空间不足', '本地库加载失败']],
    // 中文 Windows 上 JVM 的原话（来自 IDE 插件的报错，不是 Minecraft 日志）：YiiGuxing/TranslationPlugin#5880
    ['java.io.IOException: 磁盘空间不足', ['磁盘空间不足']],
    // Forge：Gu-ZT/Curtain#140
    ['[08:53:18] [main/ERROR] [ne.mi.fm.lo.LanguageLoadingProvider/LOADING]: Missing language javafml version [47,) wanted by curtain-mc1.19.2-1.3.2.jar, found 43', ['Mod 需要的加载器版本不对']],
    // NeoForge：OneLemonyBoi/MiniUtilities#158
    ['[09:37:35] [main/ERROR]: Missing language javafml version [47,) wanted by miniutilities-4.1.0.jar, found 2.0', ['Mod 需要的加载器版本不对']],
    // Kotlin for Forge：Skilles/MobMincer#5
    ['[15Jan2024 14:54:56.085] [main/ERROR] [net.minecraftforge.fml.loading.LanguageLoadingProvider/LOADING]: Missing language kotlinforforge version [4.7,) wanted by mobmincer-1.0.2-1.20.2.jar, found 4.3.0', ['Mod 需要的加载器版本不对']],
    // FTBTeam/FTB-ProjectEX#116
    ['java.lang.RuntimeException: Invalid id 4096 - maximum id range exceeded.', ['Mod 加的内容超过了 ID 上限']],
    // rwtema/Extra-Utilities-2-Source#439
    ['Caused by: java.lang.RuntimeException: Invalid id 256 - maximum id range exceeded.', ['Mod 加的内容超过了 ID 上限']],
    // 崩溃报告开头（中间的 at … 堆栈行省略）：FTBTeam/FTB-Modpack-Issues#4870
    [['--- Minecraft Crash Report ----',
      '// I let you down. Sorry :(',
      '',
      'Time: 3/5/24, 1:54 PM',
      'Description: Exception in server tick loop',
      '',
      'com.electronwill.nightconfig.core.io.WritingException: An I/O error occured',
      'Caused by: java.nio.file.FileSystemException: C:\\Users\\gpuli\\AppData\\Local\\.ftba\\instances\\06fadcd9-837a-44ed-ae6d-309fba6b98f0\\saves\\New World\\serverconfig\\computercraft-server.toml: The process cannot access the file because it is being used by another process',
      '',
      'A detailed walkthrough of the error, its code path and all known details is as follows:'].join('\n'), ['文件被占用']],
    // 崩溃的是区块生成；latest.log 被占用那行在崩溃报告外面，不是原因（中间的 at … 省略）：wonderfulaichen/Epic-Terrain#19
    [['2026-07-17T02:15:51.302592400Z main ERROR Unable to delete file D:\\0.mc\\.minecraft\\versions\\1.21.11\\logs\\latest.log: java.nio.file.FileSystemException D:\\0.mc\\.minecraft\\versions\\1.21.11\\logs\\latest.log: 另一个程序正在使用此文件，进程无法访问。',
      '---- Minecraft Crash Report ----',
      '// Who set us up the TNT?',
      '',
      'Time: 2026-07-17 10:16:43',
      'Description: Exception generating new chunk',
      '',
      'java.lang.IllegalStateException: Requested chunk unavailable during world generation',
      'A detailed walkthrough of the error, its code path and all known details is as follows:'].join('\n'), []],
    // 正常进到主菜单的日志：CaffeineMC/sodium#4002
    [['[15:37:05] [Render thread/INFO]: OpenGL Vendor: NVIDIA Corporation',
      '[15:37:05] [Render thread/INFO]: OpenGL Renderer: NVIDIA GeForce RTX 4060/PCIe/SSE2',
      '[15:37:05] [Render thread/INFO]: OpenGL Version: 3.3.0 NVIDIA 610.88',
      '[15:37:05] [Render thread/INFO]: Modifying OpenGL context to apply workarounds for the NVIDIA graphics driver...',
      '[15:37:05] [Render thread/INFO]: Enabling GL_DEBUG_OUTPUT_SYNCHRONOUS to force the NVIDIA driver to disable threaded command submission',
      '[15:37:06] [Render thread/INFO]: OpenAL initialized on device OpenAL Soft on 스피커(Realtek(R) Audio)',
      '[15:37:06] [Render thread/INFO]: Sound engine started',
      '[15:37:06] [Render thread/INFO]: Created: 512x256x0 minecraft:textures/atlas/particles.png-atlas'].join('\n'), []],
    // 开了 -Dorg.lwjgl.util.Debug=true 的正常输出（Axolotl-Launcher/Axolotl#244 评论的截图里，这几行被当成了崩溃特征）
    ['libglfw.so not found in java.library.path=/home/{COMPUTER_USERNAME}/.local/share/red.ghs.axolotl/meta/natives/26.2-0.19.5/java', []],
    ['Loaded from system paths: /imc/games/opt/glfw-preedit/libglfw.so', []],
  ]);
  const earlyWarn = Array.from({ length: 200 }, (_, k) => `[12:00:00] [main/INFO]: line ${k}`);
  earlyWarn[5] = '[main/WARN]: Error loading class: net/example/Inner (java.lang.ClassNotFoundException: net.example.Inner)';
  const ranked = core('launcher').matchCrashRules(earlyWarn.join('\n'), '---- Minecraft Crash Report ----\njava.lang.Throwable: Manually triggered debug crash');
  check('崩溃原因排序', '启动期无害警告不会排在崩溃报告里的真正原因前面', /^手动触发的调试崩溃/.test(ranked[0] || ''), ranked);
  const srvCrash = core('server/crash').analyze;
  check('服务端崩溃', '磁盘满、文件被占用（只在崩溃报告内）、JVM 崩溃都能认出',
    srvCrash('java.io.IOException: 磁盘空间不足').some((x) => x.code === 'disk-full')
    && srvCrash('# Problematic frame:\n# C  [jemalloc.dll+0x10]').some((x) => x.code === 'jvm-crash')
    && srvCrash('---- Minecraft Crash Report ----\nbeing used by another process\nA detailed walkthrough of the error').some((x) => x.code === 'file-locked')
    && !srvCrash('Unable to delete latest.log: being used by another process\n---- Minecraft Crash Report ----\nA detailed walkthrough of the error').some((x) => x.code === 'file-locked'),
    srvCrash('java.io.IOException: 磁盘空间不足'));
  table('路径', '网络给的文件名只留最后一段', (x) => fo.fileNameOnly(x), [['a.jar', 'a.jar'], ['../../a.jar', 'a.jar'], ['a\\b\\c.jar', 'c.jar'], ['a:b?.jar', 'a_b_.jar']]);
  table('名字', '不能用的配置名', (x) => !!rules.problemText(x, { max: 80 }), [['正常', false], ['a b', false], ['CON', true], ['nul.txt', true], ['a;b', true], ['a/b', true], ['x.', true], ['x ', true], ['x'.repeat(81), true]]);
  table('名字', 'safeName 不留非法字符', (x) => rules.nameProblem(rules.safeName(x, {}), {}) === null || !rules.nameProblem(rules.safeName(x, {}), {}), [['a/b', true], ['a:b*c?', true], ['CON', true], ['..', true], ['x.', true], ['', true]]);
  table('名字', '按字符截断不切坏 emoji', (s, n) => rules.cutChars(s, n), [[['😀😀😀', 2], '😀😀'], [['abc', 5], 'abc']]);

  table('参数', '拆 JVM 参数', util.splitArgs, [
    ['', []], ['-Xmx1G', ['-Xmx1G']], ['-Xmx1G -Xms1G', ['-Xmx1G', '-Xms1G']], ['  -a   -b  ', ['-a', '-b']], ['"-Dx=a b" -c', ['-Dx=a b', '-c']], ["-D'a b'", ['-Da b']],
  ]);
  table('库', 'Maven 坐标', util.mavenPath, [
    ['a.b:c:1', 'a/b/c/1/c-1.jar'], ['a.b:c:1:natives', 'a/b/c/1/c-1-natives.jar'], ['a.b:c:1@zip', 'a/b/c/1/c-1.zip'],
  ]);
  table('规则', '版本文件的系统规则', (r, f, arch) => versions.ruleAllows(r, f, arch), [
    [[undefined], true], [[[]], true],
    [[[{ action: 'allow' }]], true], [[[{ action: 'disallow' }]], false],
    [[[{ action: 'allow', os: { name: 'windows' } }]], true], [[[{ action: 'allow', os: { name: 'osx' } }]], false],
    [[[{ action: 'allow' }, { action: 'disallow', os: { name: 'windows' } }]], false],
    [[[{ action: 'allow', features: { is_demo_user: true } }], {}], false], [[[{ action: 'allow', features: { has_custom_resolution: true } }], { has_custom_resolution: true }], true],
    [[[{ action: 'allow', os: { arch: 'x86' } }], {}, 'x64'], false],
  ]);
  table('Java', '从版本范围算最低 Java', javafit.minMajor, [
    [[['>=17']], 17], [[['>=1.8']], 8], [[['8']], 8], [[['17', '21']], 17], [[['*']], 0], [[[]], 0], [[undefined], 0], [[['abc']], 0],
  ]);
  check('Java', '崩溃日志认得出要更高的 Java', (javafit.fromLog('net/x/Y has been compiled by a more recent version of the Java Runtime (class file version 65.0), this version of the Java Runtime only recognizes class file versions up to 61.0', []) || {}).type !== undefined);

  table('游戏选项', 'options.txt 读写来回不变', (text) => fmt.serialize(fmt.parse(text)).replace(/\r?\n$/, ''), [
    ['version:3465\nfov:0.5', 'version:3465\nfov:0.5'], ['lang:zh_cn\nkey_key.jump:key.keyboard.space', 'lang:zh_cn\nkey_key.jump:key.keyboard.space'], ['resourcePacks:["vanilla","file/x:y.zip"]', 'resourcePacks:["vanilla","file/x:y.zip"]'],
  ]);

  table('日志', '裁日志：长行截断，总量只留末尾', (s, o) => util.clipLog(s, o), [
    [['abc', {}], 'abc'], [['abcdef\nxy', { line: 3 }], 'abc\nxy'], [['123456', { total: 3 }], '456'], [[null, {}], ''],
  ]);
  const m = new Map(Array.from({ length: 12 }, (_, i) => [i, i]));
  util.capMap(m, 10);
  check('缓存', 'capMap：超过上限丢最早的，留下的是新的', m.size <= 10 && m.has(11) && !m.has(0), [...m.keys()]);
  const m2 = new Map([[1, 1]]);
  util.capMap(m2, 10);
  check('缓存', 'capMap：没超过不动', m2.size === 1);

  const ids = (t) => ts.analyzeLog(t, []).map((i) => i.id).filter((x) => x.startsWith('missing:'));
  table('崩溃分析', '认得出缺前置', ids, [
    ["Mod 'A' (a) 1.0 requires version 1.0 or later of 'Fabric API' (fabric-api), which is missing!", ['missing:fabric-api']],
    ['- Install fabric-api, any version.', ['missing:fabric-api']],
    ["Mod ID: 'geckolib', Requested by: 'x', Expected range: '[1,)', Actual version: '[MISSING]'", ['missing:geckolib']],
    ['MissingModsException: Mod a (A) requires [b@[1,)]', ['missing:b']],
    ['普通的日志，没有问题', []],
  ]);

  // 网络盘、exFAT 的 U 盘建不了文件夹联接（2026-11-07 在群晖上实测 EISDIR）：选「共享存档」时世界不能消失，设置退回原来的
  {
    const fs2 = require('fs');
    const { game } = { game: process.env.AURORA_GAME_DIR };
    await H.fakeVersion('LinkSrc');
    await H.fakeVersion('LinkFail');
    const iso = core('isolation');
    const prof = core('profiles');
    await iso.setPolicy('LinkFail', { preset: 'isolated' });
    const dir = versions.gameDirFor('LinkFail', await versions.versionInfo('LinkFail'));
    fs2.mkdirSync(path.join(dir, 'saves', 'MyWorld'), { recursive: true });
    fs2.writeFileSync(path.join(dir, 'saves', 'MyWorld', 'level.dat'), 'mine');
    const real = fs2.promises.symlink;
    fs2.promises.symlink = async () => { throw Object.assign(new Error('EISDIR: illegal operation on a directory, symlink'), { code: 'EISDIR' }); };
    let err = null;
    try { await iso.setPolicy('LinkFail', { preset: 'shared', source: 'LinkSrc' }); } catch (e) { err = e; } finally { fs2.promises.symlink = real; }
    const meta = await prof.readMeta('LinkFail');
    check('隔离', '建不了联接：报清楚原因（LINK_UNSUPPORTED），世界还在原处，设置退回「独立」', !!err && err.reason && err.reason.code === 'LINK_UNSUPPORTED'
      && fs2.readFileSync(path.join(dir, 'saves', 'MyWorld', 'level.dat'), 'utf8') === 'mine' && (!meta.isolation || meta.isolation.preset === 'isolated'), [err && err.message, meta.isolation]);
    void game;
  }

  // 带加载器的配置和游戏版本同名：加载器的版本文件会盖掉原版、自己继承自己（2026-11-07 从真的 Prism 导入时发现）
  {
    let msgText = '';
    try { await core('loaders').install({ mc: '1.20.1', name: '1.20.1', loader: { type: 'fabric', version: '0.20.1' } }, { update() {} }); } catch (e) { msgText = e.message; }
    check('加载器', '带加载器的配置不能和游戏版本同名：装之前就说清楚，不去下载', /重名/.test(msgText), msgText);
  }

  // 游戏目录在网络盘上：提醒（2026-11-07 在群晖上实测：慢很多、Fabric 打不开、没有回收站）
  {
    const pc = core('placecheck');
    const issues = await pc.addDriveKinds([], [{ kind: 'game', dir: '\\\\MYNAS\\home\\game' }, { kind: 'data', dir: '//NAS/share/data' }, { kind: 'game', dir: '\\\\?\\C:\\very\\long' }, { kind: 'exe', dir: '\\\\NAS\\apps' }]);
    const net = issues.find((x) => x.rule === 'network');
    check('运行位置', '网络路径（\\\\服务器\\共享）提醒；本机长路径写法和 exe 不算', !!net && net.dirs.length === 2 && net.kinds.includes('game') && net.kinds.includes('data') && !net.dirs.some((d) => d.startsWith('\\\\?')), net);
    // 启动器改过名字：推荐的存放位置接着用以前按旧名字建的文件夹（rc12）
    const gamesBase = path.join(root, 'Games');
    const BR = require(path.join(H.REPO, 'src', 'shared', 'brand'));
    const pick = async () => path.basename(await pc.folderIn(gamesBase));
    const p0 = await pick();
    await require('fs').promises.mkdir(path.join(gamesBase, 'Aurora Launcher'), { recursive: true }); // pitfall-ok：以前用过的名字，测的就是它
    const p1 = await pick();
    await require('fs').promises.mkdir(path.join(gamesBase, 'Aurora Minecraft Launcher'), { recursive: true });
    const p2 = await pick();
    await require('fs').promises.mkdir(path.join(gamesBase, BR.name), { recursive: true });
    const p3 = await pick();
    check('运行位置', '推荐的文件夹：没有旧文件夹用现在的名字；有旧名字的文件夹接着用（新的旧名字优先）；现在名字的文件夹有了就用它', p0 === BR.name && p1 === 'Aurora Launcher' && p2 === 'Aurora Minecraft Launcher' && p3 === BR.name, [p0, p1, p2, p3]); // pitfall-ok：以前用过的名字
    const la = ts.analyzeLog("java.lang.RuntimeException: error remapping game jars [x]\nCaused by: java.io.IOException: the jar file \\\\NAS\\g\\.fabric\\remappedJars\\m\\client-intermediary.jar.tmp can't be written", []);
    check('崩溃分析', 'Fabric 在网络路径上写不了重新映射的 jar：说清楚原因', la.some((i) => i.id === 'remap-write'), la.map((i) => i.id));
  }

  // 一键 Debug 记住玩家回答过的画面（2026-11-07）：同一个画面（识别有错字也算）照上次的回答，「重新问我」能忘掉
  {
    await H.fakeVersion('MemProf');
    const mem = core('troubleshoot/memory');
    const s1 = { kind: 'unknown', text: 'Welcome to BetterX!\nThis mod adds new biomes\nContinue', items: [] };
    const s2 = { kind: 'unknown', text: 'Welcome to BetterX!\nThis rnod adds new biornes\nContinue', items: [] }; // 识别错了几个字
    const s3 = { kind: 'unknown', text: 'Indium is missing, Sodium needs it', items: [] };
    const before = await mem.find('MemProf', s1);
    await mem.remember('MemProf', s1, { answer: 'menu' });
    await mem.remember('MemProf', s3, { answer: 'prompt', text: '缺 Indium' });
    await mem.remember('MemProf', s1, { answer: 'menu', handled: true }); // 去游戏里处理过的不记
    const a = await mem.find('MemProf', s2);
    const b = await mem.find('MemProf', s3);
    check('一键 Debug', '回答过的画面记下了：识别有错字也认得出，「被挡住了」连抄的字一起记', !before && a && a.answer === 'menu' && b && b.answer === 'prompt' && b.typed === '缺 Indium', [a && a.answer, b && b.answer]);
    const left = await mem.forget('MemProf', a.at);
    check('一键 Debug', '「重新问我」：只忘掉这一条，别的还在', left === 1 && !(await mem.find('MemProf', s1)) && !!(await mem.find('MemProf', s3)));
    // 每条文字都不一样（相近的会被当成同一个画面合并）
    const distinct = (i) => Array.from({ length: 10 }, (_, k) => (((i + 1) * 104729 + k * 7919) ** 2 % 2176782336).toString(36)).join(' ');
    for (let i = 0; i < 25; i++) await mem.remember('MemProf', { text: `#${i} ${distinct(i)}` }, { answer: 'menu' });
    const meta = await core('profiles').readMeta('MemProf');
    check('一键 Debug', '最多记 20 条（新的在前）', meta.screenAnswers.length === mem.MAX && meta.screenAnswers[0].text.startsWith('#24 '), meta.screenAnswers.length);
  }

  // 从 2.0.0-rc1 起封存繁体语言包：内部版也不打包，只留在私人仓库
  // 这一项只在内部仓库有意义：公开仓库里没有 scripts/edition.js，也没有那两个语言包（rc10：以前这里直接 require，公开仓库里一跑就报错）
  if (require('./editions').privateRepo) {
    const pkg = JSON.parse(require('fs').readFileSync(path.join(H.REPO, 'package.json'), 'utf8'));
    const hant = require(path.join(H.REPO, 'scripts', 'edition')).HANT_FILES.filter((f) => f.startsWith('src/'));
    check('封存繁体', '内部版打包也不带繁体语言包', hant.length === 2 && hant.every((f) => pkg.build.files.includes(`!${f}`)), hant);
  } else {
    const fsx = require('fs');
    const left = ['tr-zh-TW.js', 'tr-zh-HK.js'].filter((f) => fsx.existsSync(path.join(H.REPO, 'src', 'shared', 'i18n', f)));
    check('封存繁体', '公开仓库里没有繁体语言包', left.length === 0, left);
  }

  // 显卡加速用不了时背景定格（2026-11-07 用核显 / 软件渲染实测后加的）
  const bgfit = core('bgfit');
  const hw = (soft) => ({ gpus: [{ name: 'AMD Radeon 780M Graphics', tier: 2, discrete: false }], cpu: { tier: 2, name: 'Ryzen 7' }, ramMB: 16384, softwareRender: soft });
  const [hard, soft] = [await bgfit.advice(hw(false)), await bgfit.advice(hw(true))];
  check('背景档位', '显卡加速用不了（软件渲染）：推荐定格，硬件指纹也不同；能用时照常推荐', soft.tier === 'static' && soft.perfHint && hard.tier !== 'static' && soft.hwKey !== hard.hwKey, [hard.tier, soft.tier]);

  // MC 百科简介的测试在 mcmod-unit.js（只在内部仓库，公开版没有 MC 百科的读取实现）

  // 结构化消息（2026-11-07）：主进程按语言出句子，列表、名字、单复数都对；src/main 里用到的每个模板英文字典都有
  const fs = require('fs');
  const i18n = require(path.join(H.REPO, 'src', 'shared', 'i18n'));
  const was = i18n.getLang();
  i18n.setLang('zh-CN');
  table('结构化消息', '简中：模板原样填，列表用「、」「；」「：」', (f) => f(), [
    [[() => i18n.msg('导入了{what}。{notes}', { what: ['1 个游戏配置', '2 个账户'], notes: i18n.join(['甲', '乙'], 'clause') })], '导入了1 个游戏配置、2 个账户。甲；乙'],
    [[() => i18n.join([i18n.nm('配置'), i18n.join(['新增 1 个', ''], 'comma')], 'colon')], '配置：新增 1 个'],
  ]);
  const box = { window: {} };
  require('vm').runInNewContext(fs.readFileSync(path.join(H.REPO, 'src', 'shared', 'i18n', 'tr-en.js'), 'utf8'), box);
  const dict = box.window.I18N_TR.en;
  globalThis.I18N_TR = { ...(globalThis.I18N_TR || {}), en: dict };
  i18n.setLang('en');
  const plain = (s) => s.replace(/[⁨⁩]/g, '|');
  table('结构化消息', '英文：查字典的译文，名字原样带标记，列表用逗号，1 个改单数', (f) => plain(f()), [
    [[() => i18n.msg('{n} 个游戏配置', { n: 1 })], '1 game profile'],
    [[() => i18n.msg('同名的世界改名导入：{list}', { list: [i18n.nm('新世界'), i18n.nm('World')] })], 'Worlds with the same name were imported under new names: |新世界|, |World|'],
    [[() => i18n.join([i18n.nm('我的配置'), i18n.join([i18n.msg('新增 {n} 个', { n: 2 })], 'comma')], 'colon')], '|我的配置|: added 2'],
  ]);
  const missing = [];
  const walkSrc = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walkSrc(f); else if (/\.js$/.test(e.name)) for (const m of fs.readFileSync(f, 'utf8').matchAll(/\bmsg\('((?:[^'\\]|\\.)+)'/g)) if (dict[m[1]] == null) missing.push(`${path.relative(H.REPO, f)}: ${m[1]}`); } };
  walkSrc(path.join(H.REPO, 'src', 'main'));
  check('结构化消息', '主进程用到的每个消息模板英文字典里都有', missing.length === 0, missing.slice(0, 6));
  const noEn = core('launcher').CRASH_RULES.map(([, m]) => m).filter((m) => !dict[m]);
  check('崩溃原因', '每条崩溃原因都有英文', noEn.length === 0, noEn);
  i18n.setLang(was);
  // 自动进服务器：地址拆成主机和端口（IPv6 带方括号；以前按冒号一拆，[::1]:25565 就拆坏了）
  table('服务器地址', '自动进服务器的地址拆成主机和端口', (a) => core('launcher').hostPort(a), [
    ['mc.example.com', { host: 'mc.example.com', port: '' }], ['mc.example.com:25566', { host: 'mc.example.com', port: '25566' }],
    ['[::1]:25565', { host: '::1', port: '25565' }], ['[2001:db8::5]', { host: '2001:db8::5', port: '' }], ['2001:db8::5', { host: '2001:db8::5', port: '' }],
  ]);
  // 隐私说明和免责声明两个版本共用：公开版没有 MC 百科，所以这两处不能点名它（中英文要说同一件事）
  const privacy = require(path.join(H.REPO, 'src', 'shared', 'brand')).privacy.join('\n');
  const disc = require(path.join(H.REPO, 'src', 'main', 'disclaimer')).text();
  check('隐私说明', '隐私说明和免责声明不点名只有内部版才有的 MC 百科', !/MC ?百科|mcmod/i.test(privacy + disc), (privacy + disc).match(/.{0,30}(MC ?百科|mcmod).{0,30}/i));
  const enMiss = require(path.join(H.REPO, 'src', 'shared', 'brand')).privacy.filter((s) => !dict[s]);
  check('隐私说明', '隐私说明每一句都有英文', enMiss.length === 0, enMiss);

  // 客户端自动挑 Java：开启自动下载（strict: true）时必须匹配正好版本，关闭后才回落到更高版本（Java 8 除外）
  {
    const javaMgr = core('java');
    const j25 = { home: 'C:\\j25', path: 'C:\\j25\\bin\\java.exe', version: '25.0.1', major: 25, arch: 'x64' };
    const j17 = { home: 'C:\\j17', path: 'C:\\j17\\bin\\java.exe', version: '17.0.9', major: 17, arch: 'x64' };
    const j21 = { home: 'C:\\j21', path: 'C:\\j21\\bin\\java.exe', version: '21.0.4', major: 21, arch: 'x64' };
    const sMiss = javaMgr.pick([j25], { major: 17 }, { strict: true });
    const fHigher = javaMgr.pick([j25], { major: 17 }, { strict: false });
    const sExact = javaMgr.pick([j25, j17], { major: 17 }, { strict: true });
    const fJava8 = javaMgr.pick([j21], { major: 8 }, { strict: false });
    check('Java 选择', '客户端严格挑正好版本（有 25 缺 17 时不直接用 25 顶替），非严格才退回更高版本，Java 8 不退回',
      sMiss === null && fHigher && fHigher.major === 25 && sExact && sExact.major === 17 && fJava8 === null,
      { sMiss, fHigher: fHigher && fHigher.major, sExact: sExact && sExact.major, fJava8 });
  }

  // 退出码兜底原因、0 退出码下的 crash-report 检出、Iris 光影管线按需日志分析（无报告 0 退出不误报）
  {
    const launcher = core('launcher');
    const c1 = launcher.exitCodeReason(-805306369);
    const c2 = launcher.exitCodeReason(-1073741819);
    const c3 = launcher.exitCodeReason(-1073740791);
    const c4 = launcher.exitCodeReason(-1073741571);
    const c0 = launcher.exitCodeReason(0);
    check('退出码分析', '识别常见 Windows 无报告闪退/卡死退出码，退出码 0 返回空串不误报',
      /无响应|-805306369/.test(c1) && /0xC0000005/.test(c2) && /0xC0000409/.test(c3) && /0xC00000FD/.test(c4) && c0 === '',
      { c1, c2, c3, c4, c0 });

    const irisLog = [
      '[23:05:38] [Render thread/WARN]: Game took 23.165 seconds to start',
      '[23:05:46] [Render thread/INFO]: Creating pipeline for dimension minecraft:overworld',
      '[23:05:46] [Render thread/WARN]: Failed to resolve uniform inPaleGarden, reason: Unknown variable: BIOME_PALE_GARDEN',
      'java.lang.RuntimeException: Unknown variable: BIOME_PALE_GARDEN',
      '\tat knot//net.irisshaders.iris.pipeline.IrisRenderingPipeline.<init>(IrisRenderingPipeline.java:282)',
    ].join('\n');
    const saved = launcher.analyzeSavedLog(irisLog, { exitCode: 0 });
    const cleanZero = launcher.analyzeSavedLog('[10:00:00] [Render thread/INFO]: Stopping!', { exitCode: 0 });
    check('按需日志分析', 'Iris 管线变量报错日志按需分析出光影警告与 0 退出码说明；正常干净日志不出光影警告',
      saved.hints.some((h) => /Iris|光影/.test(h.title)) && /退出代码为 0/.test(saved.zeroExitNote) && cleanZero.hints.length === 0,
      { saved, cleanZero });

    const dir = path.join(process.env.AURORA_GAME_DIR, 'crash-zero-test');
    fs.mkdirSync(path.join(dir, 'crash-reports'), { recursive: true });
    const t0 = Date.now();
    fs.writeFileSync(path.join(dir, 'crash-reports', 'crash-2026.txt'), '---- Minecraft Crash Report ----\njava.lang.OutOfMemoryError', 'utf8');
    const rep = await launcher.findCrashReport(dir, t0 - 5000);
    const analyzedZeroWithRep = await launcher.analyzeCrash({ gameDir: dir, startedAt: t0 - 5000, exitCode: 0, lines: [] }, rep);
    const emptyDir = path.join(process.env.AURORA_GAME_DIR, 'no-crash-dir');
    fs.mkdirSync(emptyDir, { recursive: true });
    const noRep = await launcher.findCrashReport(emptyDir, t0);
    check('零退出崩溃报告', '退出码为 0 但本局生成了 crash-report 时仍能分析；没有报告时不误报',
      !!rep && analyzedZeroWithRep.reasons.some((r) => /内存不足/.test(r)) && noRep === null,
      { rep: !!rep, reasons: analyzedZeroWithRep.reasons, noRep });
  }

  // 多加载器统一 jar（CustomSkinLoader 等）、Maven 完整版本区间（Iron's Lib 等）、jar 内前置发现
  {
    const fsp = require('fs').promises;
    const { ZipWriter } = require(path.join(H.REPO, 'src', 'main', 'engine', 'zip'));
    const { metaFromZip } = core('mods');
    const { withZip } = require(path.join(H.REPO, 'src', 'main', 'engine', 'zip'));
    const jarcheck = core('jarcheck');
    const dir = path.join(base, 'universal-jar-test');
    await fsp.mkdir(dir, { recursive: true });
    const uniJar = path.join(dir, 'UniversalSkin.jar');
    const uz = await ZipWriter.create(uniJar);
    await uz.addBuffer('fabric.mod.json', Buffer.from(JSON.stringify({ schemaVersion: 1, id: 'customskinloader-bootstrap', version: '15.1', name: 'CustomSkinLoader Bootstrap' })));
    await uz.addBuffer('META-INF/MANIFEST.MF', Buffer.from('Manifest-Version: 1.0\nImplementation-Title: CustomSkinLoader\nFMLCorePlugin: customskinloader.LoadingPlugin\n'));
    await uz.addBuffer('META-INF/services/net.minecraftforge.forgespi.locating.IModLocator', Buffer.from('customskinloader.bootstrap.forge.v2.CommonModLocator\n'));
    await uz.addBuffer('META-INF/services/net.neoforged.neoforgespi.locating.IModFileCandidateLocator', Buffer.from('customskinloader.bootstrap.neoforge.v2.CommonModLocator\n'));
    await uz.close();

    const uniMeta = await withZip(uniJar, (z) => metaFromZip(z));
    const fabOnlyMeta = { name: 'FabricOnly', file: 'fab.jar', path: 'fab.jar', loaders: ['fabric'], ids: ['fabonly'], provides: [], byLoader: {} };
    const forgeCheckUni = ts.modIssues([{ ...uniMeta, file: 'UniversalSkin.jar', path: uniJar, enabled: true }], 'forge', '1.20.1');
    const forgeCheckFab = ts.modIssues([fabOnlyMeta], 'forge', '1.20.1');
    const forgeCheckMr = ts.modIssues([{ ...fabOnlyMeta, modrinth: { loaders: ['fabric', 'forge'] } }], 'forge', '1.20.1');
    check('多加载器识别', '含 Forge/NeoForge SPI 服务的统一 jar 在 Forge 下不误报；纯 Fabric Mod 仍报错；结合 Modrinth loaders 兜底',
      uniMeta.loaders.includes('fabric') && uniMeta.loaders.includes('forge') && uniMeta.loaders.includes('neoforge')
      && !forgeCheckUni.issues.some((i) => i.type === 'loader')
      && forgeCheckFab.issues.some((i) => i.type === 'loader')
      && !forgeCheckMr.issues.some((i) => i.type === 'loader'),
      { loaders: uniMeta.loaders, uniIssues: forgeCheckUni.issues, fabIssues: forgeCheckFab.issues, mrIssues: forgeCheckMr.issues });

    const mvOk = ts.versionInRanges(['[1.20.1-2,1.20.1-3)'], '1.20.1-2.4.0', 'maven')
      && !ts.versionInRanges(['[1.20.1-2,1.20.1-3)'], '1.20.1-1.9.0', 'maven')
      && !ts.versionInRanges(['[1.20.1-2,1.20.1-3)'], '1.20.1-3.0.0', 'maven')
      && ts.versionInRanges(['[1.20.1:4.8.2,)'], '4.8.6', 'maven')
      && ts.versionInRanges(['[1.0.2-rc1+1.20,)'], '1.0.2-rc1+1.20', 'maven')
      && ts.versionInRanges(['[1.20.1.4,)'], '1.20.1.5', 'maven')
      && !ts.versionInRanges(['[1.20.1.4,)'], '1.20.1.3', 'maven')
      && ts.cmpMavenVer(ts.parseMavenVer('1.0-alpha1'), ts.parseMavenVer('1.0-beta1')) < 0
      && ts.cmpMavenVer(ts.parseMavenVer('1.0-rc1'), ts.parseMavenVer('1.0')) < 0;
    check('Maven 版本', '支持 1.20.1-2.4.0 区间、四段版本号与 alpha/beta/rc/release 顺序', mvOk);

    const ironEntry = {
      key: 'irons',
      title: "Iron's Spells 'n Spellbooks",
      meta: {
        ids: ['irons_spellbooks'],
        provides: [],
        byLoader: { forge: { kind: 'maven', deps: { forge: ['[47.4.0,)'], irons_lib: ['[1.20.1-2,1.20.1-3)'], geckolib: ['[4.8.2,)'] } } },
      },
    };
    const missAll = jarcheck.missingJarDeps([ironEntry], 'forge', '1.20.1');
    const missWithLib = jarcheck.missingJarDeps([ironEntry, { key: 'lib', title: "Iron's Lib", meta: { ids: ['irons_lib'], provides: [], byLoader: {} } }], 'forge', '1.20.1');
    const { ID_ALIAS } = core('troubleshoot/compat');
    check('jar 前置发现', '列出 mods.toml 声明的缺失前置并跳过已存在的前置与 forge 内置，含 mezz_config 别名映射',
      missAll.map((x) => x.modId).join(',') === 'irons_lib,geckolib' && missWithLib.map((x) => x.modId).join(',') === 'geckolib' && ID_ALIAS.mezz_config === 'mezzconfig',
      { missAll, missWithLib, mezzAlias: ID_ALIAS.mezz_config });
  }

  // 单 Mod 历史版本回滚槽（两层备份第一层：保留份数 / 天数保底 1 份 / 总空间上限 / 可逆回滚）
  {
    const fsp = require('fs').promises;
    await H.fakeVersion('RevProf');
    const modrevs = core('modrevs');
    const dir = path.join(base, 'rev-stage');
    await fsp.mkdir(dir, { recursive: true });
    const profMods = path.join(await core('versions').versionDir('RevProf'), 'mods');
    await fsp.mkdir(profMods, { recursive: true });
    const makeJar = async (p, content) => { await fsp.writeFile(p, Buffer.from(content)); return p; };
    const old1 = await makeJar(path.join(dir, 'mod-1.0.jar'), 'A'.repeat(100));
    const old2 = await makeJar(path.join(dir, 'mod-2.0.jar'), 'B'.repeat(100));
    const old3 = await makeJar(path.join(dir, 'mod-3.0.jar'), 'C'.repeat(100));
    const old4 = await makeJar(path.join(dir, 'mod-4.0.jar'), 'D'.repeat(100));
    const now = Date.now();
    await modrevs.saveRevision('RevProf', { filePath: old1, modKey: 'mr:demo', name: 'Demo', version: '1.0', createdAt: now - 40 * 86400000 }, { prune: false });
    await modrevs.saveRevision('RevProf', { filePath: old2, modKey: 'mr:demo', name: 'Demo', version: '2.0', createdAt: now - 10 * 86400000 }, { prune: false });
    await modrevs.saveRevision('RevProf', { filePath: old3, modKey: 'mr:demo', name: 'Demo', version: '3.0', createdAt: now - 5 * 86400000 }, { prune: false });
    await modrevs.saveRevision('RevProf', { filePath: old4, modKey: 'mr:demo', name: 'Demo', version: '4.0', createdAt: now - 1000 }, { prune: false });
    const curFile = path.join(profMods, 'mod-5.0.jar');
    await makeJar(curFile, 'E'.repeat(100));

    await modrevs.pruneProfile('RevProf', { keep: 3, days: 30, maxBytes: 1024 * 1024, now });
    const afterCountPrune = await modrevs.listRevisions('RevProf', 'mr:demo');

    // 全部超 30 天时每个 modKey 至少保留最新 1 份
    const aged = await makeJar(path.join(dir, 'aged-1.0.jar'), 'X'.repeat(50));
    await modrevs.saveRevision('RevProf', { filePath: aged, modKey: 'mr:aged', name: 'Aged', version: '1.0', createdAt: now - 60 * 86400000 }, { prune: false });
    await modrevs.pruneProfile('RevProf', { keep: 3, days: 30, maxBytes: 1024 * 1024, now });
    const agedKept = await modrevs.listRevisions('RevProf', 'mr:aged');

    // 回滚到 3.0：3.0 放回 mods/，现用的 5.0 自动存入回滚槽
    const target3 = afterCountPrune.find((r) => r.version === '3.0');
    const rb = await modrevs.restoreRevision('RevProf', target3.id, { currentPath: curFile });
    const afterRbList = await modrevs.listRevisions('RevProf', 'mr:demo');
    check('Mod 版本回滚', '每 Mod 保留 3 份；超 30 天至少保底 1 份；回滚后现用版本自动进入回滚槽',
      afterCountPrune.length === 3 && !afterCountPrune.some((r) => r.version === '1.0')
      && agedKept.length === 1
      && rb.file === 'mod-3.0.jar'
      && require('fs').existsSync(path.join(profMods, 'mod-3.0.jar'))
      && !require('fs').existsSync(curFile)
      && afterRbList.some((r) => r.fileName === 'mod-5.0.jar'),
      { keptCount: afterCountPrune.length, aged: agedKept.length, rb, afterRb: afterRbList.map((r) => r.fileName) });

    // 索引读坏了：不能把回滚槽里的旧版当成「没登记的孤儿」删掉
    const revDir = modrevs.revDirOf('RevBad');
    const jarsIn = async () => (await fsp.readdir(revDir).catch(() => [])).filter((f) => /\.jar$/i.test(f)).sort();
    const b1 = await makeJar(path.join(dir, 'bad-1.0.jar'), 'P'.repeat(80));
    const b2 = await makeJar(path.join(dir, 'bad-2.0.jar'), 'Q'.repeat(80));
    await modrevs.saveRevision('RevBad', { filePath: b1, modKey: 'mr:bad1', name: 'Bad1', version: '1.0', createdAt: now - 3 * 86400000 }, { prune: false });
    await modrevs.saveRevision('RevBad', { filePath: b2, modKey: 'mr:bad2', name: 'Bad2', version: '1.0', createdAt: now - 2 * 86400000 }, { prune: false });
    const before = await jarsIn();
    const idxFile = path.join(revDir, 'index.json');
    // 坏了、有上一份备份：救回来的索引少了最新那条，那个 jar 也要留着
    await fsp.writeFile(idxFile, '{ broken');
    await modrevs.pruneProfile('RevBad', { keep: 3, days: 30, maxBytes: 1024 * 1024, now });
    const afterStale = await jarsIn();
    // 坏了、没有备份：索引等于没了，一个 jar 都不能删
    await fsp.writeFile(idxFile, '{ broken');
    for (const f of await fsp.readdir(revDir)) if (/\.bak$/i.test(f)) await fsp.rm(path.join(revDir, f), { force: true });
    await modrevs.pruneProfile('RevBad', { keep: 3, days: 30, maxBytes: 1024 * 1024, now });
    const afterLost = await jarsIn();
    check('Mod 旧版索引读坏','索引坏了（救回旧的一份 / 救不回来）修剪时都不删回滚槽里的旧版 jar',
      before.length === 2 && afterStale.join() === before.join() && afterLost.join() === before.join(),
      { before, afterStale, afterLost });
  }

  // 窗口记住上次的大小和位置；换了屏幕不能落到看不见的地方
  {
    const winstate = core('winstate');
    const P = { x: 0, y: 0, width: 1920, height: 1040 };
    const S = { x: 1920, y: 0, width: 1280, height: 984 };
    const lim = { min: { width: 1000, height: 660 }, def: { width: 1200, height: 760 } };
    const fit = (saved, areas = [P, S]) => winstate.fit(saved, areas, lim);
    const same = fit({ x: 200, y: 100, width: 1300, height: 800, maximized: false });
    const second = fit({ x: 2000, y: 50, width: 1100, height: 700 });
    const gone = fit({ x: 2000, y: 50, width: 1100, height: 700 }, [P]); // 副屏拔掉了
    const halfOff = fit({ x: 1500, y: -200, width: 1200, height: 800 }, [P]); // 一大半在屏幕外、顶栏在上面看不见
    const tooBig = fit({ x: 0, y: 0, width: 3000, height: 2000 }, [P]);
    const tiny = fit({ x: 10, y: 10, width: 300, height: 200 });
    const none = fit(null);
    const junk = fit({ x: 'a', y: null, width: -5, height: 'big', maximized: 'yes' });
    const maxed = fit({ x: 100, y: 100, width: 1200, height: 760, maximized: true });
    const inside = (b, a) => b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height;
    check('窗口位置（换屏幕）', '同一块屏幕原样放回；副屏还在放回副屏；副屏拔了挪回主屏中间；跑出屏幕的收回来；太大的缩到工作区；太小的放大到最小尺寸；没有记录或记录坏了用默认',
      same.bounds.x === 200 && same.bounds.y === 100 && same.bounds.width === 1300 && same.bounds.height === 800 && !same.maximized
      && second.bounds.x === 2000 && inside(second.bounds, S)
      && inside(gone.bounds, P) && gone.bounds.width === 1100 && gone.bounds.x === Math.round((1920 - 1100) / 2)
      && inside(halfOff.bounds, P) && halfOff.bounds.y === 0
      && tooBig.bounds.width === 1920 && tooBig.bounds.height === 1040 && inside(tooBig.bounds, P)
      && tiny.bounds.width === 1000 && tiny.bounds.height === 660
      && none.bounds.width === 1200 && none.bounds.height === 760 && none.bounds.x === undefined
      && junk.bounds.width === 1200 && junk.bounds.x === undefined && junk.maximized === false
      && maxed.maximized === true && maxed.bounds.width === 1200,
      { same, second, gone, halfOff, tooBig, tiny, none, junk, maxed });

    // 真窗口：改了大小位置、最大化，写下来再读回来
    const { BrowserWindow } = require('electron');
    const w = new BrowserWindow({ show: false, width: 1200, height: 760, x: 50, y: 40 });
    const tr = winstate.track(w);
    w.setBounds({ x: 120, y: 90, width: 1111, height: 777 });
    await tr.save();
    const back = winstate.load();
    w.destroy();
    check('窗口位置（存和读）', '改过的大小和位置写进 window-state.json，下次读回来一样',
      back && back.x === 120 && back.y === 90 && back.width === 1111 && back.height === 777 && back.maximized === false,
      { back });
  }
  finish();
});
app.on('window-all-closed', () => {});
