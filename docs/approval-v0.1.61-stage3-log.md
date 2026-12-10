# 阶段 3 · 推送、构建与打包 0.1.61-diy

工作树 `/home/qcy/Kettu/MyFork-worktrees/diy-v0.1.61`，分支 `diy-v0.1.61`。起步 `1a12c825f`，工作树干净，比 `origin/diy-v0.1.61`（`42f8bb272`）多 7 个提交，无 `out/`，`/home/qcy/Kettu/release-0.1.61-diy` 不存在。门槛与定性沿用 2f 日志，数字基线沿用 2e 日志（3816 通过、2 失败、0 跳过）。

## 1 · 门槛与推送

全量在独立临时目录执行，条件与 2e 相同。

```sh
TMPDIR=$(mktemp -d /var/tmp/kettu-stage3-full.XXXXXXXX) XDG_DATA_HOME=/tmp/kettu-3-full-data \
  pnpm exec vitest run src/agent-host --maxWorkers=2 --reporter=json --outputFile=/tmp/kettu-3-full.json
```

| 文件 | 通过 | 失败 | 跳过 | 待办 |
| ---- | ---: | ---: | ---: | ---: |
| 198  | 3816 |    2 |    0 |    0 |

退出码 1，与 2e 的最终轮逐列一致。两条非通过项按完整用例名与错误特征逐例核对，与 2f 定性相符，未并入任何其他失败。

| 完整用例名                                                                                                                                                                    | 错误特征                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent-host/plugin-runtime/network.test.ts` — `network.fetch through a proxy blocks undeclared domains, literal loopback/private IPs, and local/internal hosts in proxy mode` | `Error: https://app.localhost/: expected [Function] to throw error matching /this computer or a private network/ but got 'Could not reach app.localhost (Client…'`（network.test.ts:859） |
| `agent-host/proxy-fetch.test.ts` — `a fetch through the proxy fails with the reason when the proxy cannot be reached or refuses the tunnel`                                   | `Error: Test timed out in 5000ms.`                                                                                                                                                        |

隔离回环下两份文件复验，方法与 2f 日志相同（用户与网络命名空间，私有挂载命名空间内绑定临时 hosts 副本，只启用自身回环设备）。`getent hosts app.localhost` 返回 `127.0.0.1 app.localhost`。

| 文件                             | 通过 | 失败 | 跳过 |
| -------------------------------- | ---: | ---: | ---: |
| `plugin-runtime/network.test.ts` |   25 |    0 |    0 |
| `proxy-fetch.test.ts`            |   13 |    0 |    0 |
| 合计 2 文件                      |   38 |    0 |    0 |

门槛达成，退出码 0。随后推送已获授权的目标分支。

```text
To https://github.com/MuChengZJU/Kettu.git
   42f8bb272..1a12c825f  diy-v0.1.61 -> diy-v0.1.61
```

远端 sha `1a12c825f51cf1291d4087831a51683ac7759eca`，与本地 HEAD 相同。推送后复取确认一致。

## 2 · 构建

`pnpm install --frozen-lockfile` 退出码 0，1.59 s，lockfile 无需重解；`@electron/rebuild` 重编 `node-pty` 成功。

首轮 `pnpm build` 退出码 0、37 s。该轮产物内联的版本为 `0.0.0`，`bin/kettu --version` 据此输出 `0.0.0`。仓库约定与官方发布一致：`main` 常驻 `0.0.0`，发布时由 `release.yml:130-135` 的 `npm pkg set "version=$VERSION"` 在构建前写入版本（`src/daemon/main.ts:28` 从 `package.json` 取 `version`，构建期内联）。因此按同理先置版本、清空 `out/` 后完整重建，构建完成后用 `git checkout -- package.json` 还原，工作树复归干净。

```sh
npm pkg set "version=0.1.61"
rm -rf out
pnpm build
git checkout -- package.json
```

清空重建退出码 0、36 s。`pnpm build` 含完整 `pnpm typecheck`，node、web、tools、shared、plugin-api 五项均通过。

