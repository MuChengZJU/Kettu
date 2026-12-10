# 阶段 2e · Routine 长期授权

目标工作树和分支均为 `diy-v0.1.61`。起点 `2516ed819` 是已提交的 2d。2c 日志的「六项进度」第 4、5 项是本阶段范围。目标分支没有 `docs/approval-v0.1.61-migration-plan.md`，使用 2c 日志指定的同名 `/tmp` 副本。阶段 2d 的最终全量基线为 3811 通过、2 失败。

## 主体和撤权

授权记录保存在宿主现有的 routines 文件中。每次本机创建和更新都保留原 Routine ID，追加主体 ID、actor、Bot、规范项目路径、grant 快照、请求档位和实际档位。变更等到授权写盘后才返回成功。两次写入之间正在运行的会话携带自己的授权版本，旧版本需要重新授权。

- 有持久 grant 的 agent 主体由宿主根据真实 Bot 与项目产生，与 harness 配置和目标 Routine 的运行 agent 解耦。授权来自本机 Bot 的持久项目或整机 grant。签卡上限还要与发起会话的工作或聊天入口上限、会话档位取交集。一次性授权不会单独生成长期权限。无 Bot 的 agent 提案有独立的无权限归因 ID。
- 工具路径在宿主检查会话专属凭据之后读取实际 Bot。共享文件夹凭据和外部连接不能代签 Routine 变更。卡片、确认、写入使用同一个提案。主体、grant、项目、请求档位或授权版本在等待期间变化时要求重新确认。更新即使再次请求 Routine 当前已有的 full-access，也要执行钳制。
- agent 改写保留以往约束。用户从宿主直接选择档位可以建立新的授权起点，原归因记录仍可审计。缺少本机授权链的历史或同步模板先转人工。同步更新保留本地链并标记需要复核。
- 每次运行开始、宿主收到权限请求及结算前均复核。对仍有效的来源记录逐一读取当前 Bot grant，并与各次写入时的上限取交集。删除、会话归档、旧版本和无法复核均收紧。桌面端将越界请求交给用户，无头宿主拒绝。Bot 绑定的运行还经过目标 Bot 的运行准备和项目授权。来源 Bot 的 full 项目 grant 只覆盖其项目。即使 Routine 本身没有绑定运行 Bot，运行仍采用项目 scope，并清除额外 readRoots；直接由用户设定的普通 full-access 保留全路径读取。原生协议上报覆盖沿用 2d 的逐 harness 结论。

## 四组实测

| 用例 | 入口与观察 |
| --- | --- |
| a · read 请求 full-access | 真实 `RoutineTools.call(update_routine)` 生成卡片，注入确认答复后走 `RoutinesManager.update`。重新打开实际状态文件，原 Routine ID、两条 actor 记录和 read scope 均在。运行创建参数为 read。真实渲染组件使用下述夹具复核了中文文案。 |
| b · 事后撤权 | BotManager 通过公开 update 移除 grant，持久项目查询随即返回 null。另一个用例在同一已启动 Routine 上连续发起请求，先允许项目内 read，收紧后项目外读取被拒，撤权后项目内读取也收到 reject-once。桌面端的独立用例验证出现待确认卡，用户拒绝后原请求收到 reject-once。 |
| c · 无额外目录的显式 full-access | 普通非 Bot Routine 经显式 full-access 路径启动，未传 readRoots，首轮项目外普通读取和搜索自动允许。`#3821` 既有用例通过。真实统一审批入口另外验证同一 Routine 在 full 时项目外读取通过，read 时项目外读取拒绝。祖先项目范围用例验证来源为项目 full grant 的 Routine 越界读取收到 reject-once。现存 L3 红线用例收到 reject-once 并查到 auto_denied 审计。 |
| d · 同 AgentId 隔离 | 两个 `claude-code` Routine 的来源 Bot 和主体 ID 不同。移除 A 的 grant 后，A 的上限为 manual，B 保持 full。另用真实 BotManager 创建同 harness 的两个 Bot，验证错误项目无 grant、撤销 A 后 B 的持久授权仍有效。 |

测试使用真实 Routine 工具、磁盘序列化、BotManager、SessionManager 与审批引擎。确认点击、测试协议对端和会话授权查询由夹具驱动。Kettu 浏览器返回当前消息不来自桌面端，改用独立用户目录的 headless Electron 加载实际确认卡组件。渲染文本摘录如下。

```text
修改定时任务
Bot A 想修改这台电脑上的一个定时任务
权限编辑并运行命令 · 不联网→只读 · 不联网
bot-a · 来源授权上限 read · 请求 full · 被钳制到 read
```

### 定向输出

