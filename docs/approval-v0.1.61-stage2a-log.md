# v0.1.61 阶段 2a

## 留给阶段 3 的接线断言

每行对应一个原始用例定义。参数化用例只计一次，同一用例的纯核心部分仍执行。行号针对来源提交。

原文件:原用例名 | 5d0566db4 中的引用 | 断言要点 | 依赖 2b 的哪段接线
---|---|---|---
`src/agent-host/approval/sessions-gate.test.ts:lets a relay settle an ordinary command with %s only` | `5d0566db4:src/agent-host/approval/sessions-gate.test.ts:162` | 普通命令的两种一次性答复和 relay 身份（断言行 172, 202, 204） | Sessions.respond / relay
`src/agent-host/approval/sessions-gate.test.ts:seals manualOnce redlines against bot/relay actors and batch session-gate loops` | `5d0566db4:src/agent-host/approval/sessions-gate.test.ts:209` | 红线卡只允许用户单次确认，拒绝 Bot、relay 和批量答复（断言行 217, 256, 257, 265, 266, 267, 275, 284, 300, 304, 308, 311, 312） | Sessions pending 与 actor 校验
`src/agent-host/approval/sessions-gate.test.ts:correlates asynchronous shadow scoring with a manual answer (answer first: %s)` | `5d0566db4:src/agent-host/approval/sessions-gate.test.ts:318` | 两种答复时序的 shadow 审计关联，已答卡不复活（断言行 347, 366, 387, 391, 396, 399, 401） | Sessions shadow 回调与结算
`src/agent-host/approval/sessions-gate.test.ts:auto-denies L3 redlines immediately in headless AutoFix sessions without hanging` | `5d0566db4:src/agent-host/approval/sessions-gate.test.ts:406` | 无人 AutoFix 遇红线立即拒绝（断言行 416, 419, 437, 439, 445） | Sessions headless 分流
`src/agent-host/approval/unified-closeout.test.ts:normalizes underscore agy-fast_fast_* MCP tools in both RuleEngine and legacy agy-auto-policy` | `5d0566db4:src/agent-host/approval/unified-closeout.test.ts:54` | 旧 Agy gate 对别名的精确 allow/source（断言行 78） | ACP Agy 旧策略兼容
`src/agent-host/approval/unified-closeout.test.ts:reads agy settings.json permissions.allow with ask and L3 redline priority` | `5d0566db4:src/agent-host/approval/unified-closeout.test.ts:210` | 从真实配置文件读回三个精确 allow/ask 项；引擎优先级断言继续执行（断言行 232, 233, 234） | AgyUserAskRules.readRules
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
