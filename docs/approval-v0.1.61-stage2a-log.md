# v0.1.61 阶段 2a

## 基线与提交

工作树为 `/home/qcy/Kettu/MyFork-worktrees/diy-v0.1.61`，起点是发布标签 `46b2dd2df`。主工作树保留在 `diy@5d0566db4`。本阶段在目标工作树使用命令级提交者身份 Codex，没有写入全局 Git 配置。

| 来源 | 落地 | 内容 |
|---|---|---|
| 9594b07e9 | 122bed84d | 非 HTTPS UUID |
| 5fa37edb3 | eb1506a81 | 按完整 prompt 的序列化字节预算降级；首发、重发、steering 及最终 JSON-RPC 帧保护。受保护路径复制后使用副本地址。 |
| 74fda5f44 | 95d523df7 | 本地与远端 Bot 交接摘要；沿用上游两个测试文件的删除。 |
| 51dac2185 | 3f72a9133 | 编辑器评论折叠 |
| e6f919b68 | ed2d7166f | 配额池显示开关；沿用上游两个测试文件的删除。 |
| 5fa37edb3 的补测 | 1c703967e | 文件降级后，prompt 链接、元数据和提示均指向可读副本。 |
| 5d0566db4 的独立部分 | c83e366f0 | 审批核心、加密凭据存储、v1 配置读写、双语 UI、现有 settings API 及卡片展示。 |
| 5d0566db4 的混合测试 | 932e77b19 | 可独立执行的核心断言。 |
| 5d0566db4 的接线断言 | 8be23ce37 | 每个依赖接线用例的原文件、原名、来源行号、断言及恢复入口。 |

`SettingsFile.approval` 通过 v0.1.61 的 SECTION_FIELDS、patch 检查、合并、加载及 host 投影。保留 version 1 和既有设置 API 签名。测试覆盖无 approval 的旧 v1、显式 managedHarnesses 的保存和重载、客户端伪造观察期起点及损坏配置。审批密钥存储类及其单测已迁移；凭据管理和 provider 测试控件均未注册到设置入口。

## 留给阶段 3 的接线断言

每行对应一个原始用例定义。参数化用例只计一次，同一用例的纯核心部分仍执行。行号针对来源提交。

