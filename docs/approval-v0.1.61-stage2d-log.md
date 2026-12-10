# 阶段 2d 审批生产路径验收

工作树与分支均为 `diy-v0.1.61`。起点 `88527f04e`，第一笔提交 `fe8128b8f46af37115d82b0bc9cbd2244e69c57f` 原样保存了 2c 的 18 个文件。提交后检查了已跟踪和未跟踪文件，工作树干净。2d 接续这笔提交，范围为 2c 清单第 1、2、3、6 项。Routine 的授权主体及两组延期用例留在第 4、5 项。

## 四组实测

| 2c 项 | 测试入口与实际观察 |
| --- | --- |
| 1 · 跨端与批量 | `sessions-gate.test.ts` 建立两个 SessionManager。工作端引擎将普通命令置于 pending，主端建立 Bot 投影，通过 `relayPermission` 答复。经过远端答复编码、实际 RPC 参数校验、工作端结算，再回读磁盘审计，actor 为 `relay`。批量用例在 Pi workflow step 先挂起一张会话授权卡，启用引擎后再触发 ask_user，通过公开 `respond` 入口点击第一张卡，第二张以 `batch_session_gate` 结算。两个场景均断言同一 requestId 一条 pending、一条手动结算，重放遭拒。旧工作端缺少 `work-permission-actor` 能力时，托管投影的答复不下发。 |
| 2 · Pi 竞争 | `pi/extension.test.ts` 在同一 tool_call handler 上先允许再拒绝原有免问工具，两次均到达宿主。`pi/connection.test.ts` 将真实引擎返回与写回 Pi RPC 拉开，分别修改策略版本、会话身份、工作目录范围，三例各只有一个 `cancelled: true` 应答。模式重检遇到托管 pending，随后迟到的允许也只产生一个 cancelled。 |
| 3 · OMP / ACP | `acp/omp-access.test.ts` 和 `acp/v2/v2.test.ts` 分别使用 ACP SDK 的 v1、v2 连接及会话审批引擎。两个版本各测两种选项。含 allow_once 时返回一次单次允许，仅给持久选项时返回一次 cancelled。逐例断言 evaluate 次数和传输层响应包数均为 1。 |
| 6 · full-access | `codex/connection.test.ts` 切换托管会话到 agent-full-access，读取发往 app-server 的原生配置，并经命令审批 RPC 实测：`git push --force origin main` 收到 decline，读回审计为 auto_denied / DESTRUCTIVE_GIT_OR_FORCE_PUSH；`git status` 自动收到 accept，两次请求共调用引擎两次。其他适配器的启动配置与覆盖边界见下表。无 gate 的连接在会话快照实测为 uncovered。 |

以上使用仓库的生产适配器、审批实现和协议，Pi 进程、Codex app-server、ACP 对端以及跨主机传输由测试端点驱动。测试不依赖第三方在线账号或两台物理设备。覆盖字段可由会话快照及已有审批事件读取。完全没有原生请求时，通过会话状态表达覆盖范围。

## full-access 原生上报表

`src/shared/permission-modes.ts` 的 `nativeApprovalMode` 负责档位转换。下表的“托管”指启用统一审批且该 harness 被选中。出厂托管名单为 Pi、Antigravity、DeepSeek，其余可在设置中选中。运行时状态同时检查审批设置和实际会话连接。reported-only 表示仅已上报请求的红线可拦，原生自行执行的操作没有全量覆盖。