| 阶段                         |            耗时 |
| ---------------------------- | --------------: |
| electron-vite 主进程与预加载 | 2.12 s / 0.19 s |
| electron-vite 渲染层         |          3.80 s |
| daemon                       |          1.27 s |
| web                          |          5.25 s |
| viewers                      |          3.24 s |

产物齐全。

| 目录           |                                                            条目 | 体积 |
| -------------- | --------------------------------------------------------------: | ---: |
| `out/daemon`   | 13（含 57 个 chunk、`quickjs.wasm`、`third-party-notices.txt`） |  22M |
| `out/web`      |                                                               5 |  49M |
| `out/viewers`  |                                                              12 |  34M |
| `out/main`     |                                                               3 |  27M |
| `out/preload`  |                                                               4 | 132K |
| `out/renderer` |                                                               5 |  48M |

warning 仅三类，均与审批引擎和 settings schema 无关：渲染层 8 条、web 8 条、viewers 7 条 CSS 优化提示（viewers 的同一组提示由三次 reporter 输出重复 3 遍）；若干超过 500 kB 的 chunk 体积提示；以及 Vite `configLoader: 'native'` 的前瞻提示。构建日志中没有出现任何审批或设置字段相关的诊断，`out/daemon/main.cjs` 内联 `var version$1 = "0.1.61"`。

## 3 · 打包

组装前先复验官方骨架与锚点一致，`diff -r` 无输出。

```sh
diff -r /home/qcy/.local/share/kettu/versions/0.1.61 /home/qcy/Kettu/official-0.1.61-anchor
```

原子组装按指定顺序执行：`mktemp -d -- /home/qcy/Kettu/release-0.1.61-diy.tmp.XXXXXXXX` 暂存；`cp -a` 官方 `bin helpers node LICENSE`；`daemon/` 取自本分支 `out/daemon`，再放回官方 `daemon/node_modules` 与 `third-party-notices.txt`；`web/`、`viewers/` 取自本分支 `out/`；`mv -T` 原子替换。

首轮暂存以未置版本的 `out/` 组装，发现 `--version` 为 `0.0.0`，该暂存目录已删除，改用置版本后重建的 `out/` 从零重新组装，随后才执行 `mv -T`。

| 校验项                                 | 结果                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------ |
| 顶层条目与官方 `diff`                  | 一致：`LICENSE bin daemon helpers node viewers web`                      |
| `bin`、`helpers`、`node`、`LICENSE`    | `diff -r` 与 `cmp` 均无差异                                              |
| `daemon/node_modules`                  | 与官方逐文件一致                                                         |
| `daemon/third-party-notices.txt`       | 与官方字节一致（sha256 `2865963a…`，本分支 `out/daemon` 同名文件亦相同） |
| `daemon/`、`web/`、`viewers/` 顶层条目 | 与官方一致（13 / 5 / 12）                                                |
| daemon 相对 `require` 解析             | 10 个入口、117 处引用，缺失 0                                            |
| daemon chunk 可达性                    | 磁盘 57 个，全部可由入口到达，无孤立 chunk                               |

daemon 的 chunk 拆分与官方不同：官方 56 个，本分支 57 个（`permission-modes` 并入其他 chunk，新增 `artifacts-…` 与 `canvas-doc-…`），文件总数因此为 4007 对 4006。

```text
$ /home/qcy/Kettu/release-0.1.61-diy/bin/kettu --version
0.1.61
（退出码 0）
```

`du -sh /home/qcy/Kettu/release-0.1.61-diy` 为 234M，与官方骨架的 234M 相同。分项：`node` 122M、`web` 49M、`viewers` 34M、`daemon` 30M、`helpers` 1.4M、`bin` 8.0K、`LICENSE` 36K。

## 4 · 四组审批回归

按迁移计划第 107 至 110 行的四组命令重跑，每组独立临时目录。四组均 0 失败、0 跳过。