原文件:原用例名 | 5d0566db4 中的引用 | 断言要点 | 依赖 2b 的哪段接线
---|---|---|---
`src/agent-host/approval/sessions-gate.test.ts:lets a relay settle an ordinary command with %s only` | `5d0566db4:src/agent-host/approval/sessions-gate.test.ts:162` | 普通命令的两种一次性答复和 relay 身份（断言行 172, 202, 204） | Sessions.respond / relay
`src/agent-host/approval/sessions-gate.test.ts:seals manualOnce redlines against bot/relay actors and batch session-gate loops` | `5d0566db4:src/agent-host/approval/sessions-gate.test.ts:209` | 红线卡只允许用户单次确认，拒绝 Bot、relay 和批量答复（断言行 217, 256, 257, 265, 266, 267, 275, 284, 300, 304, 308, 311, 312） | Sessions pending 与 actor 校验
`src/agent-host/approval/sessions-gate.test.ts:correlates asynchronous shadow scoring with a manual answer (answer first: %s)` | `5d0566db4:src/agent-host/approval/sessions-gate.test.ts:318` | 两种答复时序的 shadow 审计关联，已答卡不复活（断言行 347, 366, 387, 391, 396, 399, 401） | Sessions shadow 回调与结算
`src/agent-host/approval/sessions-gate.test.ts:auto-denies L3 redlines immediately in headless AutoFix sessions without hanging` | `5d0566db4:src/agent-host/approval/sessions-gate.test.ts:406` | 无人 AutoFix 遇红线立即拒绝（断言行 416, 419, 437, 439, 445） | Sessions headless 分流
`src/agent-host/approval/unified-closeout.test.ts:normalizes underscore agy-fast_fast_* MCP tools in both RuleEngine and legacy agy-auto-policy` | `5d0566db4:src/agent-host/approval/unified-closeout.test.ts:54` | 旧 Agy gate 对别名的精确 allow/source（断言行 78） | ACP Agy 旧策略兼容
`src/agent-host/approval/unified-closeout.test.ts:reads agy settings.json permissions.allow with ask and L3 redline priority` | `5d0566db4:src/agent-host/approval/unified-closeout.test.ts:210` | **PENDING 2b**：从真实配置文件读回三个精确 allow/ask 项；引擎优先级断言继续执行（断言行 232, 233, 234） | AgyUserAskRules.readRules
`src/agent-host/approval/unified-closeout.test.ts:persists "Always allow" back to ApprovalSettings, hot-reloads RuleEngine across sessions/harnesses, and blocks non-user actors` | `5d0566db4:src/agent-host/approval/unified-closeout.test.ts:354` | 持久选项、用户身份、热更版本、跨 harness 重用及强推红线（断言行 469, 523, 531, 532, 535, 550, 551, 556, 557, 575, 593, 618, 622, 623, 630） | Sessions 持久化和答复
`src/agent-host/approval/unified-closeout.test.ts:closes all R1 security review edges: env-prefix L3/L1 parity, abbreviated git flags, run_checks hardening, read-only MCP ceiling, ask parity, extraCapabilities, and atomic grant flush/capacity` | `5d0566db4:src/agent-host/approval/unified-closeout.test.ts:735` | flush 完成后返回、容量拒绝、写失败回滚；保留纯容量检查（断言行 949, 950, 951, 952, 974, 1002, 1003） | settings-call 与 Sessions 授权落盘
`src/agent-host/approval/pr2-security-regressions.test.ts:blocks relayPermission and non-user respond on escalated manualOnce card while forwarding verified actor` | `5d0566db4:src/agent-host/approval/pr2-security-regressions.test.ts:226` | 升级卡 relay/Bot 拒绝，转发已验证 actor（断言行 266, 273, 276, 286, 297, 298） | Bot 主卡与工作会话答复
`src/agent-host/approval/pr2-security-regressions.test.ts:preserves verified actor across queued heldAnswers resume in BotManager (P1-1)` | `5d0566db4:src/agent-host/approval/pr2-security-regressions.test.ts:301` | 排队恢复保留 actor（断言行 398, 417, 418, 419, 424, 425, 426） | BotManager heldAnswers
`src/agent-host/approval/pr2-security-regressions.test.ts:emits approvalManaged guard in Pi extension source so managed calls never bypass host` | `5d0566db4:src/agent-host/approval/pr2-security-regressions.test.ts:431` | 扩展源码含受管标志与早退保护（断言行 435, 436） | Pi extension
`src/agent-host/approval/pr2-security-regressions.test.ts:refuses to start a managed Pi session when extension is missing or version is below EXTENSION_SINCE` | `5d0566db4:src/agent-host/approval/pr2-security-regressions.test.ts:439` | 不支持 gate 的旧版拒绝启动受管会话（断言行 455） | Pi connection 启动协商
`src/agent-host/approval/pr2-security-regressions.test.ts:recovers real tool name via throughGateway + agyToolName even when display title differs` | `5d0566db4:src/agent-host/approval/pr2-security-regressions.test.ts:460` | 解包真实工具名及展示标题（断言行 472, 473） | ACP Agy gateway
`src/agent-host/approval/pr2-security-regressions.test.ts:evaluates agyUserAskRules BEFORE stale sessionGrants in evaluateAgyPermission` | `5d0566db4:src/agent-host/approval/pr2-security-regressions.test.ts:476` | 旧授权遇显式 ask 时返回 ask 且无 grant（断言行 494, 496） | ACP Agy 旧策略
`src/agent-host/approval/pr2-security-regressions.test.ts:forbids batch auto-resolve and non-user actors on force-manual, ceiling-exceeded, and audit-unhealthy cards` | `5d0566db4:src/agent-host/approval/pr2-security-regressions.test.ts:718` | 强制人工、上限与审计异常卡的单次及主体限制（断言行 768, 771, 778, 798） | Sessions pending 与批量结算
`src/agent-host/approval/pr2-security-regressions.test.ts:assigns unique monotonic requestIds to consecutive auto-approvals, redacts CLI secrets, and trips circuit breaker on rotation failure` | `5d0566db4:src/agent-host/approval/pr2-security-regressions.test.ts:801` | 连续三次自动答复的选项、审计数量、不同 requestId、目标摘要；保留脱敏和轮转断言（断言行 834, 840, 842, 843） | Sessions ID 与审计关联
`src/agent-host/approval/pr2-security-regressions.test.ts:maps both bash and pwsh as shell tools with explicit posix/powershell syntax` | `5d0566db4:src/agent-host/approval/pr2-security-regressions.test.ts:886` | bash/pwsh 成员、语法映射及非 shell 工具；保留事实和红线精确断言（断言行 887, 888, 889, 890, 891） | DSH mapper 到事实输入
`src/agent-host/approval/pr2-security-regressions.test.ts:maintains identical manualOnce verdict, actor enforcement, and unique audit IDs across every settlement path` | `5d0566db4:src/agent-host/approval/pr2-security-regressions.test.ts:913` | 跨协议卡片、远端答复和两条审计 ID/actor/红线的一致性（断言行 929, 973, 974, 977, 987, 1053, 1054, 1065, 1082, 1083, 1084, 1085, 1086, 1087, 1088, 1089, 1090） | ACP → Sessions → Bot → remote
`src/agent-host/approval/pr2-security-regressions.test.ts:3) locks pending card immediately when pending_approval audit fails and blocks batch auto-resolve when audit is unhealthy` | `5d0566db4:src/agent-host/approval/pr2-security-regressions.test.ts:1177` | 写审计失败或中途不健康时收紧人工卡、批量不结算（断言行 1236, 1237, 1238, 1247, 1250, 1265, 1308, 1336, 1345, 1355） | Sessions 在途复核
`src/agent-host/approval/pr2-security-regressions.test.ts:4) propagates allowedActors on escalated Bot cards and waits for work-side confirmation before settling secondary card` | `5d0566db4:src/agent-host/approval/pr2-security-regressions.test.ts:1358` | 升级卡允许主体和两端确认顺序（断言行 1448, 1457, 1466, 1476, 1477, 1482） | BotManager / Sessions 跨端结算