| harness 与会话档位 | 原生配置或入口 | 是否上报 | 红线可拦范围 |
| --- | --- | --- | --- |
| Pi，托管 full-access | 加载 Kettu 权限扩展，启用 nonce 校验的 tool_call gate，原生免问工具清单置空。Pi ≥1.8 使用 project_trust 隔离项目扩展，较早兼容版本显式加载 gate | 活跃 gate 的工具调用上报 | tool-gate，只承诺该工具入口；无可用门时 uncovered 或拒绝启动 |
| Codex，托管 agent-full-access | read-only 原生模式、readOnly 沙箱、approvalPolicy=untrusted、approvalsReviewer=user | 原生需要批准的操作上报，可信操作可原生执行 | reported-only；已实测命令审批的拒绝、红线代码及安全允许 |
| Codex，非托管 agent-full-access | dangerFullAccess、approvalPolicy=never | 该原生档位不请求批准 | uncovered |
| OMP，托管 full-access | ACP default；上游已处于原生 full-access 时退回 default，宿主保留所选档位 | ACP 权限请求上报 | reported-only |
| Antigravity / agy，托管 full-access | default，创建、恢复、派生均不发送跳过审批的 sh.kettu/session-flag | ACP 权限请求上报 | reported-only |
| Claude Code，托管 bypassPermissions | SDK permissionMode=default，保留 canUseTool，不注入 Kettu 的 allowedTools 快捷放行 | SDK 触发回调的请求上报 | reported-only |
| DeepSeek / DSH，托管 full-access | DSH_PERMISSION_MODE=read-only；切档及恢复经同一原生预设 | DSH 权限请求上报 | reported-only |
| Grok，托管 full-access / yolo | ACP default，YOLO 和自动放行关闭 | ACP 权限请求上报 | reported-only |
| 其他注册 harness，若提供 full-access | 保留上游档位，无托管映射或可证明的工具门 | 取决于上游，未经逐操作验证 | uncovered |

其他注册项按 `src/shared/agents.ts` 的 HarnessId 核对，包括 opencode、auggie、codebuddy、deepagents、dimcode、dirac、glm、nova、qoder、qoder-cn、sigit、agoragentic、autohand、gemini、copilot、qwen、cline、droid、bob、minimax、cursor、kimi、amp、goose、kilo、hermes、muse、codewhale、harn、kimchi、devin、cortex-code、corust-agent、crow-cli、junie、mistral-vibe、poolside、stakpak、vtcode、fast-agent、minion、zcode 和测试适配器 fake-agent。

## 回归记录

2a 日志中的两个命令分别覆盖原 268 例与两个 64 KiB 边界案例。本次 22 个原定向文件共有 282 例通过。与三个跨端补充文件合跑得到 25 文件、384 通过、0 失败、0 跳过。补充文件各为 main/bot-remote-dispatch 21、daemon/hosts 2、remote-host/server 79。单独按原名称过滤的两个边界案例为 2 通过、318 未匹配；它们所在文件也在未过滤的 agent-host 全量中执行。

```sh
pnpm typecheck
pnpm exec vitest run src/agent-host/approval src/shared/approval.test.ts src/main/approval-secrets.test.ts src/main/approval-settings-schema.test.ts src/renderer/src/features/settings/approval-rule-lint.test.ts src/agent-host/attachment-prompt-budget.test.ts src/renderer/src/lib/random-id.test.ts src/renderer/src/stores/reply-comments.test.ts src/main/settings.test.ts src/main/bot-remote-dispatch.test.ts src/daemon/hosts.test.ts src/remote-host/server.test.ts
pnpm exec vitest run src/agent-host/acp/antigravity.test.ts src/agent-host/sessions.test.ts -t 'exact 65,536-byte|antigravity 64 KiB inline prompt budget'
TMPDIR=$(mktemp -d /var/tmp/kettu-stage2d.XXXXXXXX) XDG_DATA_HOME=/tmp/kettu-2d-vitest/data pnpm exec vitest run src/agent-host --maxWorkers=2 --reporter=json --outputFile=/tmp/kettu-2d-checked-full.json
```

中间迭代也出现过定向失败。Codex 回包用例最初给出的原生选项与预期 decline 不一致；指定 accept/decline 后又发现覆盖字段在审计写盘时丢失，已补序列化。跨端扩展合跑第一次得到 380 通过、4 失败，其中 3 条旧版 welcome 精确数组缺少新增能力位，1 条 Bot 全分支测试将两个历史回复放在同一回合却期望单回合回复。已补能力位并为回复 fixture 补真实回合边界，原预期保留。中间 typecheck 指出 Codex 常量缺失、Pi 变量作用域错误，以及新增快照测试误用 options 而非 choices，均已修正。

