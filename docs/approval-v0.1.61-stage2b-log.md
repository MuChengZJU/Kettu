# 阶段 2b 中间验收（未通过）

目标分支 diy-v0.1.61，2a 基线 42f8bb272。主工作树仍在 diy。2a 日志从目标分支的 docs 读取。代码提交 c87524090，仅覆盖引擎核心；未推送，阶段 3 尚未就绪。

## 已裁定的 Routine 语义

- 用户亲建、首轮、显式档位字面值为 full-access 的非 Bot Routine，routineScope 为 null 表示不额外收窄。全路径普通读取是用户明确授予的范围。若把它作为未知范围处理，会破坏 #3821。实际执行仍与全部祖先和 Bot 授权范围取交集。档位缺失、无法推导、未知 owner 或无法核实其权限时转人工；无人时拒绝。
- full-access Routine 命中 L3 一律硬拒，保留红线审计。引擎分别接收 Routine 的显式档位和有效上限，使祖先收窄到 read-only 后仍能归因并硬拒。Pi 原生 Plan 的非读/搜索禁令也在普通 ceiling 处理前硬拒。
- agent、handoff、webhook 创建的 Routine 按创建者自身上限求交。actor、修改时上限及归因链须由宿主持久化。用户直接在页面修改，使用此次显式选择，并受 L3 和 Bot 祖先约束。
- agent 经 update_routine 修改时，用户点确认不会将该 agent 未拥有的权限转移给它。创建者与修改者的权限取最严交集，保存时钳制。确认卡须显示修改者、其上限与最终档位。运行时再取当时快照与现行授权中较严者，以便撤权即时生效。这段创建、修改与运行链尚未实施。

## 六项进度

| 项 | 当前实现或缺口（行号对应代码提交） |
|---|---|
| 唯一入口 | approval/rules.ts:2217 已移除 adapter optionId 后段放行。sessions.ts:26834 保留插件预检，sessions.ts:26969 仍是旧 askPermission。 |
| Pi | approval/facts.ts:825 已支持冻结 nativePlanForbidden。pi/connection.ts:2399 的旧 recheck 仍在，扩展和风险采集尚未接入。 |
| OMP/ACP | acp/connection.ts:1057 仍把旧 grants 传给策略，公用出口在 :1175 附近；单次送审尚未实现。 |
| Plan | approval/rules.ts:1720 和 approval/engine.test.ts:42 已验证引擎硬拒与红线证据；Pi 生产路径尚未传入。 |
| enforced | approval/rules.ts:44、1730 支持显式 full-access Routine 的红线硬拒。sessions.ts:26658 仍缺来源校验。工作流、Bot、Routine 的完整实时交集尚未接入。 |
| 持久授权 | approval/engine.ts:78 的人工单次选项过滤排除 Bot 持久 ID。bots/manager.ts:4795 仍有排队时提前持久化路径。L1/Bot 优先级、实时撤权、actor 和两端单结算均未验收。 |

以上 src 路径未带前缀者位于 src/agent-host。

## 实测

在目标工作树执行：

```sh
pnpm typecheck
pnpm vitest run src/agent-host/approval src/agent-host/bots/work-session-readonly.test.ts src/agent-host/bots/bot-mcp-grants.test.ts
pnpm vitest run src/agent-host/sessions.test.ts -t 'Routine readRoots and full-access outside reads' --reporter=verbose
pnpm vitest run src/agent-host/approval/engine.test.ts -t 'denies a redline' --reporter=verbose
```

- typecheck 五项全部通过，退出 0。
- 审批与 Bot 子集：16 个文件、93 通过、0 失败。包括原有 Bot 跨宿主路由及直审用例；未验证受管链的跨端 actor。
- #3821：4 通过、0 失败、204 按名称跳过。其中一例显式验证旧 sessionAlwaysAllow 路径，因此本次通过不能计作归并完成。
- 新增引擎红线：3 通过、0 失败、9 跳过（这三例也包含在 93 项之内）。覆盖 Routine full-access，祖先上限收紧至 read-only，以及 Pi Plan 非读调用；三例均断言同一条 auto_denied 审计保留 DESTRUCTIVE_GIT_OR_FORCE_PUSH。
- read-grant agent 提升 Routine 后仍按 read 运行，以及授权收回后运行收紧：两组端到端用例尚未实现、未运行。

实际从 5d0566db4 提取原 sessions-gate.test.ts 与 unified-closeout.test.ts 到同级临时测试文件，运行以下命令，随后清理临时副本。

```sh
pnpm exec vitest run "$gate_probe" "$closeout_probe" -t 'correlates asynchronous shadow scoring|persists "Always allow"|auto-denies L3 redlines immediately' --testTimeout=6000
```

2 个文件、0 通过、4 失败、9 跳过。原 sessions-gate.test.ts:437 的 headless 请求预期 reject-once，实得 allow-once；两种 shadow 时序分别缺少审计和卡片提示（:396、:387）。原 unified-closeout.test.ts:531 未找到 L1 持久按钮。这些为执行路径的缺口。

## 权限主体待决

src/shared/agents.ts:164 的 AgentId 标识 harness 或配置实例；src/agent-host/artifacts/tools.ts:112 的工具调用者按 sessionId 识别；src/agent-host/routines/tools.ts:297 的依赖没有长期授权主体接口。不同 Bot 或普通会话可用同一个 AgentId。按 AgentId 查询当前 grants 会混淆主体。RoutineDraft 和更新均不提供可信的创建/修改身份，页面与工具创建共用 manager.create。现有记录无法仅凭 permissionMode 证明创建来源。

待定的是普通非 Bot agent 的持续授权归属：是否以创建/修改时的原宿主和原会话为主体，归档、删除或无法实时复核便转人工（headless 拒绝），还是应绑定某个独立的、可在会话结束后撤权的长期主体。Bot 上限同理要绑定实际 Bot 和项目。未以 harness id、手动触发标志或未验证的客户端字段代替主体。