三个混合文件共 **20 个需恢复的原始用例定义**。

文件 | 原始 expect 调用位置 | 本期保留 | 接线部分
---|---:|---:|---:
sessions-gate | 30 | 2 | 28
unified-closeout | 64 | 38 | 26
pr2-security-regressions | 91 | 25 | 66

## 设置界面与宿主能力

设置界面仅使用 v0.1.61 已有的 settings store/update。Tier 的协议、模型、endpoint、阈值、观察期和保存可独立迁移。凭据列表、创建、删除、绑定及连接测试需要未迁移的 approvalSecrets IPC 和 approval.testProvider。对应控件及处理器保存在 5d0566db4:src/renderer/src/features/settings/approval-smart-rows.tsx:330–401,510–588,593–603,649–699，阶段 3 随真实 API 恢复。

三个混合文件之外，另有 1 个 RPC 验证用例待恢复。

原文件:原用例名 | 5d0566db4 中的引用 | 断言要点 | 依赖 2b 的哪段接线
---|---|---|---
src/agent-host/approval/providers/protocol.test.ts:accepts only a saved tier ID for connectivity tests | 5d0566db4:src/agent-host/approval/providers/protocol.test.ts:69 | 接受已保存 tier1，拒绝配置覆写、额外 endpoint 和未知 ID | HostContract/validate 注册 approval.testProvider，与宿主 provider 测试一并恢复

阶段 3 恢复清单合计 **21 个原始用例定义**（其中两个参数化定义各展开两例）。

## 暂存项（未接线）