异步 relay 接入时另有一处插件测试 stub 返回值不符合 void 契约，修正后完整 pnpm typecheck 退出码 0，node、web、tools、shared、plugin-api 均通过。

### 不筛选的 agent-host 全量执行

| 轮次 | 执行条件 | 文件 | 通过 | 失败 | 跳过 |
| --- | --- | ---: | ---: | ---: | ---: |
| A | 默认临时目录，中间版本 | 198 | 3799 | 6 | 0 |
| B | 独立临时目录，4 workers | 198 | 3811 | 2 | 0 |
| C | 公开批量入口，4 workers | 198 | 3808 | 5 | 0 |
| D | 公开 relay 入口，2 workers | 198 | 3811 | 2 | 0 |
| E | 最终工作树，2 workers | 198 | 3811 | 2 | 0 |

全部全量失败按用例合并，同一用例列出失败轮次。

| 失败轮次 | 测试文件及用例 | 实际失败 |
| --- | --- | --- |
| A, B, C, D, E | `agent-host/plugin-runtime/network.test.ts` — blocks undeclared domains, literal loopback/private IPs, and local/internal hosts in proxy mode | Error: https://app.localhost/: expected [Function] to throw error matching /this computer or a private network/ but got 'Could not reach app.localhost (Client…' |
| A | `agent-host/project-repositories.test.ts` — discovers first- and second-level git directory repos while skipping git files, dot folders, node_modules and symlinks | AssertionError: expected true to be false // Object.is equality |
| A | `agent-host/project-repositories.test.ts` — lists root, discovered and added folders with git status, deduplicates, and updates on watch/rescan | AssertionError: expected [ { …(4) }, { …(4) } ] to deeply equal [ { …(4) }, { …(4) } ] |
| A | `agent-host/project-settings.test.ts` — 在 monorepo 子目录中向上发现仓库根项目级技能，并排除 $HOME 下的全局技能目录 | AssertionError: expected { harness: 'opencode', …(3) } to be null |
| A, B, C, D, E | `agent-host/proxy-fetch.test.ts` — fails with the reason when the proxy cannot be reached or refuses the tunnel | Error: Test timed out in 5000ms. |
| A, C | `agent-host/ssh/port-forward.test.ts` — auto-reclaims tunnels on lease revocation, session cleanup, remote disconnect and disconnectAll | Error: promise resolved "undefined" instead of rejecting |
| C | `agent-host/ssh/port-forward.test.ts` — forwards remote loopback port to local 127.0.0.1, serves HTTP preview, reuses idempotently and isolates sessions | Error: promise resolved "undefined" instead of rejecting |
| C | `agent-host/ssh/port-forward.test.ts` — auto-reclaims tunnels when the SSH lease expires automatically | Error: promise resolved "undefined" instead of rejecting |

### 最终审批回归输出

| 文件 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: |
| `acp/antigravity.test.ts` | 112 | 0 | 0 |
| `acp/grok-access.test.ts` | 11 | 0 | 0 |
| `acp/omp-access.test.ts` | 9 | 0 | 0 |
| `acp/v2/v2.test.ts` | 17 | 0 | 0 |
| `approval/sessions-gate.test.ts` | 11 | 0 | 0 |
| `approval/unified-closeout.test.ts` | 7 | 0 | 0 |
| `claude/connection.test.ts` | 172 | 0 | 0 |
| `codex/connection.test.ts` | 106 | 0 | 0 |
| `dsh/connection.test.ts` | 14 | 0 | 0 |
| `pi/connection.test.ts` | 57 | 0 | 0 |
| `pi/extension.test.ts` | 14 | 0 | 0 |

最终全量为 3811 通过、2 失败、0 跳过。四组审批证据已取得；全绿门槛未达到，未推送，阶段 3 暂不可进入。
