[中文](CONTRIBUTING.md)

# Contributing

Aurora MC Launcher has one maintainer, 213LD. The launcher handles players' accounts, worlds and computers, so pull requests here are held to a stricter standard than in most projects. The maintainer may close a pull request that doesn't follow these rules without further review.

The Chinese version, [CONTRIBUTING.md](CONTRIBUTING.md), is the primary one. Issues and pull requests in English are welcome.

## Open an issue first and wait for the maintainer

- New features, interface changes, and changes to existing behaviour or defaults: open an issue first that says what you want to do, why, and how. Write code only after the maintainer agrees, and link that issue from the pull request.
- To work on an existing issue, say so in the issue and wait for a reply. The maintainer may already be working on it or may plan to do it themselves.
- You can open a pull request directly for typos, English translations, and bug fixes you can reproduce (include the steps and the root cause). A bug fix that touches many files also needs an issue first.

This repository is exported from the author's private repository (see "How this project was made" in the README), so you can't see the maintainer's unreleased work. A feature written without asking can easily collide with something already in progress.

## One pull request, one change

- The title describes the whole change. Leave out unrelated refactoring, reformatting, renames and small extras; two changes go in two pull requests.
- Branch from the latest `main` and include only your own commits. When `main` moves, rebase onto it.
- To update a pull request, push to the same branch. Don't close it and open a new one; the review history gets lost.
- Don't change the version number or the changelog (`version` in `package.json`, `src/renderer/js/home/changelog.js`). The maintainer changes those at release time, and the PR check looks for it.

## Changes that need agreement first

The changes below alter the launcher's promises to players or what the launcher brings in, so they need the maintainer's agreement in an issue first. The PR check in CI (`node scripts/pr-policy.js`, which you can also run locally) fails on the ones it can detect. If the maintainer has already agreed, link that issue in the pull request and leave the red check for the maintainer.

- New network addresses: any new host, including mirrors, APIs and download sources. The launcher contacts a service only when the player uses the feature that needs it, and it has no server of its own. The check also lists links that are only opened for the player; say in the pull request which kind it is.
- Statistics, telemetry, silent background uploads, update checks, auto-update: the disclaimer states that the launcher has none of these.
- Dependencies and packaging settings: any dependency in `package.json`, any package change in `package-lock.json`, and copying someone else's library into the repository. Today there are two dev dependencies (electron and electron-builder) and no runtime dependencies. Any other `package.json` field except `version` and `scripts` counts too, for example `build` (what goes into the exe and what runs while packaging) and `auroraEdition` (which folder holds the data).
- Reusing code or data from another project, including other launchers: the README states that no code or data from HMCL, PCL2 or other launchers was copied. If the maintainer agrees, the license must be compatible with GPL-3.0-or-later, and the entry in `src/renderer/js/credits.js` says "沿用代码" (reused code).
- Binary files: exe, dll, jar, native modules, archives, minified code (`*.min.js`) and the like. Images are fine.
- Disclaimer, brand & privacy promises (`src/main/disclaimer.js`, `src/shared/brand.js`, `build/免责声明.txt`): these state the launcher is unrelated to Mojang/Microsoft, collects no data, has no backend server, doesn't check for updates, and fix the data directory name and repository URL.
- Auth & IPC security boundaries: `DEFAULT_CLIENT_ID` in `src/main/core/auth/microsoft.js`, `NAMESPACES` / `EVENTS` whitelists in `src/main/preload.js`, and `src/main/engine/issuelink.js`.
- Loosening the pitfall check: more entries in its baseline (`scripts/pitfall-baseline.json`) or more lines marked `pitfall-ok` in a file (moving existing code also triggers this; just say so in the pull request). When `pitfall-check.js` stops new code, fix the code first. Run `--update` or write `pitfall-ok` only when the hit is really fine, and explain each one in the pull request.
- CI and the files that decide whether the checks pass (`.github/workflows/`, `.gitattributes`, `scripts` in `package.json`, shared test infrastructure in `scripts/regress/` such as `run.js`, `harness.js`, `editions.js`, `cdp.js`, `robust-ui.js`, `sandbox-run.js`, `sandbox-hook.js`, `impact.js`, and `pr-policy.js`, `pitfall-check.js`, `undef-check.js`, `layer-check.js`, `build-credits.js` in `scripts/`): a pull request runs its own copy of them, so changing them can turn its own checks green. Adding normal test scripts doesn't count.
- Sensitive strings & local machine paths: never leave tokens, private keys, or local user paths like `C:\Users\<name>` in diffs.

## Rules for the code

### Accounts and tokens

- Microsoft and Xbox tokens, the Minecraft access token, and tokens from external login (Yggdrasil, authlib-injector) never go into logs, error messages, task records, crash reports, exported files or the interface; log exports go through `core/logredact.js` (added in 1.3.x).
- Tokens are saved to disk only through `enc()` and `dec()` in `src/main/core/auth/accounts.js` (OS encryption when the system offers it).
- A token goes only to the service that issued it: Microsoft and Xbox sign-in, Minecraft services, or the authentication server the player chose. An external-login password goes only to that server and is never saved.
- A pull request that touches accounts says which functions a token passes through and which addresses it is sent to.