| 文件 | 状态及接入函数 |
|---|---|
| `src/renderer/src/features/settings/approval-smart-rows.tsx`、`src/main/approval-secrets.ts` | **PENDING 2b**。设置页目前只保存配置。由实际 IPC/host-admin 接入 `ApprovalSecrets.load/list/upsert/delete` 后，再在 `TierEditor` 恢复凭据控件。连通性测试从已验证的 `approval.testProvider` 转到 `ApprovalEngine.testProvider`，只接收已保存 tier ID。文件头已标 TODO。 |
| `src/agent-host/approval/unified-closeout.test.ts` | **PENDING 2b**。规则优先级测试直接传入 diy 解码器产生的 allow/ask 结构。在 `AgyUserAskRules.readRules` 与 ACP adapter 接通后，恢复真实 settings.json 的解码、裸 MCP 名称及文件读回断言。 |
| `src/renderer/src/features/session/entries/permission-card.tsx` | 纯展示已接入，红线、shadow 提示与精细授权按钮依赖 `SessionManager.askPermission/respond` 提供元数据并校验选项。 |
| `src/agent-host/approval/{engine,rules}.ts` | 核心可独立执行。2b 将 `SessionManager.requestPermission → askPermission → ApprovalEngine.evaluate` 接成一次裁决；引入 Pi/OMP 风险事实时一并移除受管请求对旧 adapter allow、scope 和 session gate 的信任，补足事实不完整、Plan 硬禁、父子上限与撤权复核。 |

## 2b 工作量重估

单人熟悉宿主审批链，预计 **3–4.5 人日**。这是剩余实施估算。阶段 1 的 6–9 人日含全部六项及双端验收，口径更广。

| 剩余工作 | 人日 | 当前分支上的依据 |
|---|---:|---|
| Sessions 裁决、单 pending、身份/批量/撤权、shadow 及 Bot 投影结算 | 1.5–2 | 原审批补丁在 sessions.ts 为 +888/−123；当前 requestPermission、askPermission、respond 都仍走上游裁决。三个混合文件中 120 处断言要随接线恢复。 |
| Pi 策略、extension 与 connection | 0.75–1.25 | handlePermissionGate 仍需统一 full-access 和普通调用；recheckPendingGates 的在途处理、Plan 硬禁及原生/受管切换均需回归。 |
| ACP v1/v2、Agy/OMP 和宿主整合验证 | 0.75–1.25 | 原审批差量分别 +191/−44、+91/−0；需从 OMP 风险与授权中提取事实，保留插件预检、交互表单路由及协议单次答复。 |

本估算含关键接线定向回归。阶段 3 的全部跨端联调、凭据 IPC 完整上线及最终发布验收另计。审批移植相对第五个非审批提交对 sessions.ts、pi/connection.ts、pi/policy.ts、acp/connection.ts、acp/v2/connection.ts 的差异均为空。

## 验证记录

所有命令均在指定工作树执行。安装输出为 `Done in 9s using pnpm v10.11.1`。

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm exec vitest run src/agent-host/approval src/shared/approval.test.ts src/main/approval-secrets.test.ts src/main/approval-settings-schema.test.ts src/renderer/src/features/settings/approval-rule-lint.test.ts src/agent-host/attachment-prompt-budget.test.ts src/renderer/src/lib/random-id.test.ts src/renderer/src/stores/reply-comments.test.ts src/main/settings.test.ts
pnpm exec vitest run src/agent-host/acp/antigravity.test.ts src/agent-host/sessions.test.ts -t 'exact 65,536-byte|antigravity 64 KiB inline prompt budget'
```

```text
Test Files  22 passed (22)
     Tests  268 passed (268)
  Duration  3.22s

Test Files  2 passed (2)
     Tests  2 passed | 317 skipped (319)
  Duration  4.08s
```

合计 270 项通过，0 项失败。317 项是按名称过滤的无关用例。第一组输出中有 Node 关于 `--localstorage-file` 的警告。三份混合测试对照原提交逐条核验，核心 expect 完整表达式共 65 条（含嵌套调用、匹配器及预期值），其余 120 处逐行索引如上。初次带入完整接线测试时为 87 通过、20 失败；此数仅用于定位未接线的范围。

独立 Vite 服务与隔离配置的无头 Electron 成功打开 Web 客户端，显示浏览器配对页。Kettu 可视浏览器因本轮消息没有桌面端上下文而不可用。此检查未配对真实设备，未覆盖已登录设置页的交互。

最终代码提交 932e77b19 的 `pnpm typecheck` 退出码为 **0**。实际执行的五项为 typecheck:node、typecheck:web、typecheck:tools、typecheck:shared、typecheck:plugin-api，均无 TypeScript 诊断。Git diff --check 通过。