```text
 ✓ |unit| src/agent-host/routines/manager.test.ts > RoutinesManager > times out a run that stays in waiting state once timeLimitMinutes elapses (#3821) 65ms
 ✓ |unit| src/agent-host/routines/manager.test.ts > RoutinesManager > counts waiting duration toward timeLimitMinutes when resuming or waking from sleep (#3821) 4ms
 ✓ |unit| src/agent-host/routines/manager.test.ts > RoutinesManager > persists, deduplicates, clears readRoots and strips them for Bot-bound routines (#3821) 20ms
 ✓ |unit| src/agent-host/routines/manager.test.ts > Routine durable principals > clamps the confirmed update on disk and at run start, rechecks revocation and isolates identical AgentIds 26ms
 ✓ |isolated| src/agent-host/bots/bots.test.ts > BotManager & BotTools > reads each Routine principal grant from its own persisted Bot and project after revocation 32ms
 ✓ |integration| src/agent-host/sessions.test.ts > Routine readRoots and full-access outside reads (#3821) > allows reads and searches under readRoots and blocks writes or paths outside readRoots 32ms
 ✓ |integration| src/agent-host/sessions.test.ts > Routine readRoots and full-access outside reads (#3821) > covers outside reads and searches under permissionMode full-access while still asking questions 11ms
 ✓ |integration| src/agent-host/sessions.test.ts > Routine readRoots and full-access outside reads (#3821) > auto-allows Pi full-access routine tool calls via sessionAlwaysAllow 11ms
 ✓ |integration| src/agent-host/sessions.test.ts > Routine readRoots and full-access outside reads (#3821) > honors readRoots alongside explicit permissionMode auto without allowing writes 11ms
 ✓ |unit| src/agent-host/approval/sessions-gate.test.ts > SessionManager unified approval gates > rechecks a running Routine for each outside read, project read and revoked headless request 47ms
 ✓ |unit| src/agent-host/approval/sessions-gate.test.ts > SessionManager unified approval gates > keeps a full Routine subject inside its ancestor Bot project 11ms
 ✓ |unit| src/agent-host/approval/sessions-gate.test.ts > SessionManager unified approval gates > requires a user when a Routine grant cannot be rechecked on a desktop host 59ms
 ✓ |unit| src/agent-host/approval/sessions-gate.test.ts > SessionManager unified approval gates > hard-denies a redline in an explicit full-access Routine at the session gate 11ms
 Test Files  4 passed (4)
      Tests  13 passed | 322 skipped (335)
```

322 个 skipped 是按名称过滤的其余测试。2a 与跨端回归沿用 2d 日志列出的 25 个文件，结果如下。

```text
Test Files  25 passed (25)
     Tests  387 passed (387)
```

### 复现命令

```sh
pnpm typecheck
pnpm exec vitest run src/agent-host/routines/manager.test.ts src/agent-host/bots/bots.test.ts src/agent-host/approval/sessions-gate.test.ts src/agent-host/sessions.test.ts -t 'Routine principal|durable principals|running Routine for each|ancestor Bot project|cannot be rechecked|explicit full-access Routine|#3821' --reporter=verbose
TMPDIR=$(mktemp -d /var/tmp/kettu-stage2e.XXXXXXXX) XDG_DATA_HOME=/tmp/kettu-2e-submit-data pnpm exec vitest run src/agent-host --maxWorkers=2 --reporter=json --outputFile=/tmp/kettu-2e-submit-agent-host.json
```

## 全量与阶段门槛

最终工作树使用独立临时目录，agent-host 全量退出码为 1。与 2d 最后一轮相比增加 5 条通过的测试，仍是以下 2 条失败。按完整用例名对照 2d 的 11 个审批回归文件，原有 530 条通过项全部再次通过。2a 的两个 64 KiB 边界用例均在全量中执行并通过。

```text
198 test files
3816 passed, 2 failed, 0 skipped

agent-host/plugin-runtime/network.test.ts
blocks undeclared domains, literal loopback/private IPs, and local/internal hosts in proxy mode
Error: https://app.localhost/: expected [Function] to throw error matching /this computer or a private network/ but got 'Could not reach app.localhost (Client…'

agent-host/proxy-fetch.test.ts
fails with the reason when the proxy cannot be reached or refuses the tunnel
Error: Test timed out in 5000ms.
```

首轮以 /tmp 为测试临时目录，3810 通过、5 失败；另 3 条是 project-repositories.test.ts 的仓库发现、监视/去重两例，及 project-settings.test.ts 的 monorepo 向上查找技能一例。它们在 2d 使用默认临时目录时也出现过。在独立 /var/tmp 条件下两轮均为 3815 通过、2 失败。加入祖先项目边界用例后另跑下述最终轮。

完整 `pnpm typecheck` 的 node、web、tools、shared、plugin-api 五项均通过，退出码 0。

全绿推送条件未满足，保留本地提交。阶段 3 暂不可进入。
