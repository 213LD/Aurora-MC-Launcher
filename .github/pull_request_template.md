<!--
先读 CONTRIBUTING.md。新功能和行为改动要先有 issue，并且维护者回复同意过。
Read CONTRIBUTING.en.md first. New features and behaviour changes need an issue that the maintainer agreed to.
-->

## 关联的 issue / Issue

<!-- 例如 #12。错别字、翻译和能复现的 bug 修复可以写「无」。 / e.g. #12, or "none" for typos, translations and reproducible bug fixes. -->

## 改了什么，为什么 / What and why

<!-- 修 bug 的写原因：哪里错了、为什么会错。 / For a bug fix, give the root cause. -->

## 怎么验证的 / How it was verified

<!-- 运行的命令和结果（例如 `npm test`：失败 0）；手动试过的写 Windows 版本、做了什么、看到了什么。 -->
<!-- Commands you ran and their result; for manual tests, the Windows version, what you did and what you saw. -->

## 没有验证的 / Not verified

<!-- 没跑的、跑不了的。都跑了就写「无」。 / What you didn't or couldn't run, or "none". -->

## 风险 / Risk

<!-- 坏了会影响什么：账户、存档、下载、启动游戏……怎么撤回。 / What breaks if this is wrong, and how to roll it back. -->

## 署名 / Credit

<!-- 维护者把改动放进发版提交时怎么写你：GitHub 用户名，或 Co-authored-by 用的名字和邮箱。 / How to credit you if the change lands in a release commit. -->

## 检查 / Checklist

- [ ] 只做一件事，只有我自己的提交，基于最新的 main / One change, only my commits, based on the latest main
- [ ] 在 Windows 上 `npm test` 通过（系统代码页不是 936 时，只许 `[8-4]` 失败） / `npm test` passes on Windows (on a code page other than 936, only `[8-4]` may fail)
- [ ] 没有 CONTRIBUTING 里「要先商量的改动」，有的话维护者已经在 issue 里同意 / No change from "Changes that need agreement first", or the maintainer agreed in an issue
- [ ] 令牌不进日志和报错，删除和覆盖玩家文件走回收站和「先做在旁边再换」 / Tokens stay out of logs; deleting or overwriting player files goes through the Recycle Bin and build-then-swap
- [ ] 新的界面文字有英文（`tr-en.js`） / New interface text has an English entry
- [ ] 描述里写的都是我自己确认过的（含 AI 辅助生成部分） / Everything in this description is something I checked myself (including any AI-assisted parts)
