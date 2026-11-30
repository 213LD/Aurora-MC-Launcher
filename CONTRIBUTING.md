[English](CONTRIBUTING.en.md)

# 参与贡献

Aurora MC Launcher 由 213LD 一个人维护。启动器碰的是玩家的账户、存档和电脑，所以这里对 PR 的要求比一般项目严。不符合下面这些规则的 PR，维护者可以直接关闭。

## 先开 issue，等维护者回复再写

- 新功能、改界面、改已有的行为或默认值：先开 issue，写清楚想做什么、为什么、打算怎么做。维护者回复同意以后再写代码，PR 里链接这个 issue。
- 想做一个已有的 issue：先在 issue 里说一声，等维护者回复。维护者可能已经在做，或者打算自己做。
- 可以直接提 PR 的：错别字、英文翻译、能复现的 bug 修复（PR 里写复现步骤和原因）。修 bug 要改很多文件的，也先开 issue。

这个仓库是从作者的私人仓库导出的（见 README「这个项目是怎么做出来的」），维护者手上还没发版的改动你看不到。没商量就写的功能，很容易和维护者正在做的撞车。

## 一个 PR 只做一件事

- 标题写的就是改动的全部。不要夹带无关的重构、格式调整、改名或顺手加的小功能；两件事分两个 PR。
- 从最新的 main 拉分支，PR 里只有你自己的提交。main 更新以后，rebase 到新的 main 上。
- 要修改就推到同一个分支，不要关掉再开一个新 PR，讨论记录会断。
- 不改版本号和更新日志（`package.json` 的 version、`src/renderer/js/home/changelog.js`），这些发版时维护者改。PR 检查会查。

## 要先商量的改动

下面这些改的是启动器对玩家的承诺和启动器带进来的东西，要先在 issue 里得到维护者同意。CI 里的 PR 检查（`node scripts/pr-policy.js`，本地也能跑）会把查得出来的几种标红。已经同意过的，在 PR 里链接那个 issue，红着的这一项交给维护者看。

- 新的联网地址：任何新的主机，包括镜像、API 和下载源。启动器只在玩家用到某个功能时才访问对应的服务，没有自己的服务器。只是给玩家点开的链接，检查也会列出来，在 PR 里说明是哪一种。
- 统计、遥测、后台静默上报、检查更新、自动更新：免责声明写明了启动器没有这些。
- 依赖和打包设置：`package.json` 的任何依赖、`package-lock.json` 里任何包的变化，也包括把别人的库复制进仓库。现在只有 electron 和 electron-builder 两个开发依赖，没有运行时依赖。除了 version 和 scripts，`package.json` 里任何一项改了都算，例如 `build`（exe 里装什么、打包时运行什么）和 `auroraEdition`（数据放在哪个文件夹）。
- 沿用别的项目的代码或数据，包括其他启动器的：README 写明了没有复制 HMCL、PCL2 等启动器的代码和数据。维护者同意以后，许可证要和 GPL-3.0-or-later 兼容，并在 `src/renderer/js/credits.js` 记成「沿用代码」。
- 二进制文件：exe、dll、jar、原生模块、压缩包、压缩过的代码（`*.min.js`）等等，图片不算。
- 免责声明、品牌与隐私声明：`src/main/disclaimer.js`、`src/shared/brand.js`、`build/免责声明.txt`。里面写着与 Mojang、微软无关，不收集数据，没有后台服务器，不检测更新，以及公开版的数据目录名和仓库地址。
- 认证与权限边界：`src/main/core/auth/microsoft.js` 里的内置 Client ID（`DEFAULT_CLIENT_ID`）、`src/main/preload.js` 里的 IPC 白名单（`NAMESPACES` / `EVENTS`）、`src/main/engine/issuelink.js`。
- 放宽踩坑检查：基线（`scripts/pitfall-baseline.json`）变多，或者某个文件里多了写着 `pitfall-ok` 的行（挪了已有的代码也会报，在 PR 里说一句就行）。新代码被 `pitfall-check.js` 拦住时，先改代码；确实没问题才 `--update` 或者写 `pitfall-ok`，并在 PR 里逐条说明。
- CI 和决定检查过不过的文件（`.github/workflows/`、`.gitattributes`、`package.json` 的 scripts、`scripts/regress/` 下的公共测试底座 `run.js`、`harness.js`、`editions.js`、`cdp.js`、`robust-ui.js`、`sandbox-run.js`、`sandbox-hook.js`、`impact.js`，以及 `scripts/` 下的 `pr-policy.js`、`pitfall-check.js`、`undef-check.js`、`layer-check.js`、`build-credits.js`）：PR 跑的是它自己那一份，改了就能让自己的检查变绿。加普通测试脚本不算。
- 敏感信息与本机路径：禁止在代码或文档里留下令牌、私钥或类似 `C:\Users\<用户名>` 的本机路径。

## 写代码时要守住的

### 账户和令牌

- 微软和 Xbox 的令牌、Minecraft 的访问令牌、外置登录（Yggdrasil、authlib-injector）的令牌，不写进日志、报错、任务记录、崩溃报告、导出的文件和界面；导出日志走 `core/logredact.js` 脱敏（1.3.x 起有这个模块）。
- 令牌落盘只用 `src/main/core/auth/accounts.js` 里的 `enc()` 和 `dec()`（系统能加密时用系统加密）。
- 令牌只发给发出它的服务：微软和 Xbox 的登录服务、Minecraft 服务，或者玩家自己选的认证服务器。外置登录的密码只发给那台认证服务器，不保存。
- 改到账户的 PR，在描述里写清楚令牌经过了哪些函数、发到了哪些地址。

### 网络