| 组                | 文件 | 通过 | 失败 | 跳过 | 耗时 |
| ----------------- | ---: | ---: | ---: | ---: | ---: |
| L3 红线           |    7 |  108 |    0 |    0 |  5 s |
| L1 白名单持久     |    4 |  185 |    0 |    0 |  3 s |
| shadow 审计与结算 |    5 |  255 |    0 |    0 |  5 s |
| Bot 跨端直审      |    3 |   33 |    0 |    0 |  3 s |

```sh
pnpm exec vitest run src/agent-host/approval/{redlines,rules,engine,sessions-gate}.test.ts src/agent-host/pi/{connection,policy}.test.ts src/agent-host/acp/omp-access.test.ts
pnpm exec vitest run src/agent-host/approval/{unified-closeout,session-grants}.test.ts src/main/settings.test.ts src/agent-host/bots/bot-mcp-grants.test.ts
pnpm exec vitest run src/agent-host/approval/{audit,engine,pr2-security-regressions}.test.ts src/agent-host/pi/connection.test.ts src/main/settings.test.ts
pnpm exec vitest run src/agent-host/bots/bot-mcp-grants.test.ts src/main/bot-remote-dispatch.test.ts src/agent-host/approval/pr2-security-regressions.test.ts
```

第四组与计划命令有一处差异：`src/agent-host/bots/bot-approval-release.test.ts` 在 v0.1.61 基线已不存在，`git log --diff-filter=D` 指向 `46b2dd2df`（v0.1.61 的精简测试改动），`git ls-tree` 在 `v0.1.61` 与 `HEAD` 均查无此文件。该文件历史上的跨端 Bot 断言已由 2a 日志记录的 `approval/pr2-security-regressions.test.ts` 与 `bots/bot-mcp-grants.test.ts` 承接，本组即按这两份现存文件执行。

**验证范围声明。** 以上四组与全量测试跑在源码树（`src/` 经 vitest 直接加载），并按本次 `out/` 组装了 `release-0.1.61-diy`。未在产物二进制或产物内的 daemon 上重跑任何审批用例；对产物的验证限于 `--version`、依赖解析与 chunk 可达性三项静态与冒烟检查。

## 5 · 仓库检查的一处既有偏差

`pnpm format:check` 在本阶段起步提交 `1a12c825f` 上不通过，共 15 个文件，均为 2a 至 2f 遗留，与本阶段新增内容无关：

- 文档 8 个：`docs/approval-v0.1.61-{migration-plan,stage1-conflicts,stage2a-log,stage2b-log,stage2c-log,stage2d-log,stage2e-log,stage2f-log}.md`
- 源码 7 个：`src/agent-host/acp/connection.ts`、`src/agent-host/approval/engine.ts`、`src/agent-host/approval/sessions-gate.test.ts`、`src/agent-host/pi/connection.ts`、`src/agent-host/plugin-runtime/channels.ts`、`src/agent-host/sessions.ts`、`src/main/bot-remote-dispatch.ts`

本阶段没有执行 `prettier --write`。原因是那会在打包完成后改动源码，使已组装产物失去与已推送提交的一一对应，并需要重跑门槛与重新打包；该偏差属于阶段 4 的拍板事项。本日志自身已通过 `prettier --check`。据此先说清：CI 只做类型检查与测试，不跑格式检查，因此这一偏差不影响本次门槛结论，但违反 `AGENTS.md` 的完成定义。

## 6 · 边界

未改动 `diy`、`main` 与任何 tag；未重启 daemon、未改 systemd、未写 `~/.local/share/kettu/versions`（只读使用）、未执行 switch-to-diy 脚本；未触碰 `.dev-instance` 与其它 worktree。构建期内联版本所用的 `package.json` 改动已还原，工作树除本日志外干净。

## 结论

门槛、构建、打包、四组回归全部达成，且均落在 `1a12c825f` 这一提交上；该提交已推送为远端 `diy-v0.1.61`。本日志作为推送后的补提交跟进在同一分支，除本文件外不改动任何内容，已组装的 `release-0.1.61-diy` 与 `1a12c825f` 一一对应。具备进入阶段 4。