### Network

- Requests go through `src/main/engine/net.js`, and downloads through `src/main/engine/downloader.js`. They use the system proxy, accept only http(s) and send a fixed User-Agent.
- Don't change the User-Agent or override it on a single request. The Cloudflare in front of the CurseForge community proxy recognises it and may block anything else, and mirror operators use it to tell who is sending requests.
- Mirrors such as BMCLAPI are run for free by individuals and communities. Requests follow what the player does: no background polling or prefetching, no higher concurrency, no endless retries.
- Download URLs from modpacks, mod metadata and server responses are untrusted input.

### Players' files

Worlds, mods, configs, screenshots, resource packs and shader packs belong to the player, and a broken one can't be recovered.

- Delete player files with `safeTrash()` from `src/main/engine/util.js`. It moves them to the Recycle Bin, and when the bin isn't available the player confirms; it never silently switches to permanent deletion.
- For overwrites and multi-step changes, build the new version next to the old one and swap it in only after every step succeeded (`writeFileSafe`, `replaceDir` and `stash` in `src/main/engine/fileops.js`; `src/main/engine/jsonstore.js` for JSON). If a step fails or the launcher crashes halfway, the original must still be there; `src/main/core/recover.js` cleans up after a crash.
- Don't touch a game's folders while the game is running; check first with `assertPath` and its siblings in `src/main/core/gamelock.js`.
- Never change the data folder names (`dataDirName` and `publicEdition.dataDirName` in `src/shared/brand.js`). Existing players would lose track of their data. The pitfall check in `npm test` stops it.
- The pitfall check in `npm test` stops patterns such as writing files directly and deleting whole folders.

### Paths and names from outside

Modpacks, imported instances, zip entries, and mod and world names are all written by someone else.

- Build paths with `safeJoin`, `under` and `fileNameOnly` from `fileops.js` and with `src/shared/pathrules.js`. Don't `path.join` a name from outside.
- Read and write archives with `src/main/engine/zip.js`.
- Put outside text into the interface with `h()` and `textContent`, never `innerHTML`.

### Child processes on Windows

- Command-line programs that run in the background (PowerShell, reg, taskkill, Java detection) pass `windowsHide: true` so no console window flashes up. Only windows meant for the player (the game itself, built-in Windows tools) leave it out.
- Decode child output with `src/main/engine/procenc.js`: prefix PowerShell commands with `PS_UTF8`; decode Java output read all at once with `decodeBytes` and output read line by line with `lineDecoder` (on Chinese Windows, the JVM's own errors are in GBK).
- Chinese user names and paths with spaces or Chinese characters must work.

### Interface text

- Source strings are in Chinese. Add the English entry to `src/shared/i18n/tr-en.js` in the same pull request. For text looked up with `t()`, add an entry to both `zh-CN.js` and `en.js`.

### Learning from other launchers

- If you build a feature similar to one in another launcher, add an entry to `FEATURES` in `src/renderer/js/credits.js` that says whether you followed its implementation, took the idea from it, or wrote a similar feature independently. Then run `node scripts/build-credits.js --public` to update `ACKNOWLEDGEMENTS.md`. CI checks that the two files match.

## Testing

- On Windows, run `npm ci --ignore-scripts`, then `node node_modules/electron/install.js` (it downloads Electron itself), then `npm test`. Open the pull request only when everything passes. Clean `main` fails on two kinds of machines, and CI adjusts both before it runs:
  - `%TEMP%` is an 8.3 short name (`echo %TEMP%` shows `~1`): some Java, shortcut and sandbox checks fail (7 on GitHub's machines). Set TEMP and TMP to the long path and run again.
  - The system code page isn't 936 (English and European Windows): `[8-4] 系统编码和 UTF-8 混着` fails. For that one, CI is the reference.
- Upstream CI runs on `pull_request` (and manual `workflow_dispatch`), running `npm test` on Windows for code changes plus the policy and static checks on Ubuntu. With GitHub's default settings, CI waits for maintainer approval until a contributor has at least one commit or PR merged. You can trigger CI manually on your fork (`workflow_dispatch`) or run `node scripts/pr-policy.js origin/main`, `node scripts/pitfall-check.js`, `node scripts/undef-check.js`, and `node scripts/layer-check.js --strict` locally.
- `npm test` doesn't start the game or use the network. If you change launching, installing, signing in, downloads or modpacks, try it by hand on real Windows and write down the Windows version, what you did and what you saw. The regression tests that need a real game and the network are described at the top of `scripts/regress/run.js` (`--game`, `--flow`, `--real`).
- List what you didn't run or couldn't run.
- The description claims only what the code actually does.

## Code written with AI

This project's code was written by AI in the first place (see the README), so using AI is fine. What you write in the description, test results and bug reports must be something you checked yourself: commands you ran and behaviour you saw.

## License and credit

- Your contribution is released under GPL-3.0-or-later.
- Because the repository is exported, the maintainer may bring your change in through a release commit and close the pull request instead of merging it. Say in the pull request how you want to be credited (your GitHub user name, or a name and email for `Co-authored-by`).