- 请求都走 `src/main/engine/net.js`，下载走 `src/main/engine/downloader.js`。它们用系统代理、只接受 http(s)、带固定的 User-Agent。
- 不改 User-Agent，也不在单个请求里覆盖它。CurseForge 社区代理前面的 Cloudflare 认这个 UA，换了可能被拦；镜像的运营者也靠它认出请求是谁发的。
- BMCLAPI 这类镜像是个人和社区免费提供的。请求量要跟着玩家的操作走：不加后台轮询和预取，不调大并发，失败不无限重试。
- 整合包、Mod 元数据和服务器返回的下载地址都不可信，照普通外来输入对待。

### 玩家的文件

存档、Mod、配置、截图、资源包、光影包都是玩家的，弄坏了找不回来。

- 删玩家的东西用 `src/main/engine/util.js` 的 `safeTrash()`：移到回收站，回收站不可用时由玩家确认，不悄悄改成永久删除。
- 覆盖或者分几步改：先在旁边做好，全部成功再换过去（`src/main/engine/fileops.js` 的 `writeFileSafe`、`replaceDir`、`stash`；JSON 用 `src/main/engine/jsonstore.js`）。做到一半失败或崩溃，原来的文件要还在，崩溃以后的收尾在 `src/main/core/recover.js`。
- 游戏开着的时候不动它的目录，先用 `src/main/core/gamelock.js` 的 `assertPath` 这一类函数查。
- 数据文件夹的名字（`src/shared/brand.js` 的 `dataDirName` 和 `publicEdition.dataDirName`）不能改，改了老玩家的数据就找不到了。`npm test` 的踩坑检查会拦。
- `npm test` 里的踩坑检查会拦住直接写文件、整个目录删除这类写法。

### 外来的路径和名字

整合包、导入的实例、压缩包里的条目、Mod 和世界的名字都是别人写的。

- 拼路径用 `fileops.js` 的 `safeJoin`、`under`、`fileNameOnly` 和 `src/shared/pathrules.js`，不要直接拿外来的名字 `path.join`。
- 读写压缩包用 `src/main/engine/zip.js`。
- 外来的文字放进界面用 `h()` 和 `textContent`，不用 `innerHTML`。

### Windows 子进程

- 后台运行的命令行程序（PowerShell、reg、taskkill、Java 检测）带 `windowsHide: true`，不弹黑框。只有要给玩家看的窗口（游戏本身、系统自带的工具）不带。
- 子进程的输出用 `src/main/engine/procenc.js` 解码：PowerShell 命令前面加 `PS_UTF8`；Java 的输出一次读完的用 `decodeBytes`，一行一行读的用 `lineDecoder`（中文系统上 JVM 自己的报错是 GBK）。
- 中文用户名、带空格和中文的路径都要能用。

### 界面文字

- 源文字写中文，同一个 PR 里在 `src/shared/i18n/tr-en.js` 加英文。用 `t()` 取的文字，在 `zh-CN.js` 和 `en.js` 各加一条。

### 参考别的启动器

- 做了和其他启动器相似的功能，在 `src/renderer/js/credits.js` 的 `FEATURES` 里加一条，写明是参考实现、受启发，还是独立实现、功能相似，再运行 `node scripts/build-credits.js --public` 更新 `ACKNOWLEDGEMENTS.md`。CI 会查这两个文件对不对得上。

## 测试和验证

- 在 Windows 上运行 `npm ci --ignore-scripts`、`node node_modules/electron/install.js`（下载 Electron 本体），再运行 `npm test`，全部通过再提 PR。有两种电脑上干净的 main 也会失败，CI 跑之前也改了这两处：
  - `%TEMP%` 是 8.3 短名字（`echo %TEMP%` 里有 `~1`）：Java、快捷方式和隔离层的几项会失败（GitHub 的机器上是 7 项）。把 TEMP 和 TMP 设成长名字的路径再跑。
  - 系统代码页不是 936（英文、欧洲语言的 Windows）：`[8-4] 系统编码和 UTF-8 混着` 失败，这一项以 CI 为准。
- 上游 CI 只在 `pull_request`（和手动 `workflow_dispatch`）触发，只在 Windows 上跑代码变动相关 PR 的 `npm test`，加上 Ubuntu 上的 `pr-policy` 和静态检查。按 GitHub 的默认设置，从未有提交或 PR 合并进上游的贡献者，CI 需要维护者点击批准后才会跑；可以先在自己 fork 上点开 Actions 手动运行（`workflow_dispatch`），或者在本地跑 `node scripts/pr-policy.js origin/main`、`node scripts/pitfall-check.js`、`node scripts/undef-check.js`、`node scripts/layer-check.js --strict`。
- `npm test` 不启动游戏、不联网。改到启动游戏、安装、登录、下载、整合包的，要在真实的 Windows 上实际操作一遍，PR 里写 Windows 版本、做了什么、看到了什么。需要真游戏和联网的回归测试见 `scripts/regress/run.js` 开头的说明（`--game`、`--flow`、`--real`）。
- 没跑的、跑不了的，在 PR 里写出来。
- PR 描述只写代码真的做到的事。

## 用 AI 写的代码

这个项目的代码本来就是 AI 写的（见 README），用 AI 没有问题。但 PR 描述、测试结果和 bug 报告里写的内容，必须是你自己确认过的：自己运行过的命令，自己看到的现象。

## 许可证和署名

- 提交的代码按 GPL-3.0-or-later 发布。
- 仓库是导出的，你的改动可能由维护者放进下一个版本的提交里，PR 会被关闭而不是合并。在 PR 里写上你希望怎么署名（GitHub 用户名，或者 `Co-authored-by` 用的名字和邮箱）。
