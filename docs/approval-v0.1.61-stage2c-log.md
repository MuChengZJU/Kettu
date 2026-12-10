# 阶段 2c 中间验收

结论：验收未通过。基线为目标工作树 diy-v0.1.61 的 88527f04e。修改保留在该工作树，未提交、未推送。目标分支未收录 migration-plan，核对了 /tmp/approval-v0.1.61-migration-plan.md 同名副本与仓内 2b 日志。

## 六项进度

|项|实现与未验证范围|
|---|---|
|Sessions 唯一裁决|已将生产 Host 的引擎注入 Sessions。普通请求在 askPermission 分配 ID，evaluate 后直接处理 allow/deny，ask 跳过旧 scope、Bot 和 session 自动答复。已核对 rules 无 adapterCandidate.optionId 末端放行。仍缺跨端及批量答复对所有 ask 的验收，Host 的 Bot 投影回调仍未向 manager 传递 actor；不能宣布端到端唯一裁决已收口。|
|Pi|生产路径构建冻结的 nativePlanForbidden，托管 pending 不再设置 autoAllowed，模式重检撤卡取消。仍缺扩展热切换、版本/身份/范围变化与原 RPC 竞争的生产路径测试。|
|OMP/ACP|已拦住受管请求在 ACP v1 的提前 allow，并隔离 OMP 旧 grants 的读取与写入。v2 增加事实采集。仍缺托管生产协议一次裁决、一次返回与 sticky-only 的验收。|
|Routine 主体|仍缺独立长期主体、actor 链、可信创建与修改来源的落盘和实时复核。本轮没有使用 AgentId 或手动触发标志替代主体。|
|两组 Routine 用例|仍缺。未执行 read-grant 修改 full-access 的落盘/显示/运行联测及撤权收紧用例。|
|full-access 红线|首轮 Routine 经真实 Sessions 的 hard deny 已通过，验证 evaluate 仅一次、reject-once、同一会话的 auto_denied、ruleId 和红线代码。无法据此证明所有原生 harness 都上报执行请求。|

## 需要停下的覆盖冲突

受管普通请求与完全不经过权限 RPC 的本地执行，覆盖范围不同。src/shared/routines.ts 允许 Codex Routine；src/shared/permission-modes.ts 将 Codex 的第四档映射到 agent-full-access。src/agent-host/codex/config.ts 的该模式使用 never 和 dangerFullAccess，connection.ts 把这些参数传给 app-server。即使所有到达 Sessions 的请求都拒绝，仍不能保证原生模式中的每次红线操作都会生成请求。若阶段 3 要求全 harness 执行级保证，需要具备逐操作拦截能力，或明确这类模式可用的范围。本轮按停点保留原生模式。这项覆盖冲突独立于 Routine 授权主体的既有裁定。

## 真实用例对照

用 5d0566db4 的原始两个测试文件作临时探针；仅运行指定四例。临时探针已经清理。基线为 0 通过、4 失败、9 按名称过滤。复测两个正式文件所有用例，合计 15 通过、0 失败、0 跳过。

|用例|修前|修后|
|---|---|---|
|AutoFix headless 红线|期望 reject-once，实得 allow-once，后续审计断言未执行|真实 AutoFix turn → target.requestPermission → Sessions，evaluate 调用一次，reject-once；同一 sessionId 有 auto_denied 与 DESTRUCTIVE_GIT_OR_FORCE_PUSH|
|先人工答复|审计数组为空|同一 requestId 有 shadow_scored 与 manual_denied，卡未复活|
|先 shadow|卡片 verdict 为 undefined|待审卡显示 allow 提示，人工拒绝正常结算|
|L1 持久按钮|persistOpt 为 undefined|按钮存在，跨会话规则热更与非用户限制通过|

首次完整恢复两文件时 12 通过、1 失败（unified-closeout 的 append_approval_grant 落盘断言）；接通设置调用后复测通过。生产 Host 的旁听凭据通路仍不完整，shadow 时序测试使用注入的 coordinator。

## 命令与结果

```text
pnpm typecheck
typecheck:node / web / tools / shared / plugin-api 均通过，exit 0

2a 原 22 文件组（路径见阶段 2a 日志），包含本轮恢复和新增用例
Test Files  22 passed (22)
Tests       279 passed (279)

pnpm exec vitest run src/agent-host/acp/antigravity.test.ts src/agent-host/sessions.test.ts -t 'exact 65,536-byte|antigravity 64 KiB inline prompt budget'
Test Files  2 passed (2)
Tests       2 passed | 317 skipped (319)
```

全量命令为 `pnpm exec vitest run src/agent-host --maxWorkers=4 --reporter=json`，XDG_DATA_HOME 使用临时目录。下列各次输出独立计数。首次在只读沙箱因 Vite 配置缓存 EROFS 未启动，随后在指定工作树运行。

### 第一次全量

`3160 passed | 5 failed | 0 skipped`；198 个文件。

- src/agent-host/sessions.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/acp/antigravity.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/integration/account-switch-release.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/integration/host-basics.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/integration/session-dispatcher.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/integration/session-requests.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/integration/session-rewind.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/plugin-runtime/network.test.ts — blocks undeclared domains, literal loopback/private IPs, and local/internal hosts in proxy mode。Error: https://app.localhost/: expected [Function] to throw error matching /this computer or a private network/ but got 'Could not reach app.localhost (Client…'
- src/agent-host/worktrees/task-folder.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/integration/plugins/plugin-capabilities.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/claude/claude-root-sandbox.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/agents.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/antigravity-sign-in.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/project-repositories.test.ts — discovers first- and second-level git directory repos while skipping git files, dot folders, node_modules and symlinks。AssertionError: expected true to be false // Object.is equality
- src/agent-host/project-repositories.test.ts — lists root, discovered and added folders with git status, deduplicates, and updates on watch/rescan。AssertionError: expected [ { …(4) }, { …(4) } ] to deeply equal [ { …(4) }, { …(4) } ]
- src/agent-host/project-settings.test.ts — 在 monorepo 子目录中向上发现仓库根项目级技能，并排除 $HOME 下的全局技能目录。AssertionError: expected { harness: 'opencode', …(3) } to be null
- src/agent-host/proxy-fetch.test.ts — fails with the reason when the proxy cannot be reached or refuses the tunnel。Error: Test timed out in 5000ms.
- src/agent-host/acp/agy-questions.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/acp/antigravity-agents.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/acp/codebuddy-tools.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/acp/cursor-config.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/acp/grok-access.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/acp/kettu-calls.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/acp/list-sessions.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/acp/omp-access.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/acp/rpc-error.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/acp/sign-in.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/approval/sessions-gate.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/approval/unified-closeout.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/bots/bot-main-permissions.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/bots/bot-mcp-grants.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/bots/work-session-readonly.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/codex/originator.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/harnesses/sign-in-refresh.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/providers/session-isolation.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/sessions/autofix-permissions.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/sessions/exit-enospc.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/sessions/inter-session-comm.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/sessions/session-wake-config.test.ts：收集失败，重复导入 agyMcpOrigin。
- src/agent-host/acp/v2/v2.test.ts：收集失败，重复导入 agyMcpOrigin。

### 修正重复导入后

`3790 passed | 5 failed | 0 skipped`；198 个文件。

- src/agent-host/plugin-runtime/network.test.ts — blocks undeclared domains, literal loopback/private IPs, and local/internal hosts in proxy mode。Error: https://app.localhost/: expected [Function] to throw error matching /this computer or a private network/ but got 'Could not reach app.localhost (Client…'
- src/agent-host/project-repositories.test.ts — discovers first- and second-level git directory repos while skipping git files, dot folders, node_modules and symlinks。AssertionError: expected true to be false // Object.is equality
- src/agent-host/project-repositories.test.ts — lists root, discovered and added folders with git status, deduplicates, and updates on watch/rescan。AssertionError: expected [ { …(4) }, { …(4) } ] to deeply equal [ { …(4) }, { …(4) } ]
- src/agent-host/project-settings.test.ts — 在 monorepo 子目录中向上发现仓库根项目级技能，并排除 $HOME 下的全局技能目录。AssertionError: expected { harness: 'opencode', …(3) } to be null
- src/agent-host/proxy-fetch.test.ts — fails with the reason when the proxy cannot be reached or refuses the tunnel。Error: Test timed out in 5000ms.

### 最终工作树全量

`3789 passed | 7 failed | 0 skipped`；198 个文件。

- src/agent-host/plugin-runtime/network.test.ts — blocks undeclared domains, literal loopback/private IPs, and local/internal hosts in proxy mode。Error: https://app.localhost/: expected [Function] to throw error matching /this computer or a private network/ but got 'Could not reach app.localhost (Client…'
- src/agent-host/project-repositories.test.ts — discovers first- and second-level git directory repos while skipping git files, dot folders, node_modules and symlinks。AssertionError: expected true to be false // Object.is equality
- src/agent-host/project-repositories.test.ts — lists root, discovered and added folders with git status, deduplicates, and updates on watch/rescan。AssertionError: expected [ { …(4) }, { …(4) } ] to deeply equal [ { …(4) }, { …(4) } ]
- src/agent-host/project-settings.test.ts — 在 monorepo 子目录中向上发现仓库根项目级技能，并排除 $HOME 下的全局技能目录。AssertionError: expected { harness: 'opencode', …(3) } to be null
- src/agent-host/proxy-fetch.test.ts — fails with the reason when the proxy cannot be reached or refuses the tunnel。Error: Test timed out in 5000ms.
- src/agent-host/ssh/port-forward.test.ts — auto-reclaims tunnels on lease revocation, session cleanup, remote disconnect and disconnectAll。Error: promise resolved "undefined" instead of rejecting
- src/agent-host/ssh/port-forward.test.ts — auto-reclaims tunnels when the SSH lease expires automatically。Error: promise resolved "undefined" instead of rejecting

### 四个失败文件独立复测，TMPDIR=/var/tmp

`73 passed | 2 failed | 0 skipped`；4 个文件。

- src/agent-host/plugin-runtime/network.test.ts — blocks undeclared domains, literal loopback/private IPs, and local/internal hosts in proxy mode。Error: https://app.localhost/: expected [Function] to throw error matching /this computer or a private network/ but got 'Could not reach app.localhost (Client…'
- src/agent-host/proxy-fetch.test.ts — fails with the reason when the proxy cannot be reached or refuses the tunnel。Error: Test timed out in 5000ms.

### SSH 转发文件独立复测

`11 passed | 0 failed | 0 skipped`；1 个文件。


## 过滤清单

正式审批两文件与最终全量均零跳过。下面每条对应一次按名称过滤，不计入该次通过数。


<details><summary>原始四例基线，过滤其余九例</summary>

- src/agent-host/approval/sessions-gate.test.ts — SessionManager unified approval gates lets a relay settle an ordinary command with allow-once only
- src/agent-host/approval/sessions-gate.test.ts — SessionManager unified approval gates lets a relay settle an ordinary command with reject-once only
- src/agent-host/approval/sessions-gate.test.ts — SessionManager unified approval gates seals manualOnce redlines against bot/relay actors and batch session-gate loops
- src/agent-host/approval/sessions-gate.test.ts — SessionManager unified approval gates preserves backward-compatible isThreadEntry validation for manualOnce and policy permissionResult
- src/agent-host/approval/unified-closeout.test.ts — Unified cross-harness approval closeout normalizes underscore agy-fast_fast_* MCP tools in both RuleEngine and legacy agy-auto-policy
- src/agent-host/approval/unified-closeout.test.ts — Unified cross-harness approval closeout allows harmless Git commands in L1 while preserving L3 redlines and read-only ceilings
- src/agent-host/approval/unified-closeout.test.ts — Unified cross-harness approval closeout reads agy settings.json permissions.allow with ask and L3 redline priority
- src/agent-host/approval/unified-closeout.test.ts — Unified cross-harness approval closeout handles Antigravity managed Auto mode workspace writes, safe dev commands, and external MCP without agy-auto-policy duplication
- src/agent-host/approval/unified-closeout.test.ts — Unified cross-harness approval closeout closes all R1 security review edges: env-prefix L3/L1 parity, abbreviated git flags, run_checks hardening, read-only MCP ceiling, ask parity, extraCapabilities, and atomic grant flush/capacity

</details>

<details><summary>2a 两个预算用例，过滤其余 317 例</summary>

- src/agent-host/sessions.test.ts — the session index writes a session that first enters it at once, before a crash can lose it
- src/agent-host/sessions.test.ts — the session index persists dismissed GitHub references and keeps them out of summary.prs and future gitEvents
- src/agent-host/sessions.test.ts — importing a session from a terminal refuses one a terminal still has open, and keeps nothing of it
- src/agent-host/sessions.test.ts — importing a session from a terminal keeps how its last request ran and its cache, and sends the guide ahead
- src/agent-host/sessions.test.ts — importing a session from a terminal refuses a session id its agent does not list for the folder, and keeps nothing of it
- src/agent-host/sessions.test.ts — importing a session from a terminal looks through every page its agent lists
- src/agent-host/sessions.test.ts — importing a session from a terminal stops looking at a cursor its agent gives twice
- src/agent-host/sessions.test.ts — importing a session from a terminal refuses an agent that cannot list its sessions, which it cannot check
- src/agent-host/sessions.test.ts — importing a session from a terminal copies one a terminal has open when asked to fork, with the settings of the original
- src/agent-host/sessions.test.ts — cross-folder Codex session import into a target project lists exact matches by default and all folders with original cwd when requested
- src/agent-host/sessions.test.ts — cross-folder Codex session import into a target project batch imports moved and worktree Codex sessions into a chosen target project and rejects unknown ids
- src/agent-host/sessions.test.ts — cross-folder Codex session import into a target project deduplicates re-imports, restores archived sessions, and updates target project when reassigned
- src/agent-host/sessions.test.ts — cross-folder Codex session import into a target project opens and continues a migrated Codex session cleanly under the target project path
- src/agent-host/sessions.test.ts — restoring an archived session puts its project back in the list, which the sidebar shows it under
- src/agent-host/sessions.test.ts — restoring an archived session unarchives the owning project when restoring one of its archived sessions
- src/agent-host/sessions.test.ts — archiving a project while preserving session history keeps active and archived session records intact and blocks prompts until unarchived
- src/agent-host/sessions.test.ts — archiving a session without its sub-sessions leaves its sub-sessions in the list on their own, and its subagents with it
- src/agent-host/sessions.test.ts — archiving a session without its sub-sessions puts them back under it when restored after a restart, unpinned, unless gone
- src/agent-host/sessions.test.ts — archiving a session without its sub-sessions archives the whole tree by default
- src/agent-host/sessions.test.ts — answering a problem report revives a session that was released, so its card still takes the answer
- src/agent-host/sessions.test.ts — answering a problem report reads a stopped session history from its stored thread without reviving it
- src/agent-host/sessions.test.ts — answering a problem report writes what a live session holds before it finds in the stored messages
- src/agent-host/sessions.test.ts — answering a problem report reads a page of a stopped session history without loading its whole thread
- src/agent-host/sessions.test.ts — storing a thread again stores the head of a session its agent renewed, not its whole thread again
- src/agent-host/sessions.test.ts — storing a thread again writes an edit whose write failed again from its cut, not whole
- src/agent-host/sessions.test.ts — storing a thread again writes again from the first entry of a failed write another went after
- src/agent-host/sessions.test.ts — storing a thread again never replaces the stored thread with the part of it memory holds
- src/agent-host/sessions.test.ts — a long thread, of which memory holds the recent turns holds its recent turns whole and only the small entries before them
- src/agent-host/sessions.test.ts — a long thread, of which memory holds the recent turns reads an entry it left in the store back before changing it
- src/agent-host/sessions.test.ts — a long thread, of which memory holds the recent turns puts an entry it left in the store back in its place when added again
- src/agent-host/sessions.test.ts — a long thread, of which memory holds the recent turns reads the whole thread back for what needs it, keeping what memory added
- src/agent-host/sessions.test.ts — a long thread, of which memory holds the recent turns lets the earlier agent entries go once they are stored
- src/agent-host/sessions.test.ts — a long thread, of which memory holds the recent turns keeps a thread it read back whole a while, for the work that read it
- src/agent-host/sessions.test.ts — a long thread, of which memory holds the recent turns keeps the positions of what it left in the store when an edit cuts after them
- src/agent-host/sessions.test.ts — signing in settles the notice that asked for it once the agent reports it is signed in
- src/agent-host/sessions.test.ts — starting a session without a prepared one starts in the mode the settings name for new sessions, as a prepared one does
- src/agent-host/sessions.test.ts — preparing and adopting sub-sessions under a worktree parent opens the prepared session in the parent worktree and preserves it on adoption
- src/agent-host/sessions.test.ts — preparing and adopting sub-sessions under a worktree parent does not mix main-repository and worktree-child prepared sessions in cache or adoption
- src/agent-host/sessions.test.ts — preparing and adopting sub-sessions under a worktree parent recreates a missing parent worktree during prepare via cwdOf
- src/agent-host/sessions.test.ts — preparing and adopting sub-sessions under a worktree parent rejects prepare cleanly without falling back to the project folder when the parent branch is gone
- src/agent-host/sessions.test.ts — preparing and adopting sub-sessions under a worktree parent hides prepared sub-sessions from inspectWorktree and drops them on removeWorktree
- src/agent-host/sessions.test.ts — empty-replay guard and recovery of cached empty imported threads does not cache a 0-entry replay to threads.db, and caches once entries later arrive
- src/agent-host/sessions.test.ts — empty-replay guard and recovery of cached empty imported threads re-loads previously cached empty Antigravity imported threads on open and caches the recovered history
- src/agent-host/sessions.test.ts — empty-replay guard and recovery of cached empty imported threads does not re-load a rewound session whose entries were moved to set_aside
- src/agent-host/sessions.test.ts — preserving prepared session options when creating a worktree session carries prepared mode and non-remembered options into a new worktree while honoring explicit settings startModes
- src/agent-host/sessions.test.ts — preserving prepared session options when creating a worktree session gives explicit create options priority over prepared config and ignores mismatched agents
- src/agent-host/sessions.test.ts — agent-given session titles keeps an explicit start_session title against agent title updates and allows user rename
- src/agent-host/sessions.test.ts — agent-given session titles skips Kettu auto-titling and listed-title reads when start_session gives a title
- src/agent-host/sessions.test.ts — agent-given session titles still auto-titles start_session without a title, unless renamed by the agent first
- src/agent-host/sessions.test.ts — agent-given session titles writes session and task titles in the sending client UI language and falls back to host locale
- src/agent-host/sessions.test.ts — agent-given session titles keeps session titles on lightModel even when thinkingTranslationModel is pinned elsewhere (#3485)
- src/agent-host/sessions.test.ts — agent-given session titles keeps the first-line fallback title when lightweight title generation fails and preserves manual renames
- src/agent-host/sessions.test.ts — agent-given session titles preserves a given title across reload when replay emits a generated title
- src/agent-host/sessions.test.ts — agent-given session titles localizes Antigravity English upstream titles via pinned lightweight model and protects against late patches, replay, and user renames (#3630)
- src/agent-host/sessions.test.ts — agent-given session titles localizes OpenCode listed titles and respects skip boundaries, setting toggles, manual renames, and graceful fallback (#3630)
- src/agent-host/sessions.test.ts — agent-given session titles applies custom session title constraints to new-session naming, task naming, and upstream title localization (#3815)
- src/agent-host/sessions.test.ts — agent-given session titles manually regenerates session title from evolved multi-turn context, respects constraints & UI language, and protects against upstream overwrites (#3827)
- src/agent-host/sessions.test.ts — agent-given session titles enforces customTitle vs AI regeneration priority and guards concurrent manual renames (#3827)
- src/agent-host/sessions.test.ts — agent-given session titles preserves original title on lightweight model failures, missing models, and empty sessions, and falls back across hidden-capable agents (#3827)
- src/agent-host/sessions.test.ts — agent-given session titles auto-titles eligible bot_main personal chats after the first turn with constraints and syncs back (#4736)
- src/agent-host/sessions.test.ts — agent-given session titles blocks bot_main auto-titling for manual rename, disabled setting, external channel, archived, or cancelled turns (#4736)
- src/agent-host/sessions.test.ts — agent-given session titles keeps an explicit start_session title on a real Claude Code connection
- src/agent-host/sessions.test.ts — agent-given session titles auto-titles an eligible bot_main personal chat on a real Claude Code connection (#4736)
- src/agent-host/sessions.test.ts — agent-started turns and empty turn_end deduplication omits turn_end for empty background Claude Code agentTurns while settling state, draining queue, and reporting real turns
- src/agent-host/sessions.test.ts — agent-started turns and empty turn_end deduplication keeps bot_work workPending across Claude Code background shell and Monitor tasks until wakeup agentTurn completes
- src/agent-host/sessions.test.ts — agent-started turns and empty turn_end deduplication settles bot_work workPending to undefined after handoff timeout when upstream does not wake
- src/agent-host/sessions.test.ts — agent-started turns and empty turn_end deduplication writes turn_end for agentTurns with thought/tool output, non-end_turn stop reasons, and user-initiated empty turns
- src/agent-host/sessions.test.ts — session manager shutdown and flush cleanup cancels pending listed-title retries and prepared settings watchers on shutdown
- src/agent-host/sessions.test.ts — session manager shutdown and flush cleanup flushes session index, prepared records, and agent options together
- src/agent-host/sessions.test.ts — openNew start option guards holds the first prompt when a new session omits a cached model option, without blocking on dropped thought_level
- src/agent-host/sessions.test.ts — next-message suggestion clearing on send (#2903) emits suggestion: null on turn start even after revive and emits fresh suggestions on turn end
- src/agent-host/sessions.test.ts — next-message suggestion clearing on send (#2903) scopes lastReply to the latest turn across both live memory and SQLite thread storage
- src/agent-host/sessions.test.ts — SessionManager.setConfigOption serialization serializes concurrent setConfigOption calls per session so state and remembered options stay consistent
- src/agent-host/sessions.test.ts — SessionManager.setConfigOption serialization recovers cleanly when a queued setConfigOption fails so later mutations still run
- src/agent-host/sessions.test.ts — SessionManager.setConfigOption serialization recreates an unused prepared Antigravity session via session/new instead of session/resume when toggling full access (#3387)
- src/agent-host/sessions.test.ts — SessionManager.setConfigOption serialization keeps the original prepared Antigravity session intact when full-access session/new refuses the flag (#3387)
- src/agent-host/sessions.test.ts — SessionManager.setConfigOption serialization preserves and attempts to restore omitted config options when resuming a stored Antigravity session (#3387)
- src/agent-host/sessions.test.ts — started-session permission ceiling and applyStartedMode ordering refreshes config and startValues after applyStartedMode fallback so the first prompt is not falsely held
- src/agent-host/sessions.test.ts — started-session permission ceiling and applyStartedMode ordering falls back to a narrower allowed mode without holding when starting from default and requested auto is refused
- src/agent-host/sessions.test.ts — started-session permission ceiling and applyStartedMode ordering enforces the requested narrower mode limit in applyStartedMode instead of allowing the wider ceiling
- src/agent-host/sessions.test.ts — started-session permission ceiling and applyStartedMode ordering fails the start with restricted when the agent silently ignores mode narrowing
- src/agent-host/sessions.test.ts — started-session permission ceiling and applyStartedMode ordering inherits Full access in the same host and project across harnesses without prompting, honors narrower choices, and persists/broadcasts the effective mode
- src/agent-host/sessions.test.ts — started-session permission ceiling and applyStartedMode ordering keeps list_agents and start_session 100% consistent on a real Claude Code connection across same-scope and cross-scope
- src/agent-host/sessions.test.ts — SessionManager.usages returns live and stored usages in batch while omitting unknown sessions
- src/agent-host/sessions.test.ts — SessionManager.usages 在协议费用缺失时汇总 live 线程的 turn_end.usage.costUsd，并对历史存储会话回退查询 sessionTurnUsage
- src/agent-host/sessions.test.ts — SessionManager.usages passes enforcePermissions only for routine and workflow step sessions, never ordinary user sessions
- src/agent-host/sessions.test.ts — SessionManager mid-turn full-access upgrade (#3095) resolves pending tool approvals and stops prompting for a read-only sub-session upgraded to full access, without escalating sibling sub-sessions
- src/agent-host/sessions.test.ts — SessionManager mid-turn full-access upgrade (#3095) skips destructive pending approvals on root and native subagents when switching to Full access, while auto-allowing plain and non-destructive requests (#4277)
- src/agent-host/sessions.test.ts — SessionManager mid-turn full-access upgrade (#3095) skips queued destructive approvals when upgrading to Full access via session Always allow on another card (#4277)
- src/agent-host/sessions.test.ts — Bot main session history, scratch detach, delete, and safe unarchive (#3116) distinguishes empty vs non-empty bot_main, removes all main sessions on home move while keeping bot_work owned by the Bot
- src/agent-host/sessions.test.ts — Bot main session history, scratch detach, delete, and safe unarchive (#3116) syncBotIdentity updates and persists botName/botHandle across local Bot sessions without touching remote-home sessions
- src/agent-host/sessions.test.ts — Bot main session history, scratch detach, delete, and safe unarchive (#3116) never marks bot_work sessions as unread across reload or markUnread while keeping bot_main unread tracking
- src/agent-host/sessions.test.ts — Bot main session history, scratch detach, delete, and safe unarchive (#3116) unarchiving an archived bot_main detaches it to a scratch user session and never calls projects.add on Bot workspace
- src/agent-host/sessions.test.ts — Bot main session history, scratch detach, delete, and safe unarchive (#3116) deleteBotSessions permanently removes all local bot_work and bot_main sessions (active and archived)
- src/agent-host/sessions.test.ts — Bot main session history, scratch detach, delete, and safe unarchive (#3116) deleteBotWorkSession deletes a single bot_work session and rejects regular user sessions
- src/agent-host/sessions.test.ts — Bot main session history, scratch detach, delete, and safe unarchive (#3116) marks a live bot_main as non-empty once a message or dispatch arrives and removes it cleanly when Bot is deleted
- src/agent-host/sessions.test.ts — SessionManager remote Bot work scope and metadata (#3112) applies origin bot_work, bot metadata, title, and strict scope enforcement on sessions.create even when global startModes is Full access
- src/agent-host/sessions.test.ts — SessionManager remote Bot work scope and metadata (#3112) injects bot_main context via system options or wire-only prefix without polluting stored user messages
- src/agent-host/sessions.test.ts — SessionManager remote Bot work scope and metadata (#3112) strips legacy persisted <kettu-bot-context> across snapshot, page, entry, outline, open, and titles for mobile and remote clients
- src/agent-host/sessions.test.ts — Antigravity built-in plan and hidden-marker next-message route (#3185) hides set_plan for agy >= 1.5.18 while keeping fallback for agy < 1.5.18, unknown version, and other agents
- src/agent-host/sessions.test.ts — Antigravity built-in plan and hidden-marker next-message route (#3185) honors KETTU_AGY_SUGGEST=marker|tool|off and pins the chosen route on the session record across resumes
- src/agent-host/sessions.test.ts — Antigravity built-in plan and hidden-marker next-message route (#3185) delivers marker suggestions via the normal session pipeline and logs content-free hit/miss/malformed metrics
- src/agent-host/sessions.test.ts — Antigravity built-in plan and hidden-marker next-message route (#3185) suppresses marker suggestions in plan mode and sanitizes persisted agent entries with stray markers
- src/agent-host/sessions.test.ts — Antigravity built-in plan and hidden-marker next-message route (#3185) drops echoed side-chat instruction text from fork and native suggestion routes
- src/agent-host/sessions.test.ts — Antigravity built-in plan and hidden-marker next-message route (#3185) degrades silently and logs only when a suggestion fork fails or times out, while keeping real fork errors intact
- src/agent-host/sessions.test.ts — missing-session recovery boundaries still fails with otherConfigFolder instead of renewing when the agent moved to another config dir
- src/agent-host/sessions.test.ts — missing-session recovery boundaries renews an empty Kettu session on reconnect RESOURCE_NOT_FOUND while keeping imported sessions failed
- src/agent-host/sessions.test.ts — in-place failure notice upgrade upgrades a live inline error notice in place to turn_failed or out_of_credit without duplicating cards
- src/agent-host/sessions.test.ts — sessions.retry error recovery and subagent guard rejects direct retry on a failed subagent instead of silently no-oping
- src/agent-host/sessions.test.ts — sessions.retry error recovery and subagent guard retries a failed turn after release even when the latest stored page cuts off the user prompt
- src/agent-host/sessions.test.ts — sessions.retry error recovery and subagent guard continues in place instead of resending a stale user prompt when retrying a failure after an earlier turn_end
- src/agent-host/sessions.test.ts — sessions.retry error recovery and subagent guard records a Kettu retried divider on trailingRetryableNotice and reuses it without interSession on a second retry
- src/agent-host/sessions.test.ts — sessions.retry error recovery and subagent guard records Kettu resumed divider metadata and version on resumeInterrupted while keeping the prompt unchanged
- src/agent-host/sessions.test.ts — sessions.retry error recovery and subagent guard 断网/缺模型非限额报错绝不跨模型池或全局误判为用量限额，且拒绝调度自动继续 (#4556)
- src/agent-host/sessions.test.ts — sessions.retry error recovery and subagent guard sessions.retry 遇到断网启动导致的空模型会话时，重刷启动选项并补齐模型后再重试 (#4556)
- src/agent-host/sessions.test.ts — sessions.retry error recovery and subagent guard sessions.retry 对已有历史回复但缺失模型的会话保留上下文，通过重刷配置与 setConfigOption 补齐模型 (#4556)
- src/agent-host/sessions.test.ts — compaction and context synchronization ignores unchanged mid-turn breakdowns after newer usage_update and enters pending state on compaction
- src/agent-host/sessions.test.ts — compaction and context synchronization rejects stale revision breakdowns without advancing contextUsageVersion, clears breakdown on setConfigOption model switch, and drops pending across seedCache/switchAgent
- src/agent-host/sessions.test.ts — SessionManager workflow model inheritance resolves inherited model and effort for live and closed source sessions, falls back cross-agent, and keeps step picks out of remembered options
- src/agent-host/sessions.test.ts — Codex missing speed option and child sub-session auto-start (#3399) auto-starts a Codex child sub-session without holding when remembered service-tier is unavailable
- src/agent-host/sessions.test.ts — Codex missing speed option and child sub-session auto-start (#3399) auto-starts cross-agent child sub-sessions without carrying stale remembered service-tier
- src/agent-host/sessions.test.ts — Codex missing speed option and child sub-session auto-start (#3399) maps remembered service-tier <-> fast-mode across single-tier and multi-tier Codex models without false notices
- src/agent-host/sessions.test.ts — Codex missing speed option and child sub-session auto-start (#3399) does not warn or hold when remembered standard speed or off fast-mode is absent on a model without speed options
- src/agent-host/sessions.test.ts — Codex missing speed option and child sub-session auto-start (#3399) does not emit a start notice when remembered thought_level is omitted by the selected model
- src/agent-host/sessions.test.ts — Antigravity full-access switching under prompts, background work, and cancel/detach (#3463) auto-approves plain tool permissions when entering Full access during a turn, and rejects leaving Full access while awaiting permission
- src/agent-host/sessions.test.ts — Antigravity full-access switching under prompts, background work, and cancel/detach (#3463) rejects entering or leaving Full access while waiting on ask_question or a non-tool approval card, and succeeds once answered
- src/agent-host/sessions.test.ts — Antigravity full-access switching under prompts, background work, and cancel/detach (#3463) rejects entering or leaving Full access while background commands, schedules, or subagents are still running, and succeeds once they stop
- src/agent-host/sessions.test.ts — Antigravity full-access switching under prompts, background work, and cancel/detach (#3463) clears stale pending access switch on cancel fallback detach and allows switching Full access during and after detach without busy errors
- src/agent-host/sessions.test.ts — Antigravity full-access switching under prompts, background work, and cancel/detach (#3463) rejects new cross-boundary Full access switches while cancel is in flight, but still allows cancelling a pending switch
- src/agent-host/sessions.test.ts — Antigravity full-access switching under prompts, background work, and cancel/detach (#3463) ends turn immediately on cancel with pending Full access switch without cancelFallbackMs detach, and logs cancel timings (#4722)
- src/agent-host/sessions.test.ts — Antigravity full-access switching under prompts, background work, and cancel/detach (#3463) serializes next prompt and setConfigOption after fast cancel while background Full access restart is in flight (#4722)
- src/agent-host/sessions.test.ts — Antigravity full-access switching under prompts, background work, and cancel/detach (#3463) rejects entering Full access while waiting on a destructive command approval card, leaving it for manual confirmation (#4277)
- src/agent-host/sessions.test.ts — sub-session permission inheritance and per-agent mode memory (#3400) inherits parent permission mode for UI sub-sessions across prepare/create, same and cross harness, closed parents, and explicit overrides without polluting global memory
- src/agent-host/sessions.test.ts — sub-session permission inheritance and per-agent mode memory (#3400) remembers last-used permission mode per agent across new sessions, updates on reset to default, and falls back cleanly when stale
- src/agent-host/sessions.test.ts — sub-session permission inheritance and per-agent mode memory (#3400) remembers synthetic legacy mode selections (SYNTHETIC_MODE_ID) across sessions
- src/agent-host/sessions.test.ts — sub-session permission inheritance and per-agent mode memory (#3400) switches workflow step prompt to structured-report fallback and passes turn output when mcpHttp is false
- src/agent-host/sessions.test.ts — sub-session permission inheritance and per-agent mode memory (#3400) lets unranked top-level owners start ranked targets in Full access unless in plan mode
- src/agent-host/sessions.test.ts — sub-session permission inheritance and per-agent mode memory (#3400) inherits workflow step permissionPolicy ceiling (including Full access) for startFromTool without widening
- src/agent-host/sessions.test.ts — sub-session permission inheritance and per-agent mode memory (#3400) applies Routine permissionMode and allowSubsessions while keeping scope-gated routines sandboxed (#2885)
- src/agent-host/sessions.test.ts — sub-session permission inheritance and per-agent mode memory (#3400) runs main-origin bot_work at a full grant (and its local child) while capping external channel bot_work below full
- src/agent-host/sessions.test.ts — stop_session cascade teardown (#3505) cascades into nested subagents, background tasks, and queued turns so archive_session succeeds immediately
- src/agent-host/sessions.test.ts — stop_session cascade teardown (#3505) cascade: false stops only the target turn without stopping nested subagents or descendant sessions
- src/agent-host/sessions.test.ts — stop_session cascade teardown (#3505) tears down backing connection for uncancellable subagents during cascade stop so archive_session succeeds
- src/agent-host/sessions.test.ts — stop_session cascade teardown (#3505) enforces ownership boundaries and handles idempotent stop on already-idle child sessions
- src/agent-host/sessions.test.ts — stop_session cascade teardown (#3505) a Bot work session's work is done only once what it started stopped (#3692) stays pending while its started session runs, until that session reported back
- src/agent-host/sessions.test.ts — stop_session cascade teardown (#3505) a Bot work session's work is done only once what it started stopped (#3692) stays pending while its subagents run
- src/agent-host/sessions.test.ts — stop_session cascade teardown (#3505) a Bot work session's work is done only once what it started stopped (#3692) never marks a session outside a Bot
- src/agent-host/sessions.test.ts — workflow step permissions and session-scoped always-allow (#3312) captures workflowPermission from live and stored sessions and applies task policies across steps without polluting remembered modes
- src/agent-host/sessions.test.ts — workflow step permissions and session-scoped always-allow (#3312) persists session-scoped Always allow on Kettu-gated Pi workflow steps across pending requests and revivals, while still guarding destructive calls
- src/agent-host/sessions.test.ts — workflow step permissions and session-scoped always-allow (#3312) upgrades ranked-harness session mode on Always allow without remembering globally, and falls back truthfully when mode switch fails
- src/agent-host/sessions.test.ts — computerRefusal remote & external bot policy allows paired device turns and senderless cross-session turns while blocking idle turns and external bot sessions
- src/agent-host/sessions.test.ts — registerProject: false for Bot extra folders (#3472) skips projects.add in both sessions.create and createBotWorkSession when registerProject is false
- src/agent-host/sessions.test.ts — implicit adoption of in-flight prepared sessions (#3736) adopts a matching in-flight sessions.prepare on the same port instead of spawning a second session
- src/agent-host/sessions.test.ts — implicit adoption of in-flight prepared sessions (#3736) starts a fresh session when implicit adoption has incompatible fullAccess mode
- src/agent-host/sessions.test.ts — persisted output speed and lastRequest (#3850) persists output speed and completed lastRequest in SQLite across restart, preserves prior lastRequest mid-stream, and clears them on compaction and takeover
- src/agent-host/sessions.test.ts — sessions.stopTask capability routing routes process_tree, ask_agent, and none without requiring taskOutput
- src/agent-host/sessions.test.ts — subagent unread attention never marks finished or updated subagents unread, while keeping error attention
- src/agent-host/sessions.test.ts — sendNow fallback on promptRequired and released cache TTL persistence 支持 steering 的 Agent 返回 promptRequired 且回合仍在运行时，sendNow 回退到 cancel 并立即续发 (#4158)
- src/agent-host/sessions.test.ts — sendNow fallback on promptRequired and released cache TTL persistence 轮次结束立即被空闲释放后，延迟读出的 1h prompt cache TTL 仍能持久化并广播给观察者 (#4099)
- src/agent-host/sessions.test.ts — listImportable cwd filtering (#4047) and Pi outside JSONL replay (#4097) 当前项目范围导入列表严格过滤跨目录会话，且整页全被过滤时自动翻页 (#4047)
- src/agent-host/sessions.test.ts — listImportable cwd filtering (#4047) and Pi outside JSONL replay (#4097) 导入的 Pi 会话归档释放后若外部 CLI 追加了新条目，恢复再打开时自动重放最新 JSONL (#4097)
- src/agent-host/sessions.test.ts — worktree teardown releases closed shared-process sessions and supports EBUSY retry (#4066) 会话关闭后再移除工作树时定向补发 closeSession 释放共享后台句柄，EBUSY 失败后保持可重试并最终清理完成
- src/agent-host/sessions.test.ts — OpenCode 项目级 skill 授权与实例切换 仅有 .agents/skills 时触发授权卡片，允许后清理同目录预热草稿并切换至未禁用项目配置的实例
- src/agent-host/sessions.test.ts — bot_target_access 卡片在关闭、超时与重启加载后的终态收敛 (#4275) 回合结束后卡片仍可点击批准（不回归 #3825），且多会话相同 entryId 的 waiter 互不冲突
- src/agent-host/sessions.test.ts — bot_target_access 卡片在关闭、超时与重启加载后的终态收敛 (#4275) 超时过期（含定时器到期与休眠唤醒墙钟超时）自动结算为 expired、落盘并清零 needsYou
- src/agent-host/sessions.test.ts — bot_target_access 卡片在关闭、超时与重启加载后的终态收敛 (#4275) 会话关闭、异步关闭竞态与 shutdown() 均会结算未决卡片并持久化终态
- src/agent-host/sessions.test.ts — bot_target_access 卡片在关闭、超时与重启加载后的终态收敛 (#4275) 模拟进程崩溃重启后从 SQLite 加载无活跃 waiter 的未决卡片：自动结算并写回磁盘，且 needsYou 归 0
- src/agent-host/sessions.test.ts — bot_target_access 卡片在关闭、超时与重启加载后的终态收敛 (#4275) 活会话中存在无活跃 waiter 的孤儿卡片时，点击操作按钮会自动收敛终态并发出更新补丁
- src/agent-host/sessions.test.ts — Antigravity duplicated/forked session approval & config mutations (#4288) duplicates an active Antigravity session in normal and Full Access modes and updates approval/model/thinking without Unknown session
- src/agent-host/sessions.test.ts — Antigravity duplicated/forked session approval & config mutations (#4288) duplicates an unprompted empty Antigravity session and switches approval modes (including Full Access) via session/new instead of Unknown session
- src/agent-host/sessions.test.ts — Antigravity duplicated/forked session approval & config mutations (#4288) detaches to closed when both Full Access restart and rollback fail so the next approval change reattaches instead of failing with Unknown session
- src/agent-host/sessions.test.ts — Antigravity duplicated/forked session approval & config mutations (#4288) 支持 Antigravity 末尾原生分叉与较早历史消息点降级分叉，保留配置、注入截断上下文且拒绝虚假 Rewind (#4296)
- src/agent-host/sessions.test.ts — Antigravity duplicated/forked session approval & config mutations (#4288) 当上游 Antigravity 声明原生 forkAtMessage 时直接走原生带 ForkPoint 的 session/fork (#4296)
- src/agent-host/sessions.test.ts — Antigravity duplicated/forked session approval & config mutations (#4288) 旧版 Antigravity CLI (< 1.5.23) 未声明 fork 能力时给出明确升级版本提示 (#4296)
- src/agent-host/sessions.test.ts — startFromTool existing linked worktree resolution on win32 (#4259) maps case/separator-variant Windows worktree path back to logical project A and launches agent in W without calling projects.add(W)
- src/agent-host/sessions.test.ts — SessionManager.markReadFromTool (#4309) 安全清除持久化与内存未读态、保持已读幂等、绝不误清待审批或报错态，并支持本轮结束后保持已读
- src/agent-host/sessions.test.ts — mid-message Bot @handle mention guidance (#4433) injects wire-only <kettu-bot-mention> guidance for mid-message real Bot mentions without polluting visible user entries
- src/agent-host/sessions.test.ts — worktree first prompt protection under memory limit: 0 (#4599) 内存 critical (limit: 0) 下新建 worktree 会话在 setup 期间不被 over limit 驱逐，就绪后发送首条消息并在轮次结束后正常释放
- src/agent-host/sessions.test.ts — worktree first prompt protection under memory limit: 0 (#4599) 内存 critical (limit: 0) 下 worktree setup 失败后清理 heldFirst 并正常回收进程
- src/agent-host/sessions.test.ts — sendFromTool and sessionInfo failure diagnostics (#4623) 工作树已删除时 sendFromTool 同步拒绝并带 worktreeGone，sessionInfo 透传具体失败原因
- src/agent-host/sessions.test.ts — frozen system prompt prefix snapshot & non-claude cache TTL release (#4502) 按 acpSessionId 冻结 systemPromptAppend / memory / botContext，空闲释放重连与跨实例恢复字节级一致，compaction 与 renew 后刷新
- src/agent-host/sessions.test.ts — frozen system prompt prefix snapshot & non-claude cache TTL release (#4502) releaseAt 对携带有效 usage.cache 的非 claude-code 会话延迟至缓存过期，同时保留内存 critical 与子代理回收兜底
- src/agent-host/sessions.test.ts — workflowToolCalled backfill and reportDrafted replay anchor (#4614) 按 FIFO 回填 ACP 省略输出的工作流卡片工具结果，并确保 reportDrafted 在隐藏工具行与回放后仍保留卡片
- src/agent-host/sessions.test.ts — Swarm 摘要聚合与 Worker 直连私信安全放行 基于 thread.session.swarm 填充 SessionSummary.swarm 并聚合子会话待审批数，仅放行未移除 Swarm Worker 私信
- src/agent-host/sessions.test.ts — Routine readRoots and full-access outside reads (#3821) allows reads and searches under readRoots and blocks writes or paths outside readRoots
- src/agent-host/sessions.test.ts — Routine readRoots and full-access outside reads (#3821) covers outside reads and searches under permissionMode full-access while still asking questions
- src/agent-host/sessions.test.ts — Routine readRoots and full-access outside reads (#3821) auto-allows Pi full-access routine tool calls via sessionAlwaysAllow
- src/agent-host/sessions.test.ts — Routine readRoots and full-access outside reads (#3821) honors readRoots alongside explicit permissionMode auto without allowing writes
- src/agent-host/sessions.test.ts — report_problem 草稿卡保活与释放落盘保护 (#4621) 未发送的 problem_report 草稿卡阻止空闲释放，且在强制释放时等待 checkpoint 写盘完成后再清理内存态
- src/agent-host/sessions.test.ts — recreate gone worktree on user send (#4503) 仅查看历史或修改配置不提前建树；用户发消息时基于最新默认分支自动新建单仓工作树并携带历史上下文继续
- src/agent-host/sessions.test.ts — recreate gone worktree on user send (#4503) 多仓任务目录工作树和分支删除后，用户发消息按原仓库集合基于各自最新默认分支重建并沿用 cwd
- src/agent-host/sessions.test.ts — recreate gone worktree on user send (#4503) 外部删目录与分支触发 recreate not_found 时，发送会话自动重建且不污染共享旧工作树的其他会话
- src/agent-host/sessions.test.ts — recreate gone worktree on user send (#4503) 严格保留安全护栏：resumeInterrupted、系统/工具发送与损坏记录一律拒绝，新建失败不破坏原状态且可重试
- src/agent-host/sessions.test.ts — recreate gone worktree on user send (#4503) 无本地缓存的已删分支空会话打开不报 failed，且仅支持 loadSession 的 Agent 也能安全新建工作树续聊
- src/agent-host/sessions.test.ts — recreate gone worktree on user send (#4503) 已删工作树会话通过 switchAgent 切换智能体发消息时，新建工作树并保留交接上下文
- src/agent-host/sessions.test.ts — custom scratch session root (#4565) routes only new no-project sessions to custom root, drops stale prepared scratch drafts, and keeps legacy sessions compatible across restarts
- src/agent-host/sessions.test.ts — limit cancelContinue and byAgent wakeup (#4766) 点过「不自动继续」后，byAgent 后台唤醒再次撞上同一限额窗口不会重排期也不会叠出重复失败卡
- src/agent-host/sessions.test.ts — limit cancelContinue and byAgent wakeup (#4766) 用户主动点击重试或发送新消息会清除已取消的限额窗口标记
- src/agent-host/sessions.test.ts — limit cancelContinue and byAgent wakeup (#4766) 进入新限额窗口或切换不同限额窗口后清除旧取消态，恢复正常自动继续排期
- src/agent-host/sessions.test.ts — limit cancelContinue and byAgent wakeup (#4766) 用户未点击「不自动继续」时，byAgent 撞上同一限额窗口仍保持正常自动继续排期且不叠卡
- src/agent-host/sessions.test.ts — limit cancelContinue and byAgent wakeup (#4766) byAgent 产生可见输出后失败不误复用旧卡，且延迟到达的 turnLimited 同样尊重已取消窗口
- src/agent-host/sessions.test.ts — limit cancelContinue and byAgent wakeup (#4766) 持久化重启后保留已取消窗口签名，且兼容旧版仅保存 continuesAt: null 的持久化记录
- src/agent-host/sessions.test.ts — ACP v1 跨目录导入列表与缺少 cwd 时的优雅降级 (#4778) 支持跨目录的 ACP v1 Agent 在 allFolders=true 时请求无 cwd 并支持分页透传
- src/agent-host/sessions.test.ts — ACP v1 跨目录导入列表与缺少 cwd 时的优雅降级 (#4778) 上游拒绝无 cwd 的 session/list 时优雅降级回当前项目目录并关闭 listAllSessions
- src/agent-host/sessions.test.ts — ACP v1 跨目录导入列表与缺少 cwd 时的优雅降级 (#4778) 无 cwd 与带 cwd 双双失败，或遇到 auth_required / closed 时不误关 listAllSessions 并透传原错
- src/agent-host/sessions.test.ts — ACP v1 跨目录导入列表与缺少 cwd 时的优雅降级 (#4778) assertListed 在未知会话遇到上游拒绝无 cwd 时优雅降级为 not_found，且原目录报错时可回退全量检索导入
- src/agent-host/sessions.test.ts — entryHolds matches exact tool locations and diff paths while keeping deletions, carried images and text out
- src/agent-host/acp/antigravity.test.ts — agy's /compact adds the divider every agent gets when the turn that sent it ends
- src/agent-host/acp/antigravity.test.ts — agy's /compact does so with summarization instructions, which agy takes after the command
- src/agent-host/acp/antigravity.test.ts — agy's /compact adds none for another message, a command that only starts like it, or a turn that did not end
- src/agent-host/acp/antigravity.test.ts — agy's /compact adds none on a version it was not checked on
- src/agent-host/acp/antigravity.test.ts — agy's tool calls show commands, their output, files and diffs, and hide what Kettu shows itself
- src/agent-host/acp/antigravity.test.ts — agy's tool calls keep the row of a Kettu call that asked for permission
- src/agent-host/acp/antigravity.test.ts — agy's Plan mode shows no row for the files agy keeps in its own folder, such as its plan
- src/agent-host/acp/antigravity.test.ts — agy's plans in Plan mode end a Plan mode turn in a plan card with the plan file agy wrote
- src/agent-host/acp/antigravity.test.ts — agy's plans in Plan mode gives no card outside Plan mode, for a file not marked for review or before 1.5.9
- src/agent-host/acp/antigravity.test.ts — agy's plans in Plan mode builds in the chosen mode, then sends what agy's own terminal sends
- src/agent-host/acp/antigravity.test.ts — agy's plans in Plan mode keeps planning in Plan mode with the note, and numbers the plan agy rewrites
- src/agent-host/acp/antigravity.test.ts — agy's permission requests allow Kettu's pre-approved tools once without a card, and ask for any other
- src/agent-host/acp/antigravity.test.ts — agy's permission requests auto-allows reversible Kettu MCP tools and safe terminal_run in Auto mode while asking for irreversible ones
- src/agent-host/acp/antigravity.test.ts — agy's calls through Kettu's gateway ask, show and hide as the tool they run, and a lookup runs without a card
- src/agent-host/acp/antigravity.test.ts — agy's calls through Kettu's gateway ask for a lookup when Kettu's own server is not the session's
- src/agent-host/acp/antigravity.test.ts — agy 1.5.26's call_mcp_tool lazy wrapper 解包单层 call_mcp_tool（含 PascalCase/camelCase、rawOutput 提升与省略 rawInput 续帧）并还原 suggest_workflow 卡片标题与结构化数据
- src/agent-host/acp/antigravity.test.ts — agy 1.5.26's call_mcp_tool lazy wrapper 续帧省略 name 字段时仍恢复已解包与直调 MCP 身份并从 rawOutput 提取工作流卡片载荷
- src/agent-host/acp/antigravity.test.ts — agy 1.5.26's call_mcp_tool lazy wrapper 级联解包双层 call_mcp_tool -> call_kettu_tool：自动放行并隐藏 report_problem 行，同时支持网关查 schema 与非隐藏工具
- src/agent-host/acp/antigravity.test.ts — agy 1.5.26's call_mcp_tool lazy wrapper 严格按 server 隔离权限与标题：第三方 MCP 绝不误入 kettu 自动放行白名单或伪造 kettu 工具
- src/agent-host/acp/antigravity.test.ts — agy's edit requests draw the whole file, as the finished call does, not the snippet it replaces
- src/agent-host/acp/antigravity.test.ts — agy's edit requests draw the snippet when the file cannot be read, or lacks the target or has it twice
- src/agent-host/acp/antigravity.test.ts — agy's edit requests put the replacement in as written, whatever characters it holds
- src/agent-host/acp/antigravity.test.ts — agy's ACP mode takes HTTP MCP servers, titles its sessions and names its plan from 1.5.9
- src/agent-host/acp/antigravity.test.ts — agy's ACP mode shows the sign-in by the plan its answers name, whatever its auth state file says
- src/agent-host/acp/antigravity.test.ts — agy's ACP mode reads none of it on an earlier version
- src/agent-host/acp/antigravity.test.ts — agy's ACP mode opens and closes hidden sessions to read, and refuses to prompt one
- src/agent-host/acp/antigravity.test.ts — agy's ACP mode 1.5.19+ 对未提问隐藏会话仅 close，对已提问隐藏会话与隐藏 fork 等待退出后静默清理
- src/agent-host/acp/antigravity.test.ts — agy's ACP mode 隐藏侧聊（collectors）放行安全只读工具、对写/执行/敏感工具返回 reject_once，真正未知会话仍返回 cancelled (#4725)
- src/agent-host/acp/antigravity.test.ts — agy's full access lists Full access after agy's modes only from 1.5.9 with the flag the router found
- src/agent-host/acp/antigravity.test.ts — agy's full access localizes all 5 Antigravity mode names and descriptions when host locale is zh-CN
- src/agent-host/acp/antigravity.test.ts — agy's full access restarts the session's agy with the flag and back, keeping its values, in Default
- src/agent-host/acp/antigravity.test.ts — agy's full access opens a session asked for in full access with the flag, without a restart
- src/agent-host/acp/antigravity.test.ts — agy's full access opens without the flag when agy will not start with it, or the router found none
- src/agent-host/acp/antigravity.test.ts — agy's full access switches only once the running turn ends, and a later choice replaces it
- src/agent-host/acp/antigravity.test.ts — agy's full access cancels a pending full access switch without resending the current mode
- src/agent-host/acp/antigravity.test.ts — agy's full access resumes a session directly with full access when requested
- src/agent-host/acp/antigravity.test.ts — agy's full access forks directly with full access when requested, falls back if refused, and preserves omitted mode (#4288)
- src/agent-host/acp/antigravity.test.ts — agy's full access marks agyProcessLost when both full-access restart and rollback resume fail (#4288)
- src/agent-host/acp/antigravity.test.ts — agy's full access keeps the previous mode with restarting state while agy pushes default during resume
- src/agent-host/acp/antigravity.test.ts — agy's full access clears pending state and rolls back cleanly when restarting for full access fails
- src/agent-host/acp/antigravity.test.ts — agy's full access does not block full access switch on a non-daemon command left open by a cancelled turn
- src/agent-host/acp/antigravity.test.ts — agy's full access keeps showing full access when agy reports its own mode
- src/agent-host/acp/antigravity.test.ts — agy's full access serializes thought_level and full access switch so restart restores the new thought_level instead of stale medium
- src/agent-host/acp/antigravity.test.ts — agy's full access does not block queued full access switch when a prior setConfigOption fails
- src/agent-host/acp/antigravity.test.ts — agy's full access waits for an in-flight setConfigOption before running a pending full access switch at turn end
- src/agent-host/acp/antigravity.test.ts — agy's full access resolves cancelled prompt immediately while pending full access switch restarts asynchronously and logs cancel timing (#4722)
- src/agent-host/acp/antigravity.test.ts — agy's full access serializes subsequent prompt and setConfigOption behind background switchPending restart (#4722)
- src/agent-host/acp/antigravity.test.ts — agy's full access serializes next prompt behind both in-flight setConfigOption and queued background switchPending (#4722)
- src/agent-host/acp/antigravity.test.ts — agy's full access cancels a waiting prompt immediately when stopped during background switchPending restart (#4722)
- src/agent-host/acp/antigravity.test.ts — agy's full access catches unexpected errors in background switchPending without unhandledRejection (#4722)
- src/agent-host/acp/antigravity.test.ts — agy's full access re-applies and restores model and thought_level when session/resume omits them (#3387)
- src/agent-host/acp/antigravity.test.ts — agy's full access preserves previously known config options when session/resume omits them and setConfigOption refuses (#3387)
- src/agent-host/acp/antigravity.test.ts — agy's full access preserves previously known config options when session/resume returns empty configOptions (#3387)
- src/agent-host/acp/antigravity.test.ts — agy's full access preserves previously known config options on direct resumeSession when upstream omits them (#3387)
- src/agent-host/acp/antigravity.test.ts — agy's system prompt takes the guide and memory in its new session, not ahead of a prompt
- src/agent-host/acp/antigravity.test.ts — agy's system prompt sends nothing when the host has no text, and keeps the session as it is on load and resume
- src/agent-host/acp/antigravity.test.ts — agy's system prompt stays unused before 1.5.9 and where agy does not declare it
- src/agent-host/acp/antigravity.test.ts — agy's steering takes a message into the running turn, which ends with the last prompt and both their tokens
- src/agent-host/acp/antigravity.test.ts — agy's steering leaves the message out with no turn running, or while a card waits for the user
- src/agent-host/acp/antigravity.test.ts — agy's steering cancels the turn in the prompt steered into it
- src/agent-host/acp/antigravity.test.ts — agy's steering is not offered before 1.5.15
- src/agent-host/acp/antigravity.test.ts — agy's commands that outlive their turn keep a server's call running past its turn on the board, until agy reports its end
- src/agent-host/acp/antigravity.test.ts — agy's commands that outlive their turn end in a later turn, on the call that started them
- src/agent-host/acp/antigravity.test.ts — agy's commands that outlive their turn hold a switch of full access until they end, since the restart would stop them
- src/agent-host/acp/antigravity.test.ts — agy's commands that outlive their turn updates pending reason from turn to background when a daemon outlives the turn
- src/agent-host/acp/antigravity.test.ts — agy's commands that outlive their turn clears a pending full-access switch when a cancelled turn still leaves a daemon running
- src/agent-host/acp/antigravity.test.ts — agy's commands that outlive their turn clears prompting and pending switch on unregister so a reopened session is unaffected by a late old prompt exit
- src/agent-host/acp/antigravity.test.ts — agy's commands that outlive their turn does not restart an unregistered session when its in-flight prompt finishes later
- src/agent-host/acp/antigravity.test.ts — agy's metrics and context estimates 在每次模型调用后写入 lastRequest，并为 Antigravity 暴露 readContextEstimates
- src/agent-host/acp/antigravity.test.ts — agy 托管 Auto 模式、本会话总是允许与插件预检 切入托管 Auto 保持底层 default，切换模型或收到配置更新时保留 Auto，切回 default 不发多余 RPC
- src/agent-host/acp/antigravity.test.ts — agy 托管 Auto 模式、本会话总是允许与插件预检 当 agy 自身未返回 auto 选项（如企业账号/无沙箱环境）时，由 Kettu 补齐 auto 模式
- src/agent-host/acp/antigravity.test.ts — agy 托管 Auto 模式、本会话总是允许与插件预检 托管 Auto 放行日常操作、拦截删核心文件与改 .env 并透传 destructive 风险与原因，支持本会话总是允许
- src/agent-host/acp/antigravity.test.ts — agy 托管 Auto 模式、本会话总是允许与插件预检 遵循 PLUG-7：即便在 Auto 模式下命中自动放行，插件预检钩子仍可拒绝工具调用
- src/agent-host/acp/antigravity.test.ts — agy 托管 Auto 模式、本会话总是允许与插件预检 在回合运行期间挂起切换完全访问时立即自动放行工具权限（遵守 PLUG-7），取消挂起后恢复弹窗
- src/agent-host/acp/antigravity.test.ts — agy's waiting-on-background detection signals waitingBackground once a reply settles while background work holds session/prompt open, and starts a fresh entry on wakeup
- src/agent-host/acp/antigravity.test.ts — agy's waiting-on-background detection does not trigger waitingBackground during hidden tool steps or open permission cards, and clears immediately on steer
- src/agent-host/acp/antigravity.test.ts — agy's waiting-on-background detection does not enable background-wait detection before agy 1.5.15
- src/agent-host/acp/antigravity.test.ts — agy's waiting-on-background detection handles real agy 1.5.18 usage_update-before-tool_call order and delayed transcript flush
- src/agent-host/acp/antigravity.test.ts — agy's waiting-on-background detection handles hidden suggest_next_message after usage_update followed by the final reply
- src/agent-host/acp/antigravity.test.ts — agy's waiting-on-background detection maps agy update_steps tool calls into session plan updates without stacking tool rows
- src/agent-host/acp/antigravity.test.ts — agy's waiting-on-background detection surfaces agy schedule and NotificationTimeoutSeconds monitors via tasks and scheduled effects, and clears on manage_task kill
- src/agent-host/acp/antigravity.test.ts — agy per-session app_data_dir routing passes --app-data-dir antigravity on load, resume, and full-access restart for IDE sessions, never for CLI or new sessions
- src/agent-host/acp/antigravity.test.ts — agy per-session app_data_dir routing omits router session-args metadata when the router does not advertise --app-data-dir
- src/agent-host/acp/antigravity.test.ts — hidden reply-tail next-message marker stripping (#3185) strips markers split across chunks without leaking to thread entries and returns hit
- src/agent-host/acp/antigravity.test.ts — hidden reply-tail next-message marker stripping (#3185) keeps comments inside fenced code blocks while stripping trailing outside markers
- src/agent-host/acp/antigravity.test.ts — hidden reply-tail next-message marker stripping (#3185) flushes held prose before mid-turn tool calls and preserves markers followed by update_steps
- src/agent-host/acp/antigravity.test.ts — hidden reply-tail next-message marker stripping (#3185) keeps interleaved thought chunks from splitting the reply or flushing the trailing suggestion marker
- src/agent-host/acp/antigravity.test.ts — hidden reply-tail next-message marker stripping (#3185) flushes non-marker held text and discards partial markers without suggestions on cancel or error
- src/agent-host/acp/antigravity.test.ts — hidden reply-tail next-message marker stripping (#3185) excludes empty /compact turns from marker suggestion diagnostics
- src/agent-host/acp/antigravity.test.ts — hidden reply-tail next-message marker stripping (#3185) strips markers during session/load history replay and subagent streams without suggesting
- src/agent-host/acp/antigravity.test.ts — agy inline runtime warning interception converts trailing inline network warning into an error notice immediately and rejects the turn for failTurn upgrade
- src/agent-host/acp/antigravity.test.ts — agy inline runtime warning interception keeps an inline error notice in place without failing the turn when agy resumes work afterward
- src/agent-host/acp/antigravity.test.ts — agy inline runtime warning interception converts replayed inline warnings to error notices and recognizes low AI credits as out-of-credit
- src/agent-host/acp/antigravity.test.ts — agy inline runtime warning interception suppresses spurious server restart notice only after a clean idle release resume, not on unexpected restarts
- src/agent-host/acp/antigravity.test.ts — agy inline runtime warning interception keeps real 512K window size across ACP 1M usage_updates and resets on model switch (#3310)
- src/agent-host/acp/antigravity.test.ts — agy transient 404 auto-retry silently retries a transient inline 404 warning with a continuation prompt and accumulates usage
- src/agent-host/acp/antigravity.test.ts — agy transient 404 auto-retry surfaces the error notice once consecutive transient 404 retries are exhausted
- src/agent-host/acp/antigravity.test.ts — agy transient 404 auto-retry resets the consecutive retry streak after real progress while enforcing the per-turn cap
- src/agent-host/acp/antigravity.test.ts — agy transient 404 auto-retry aborts retry backoff cleanly as cancelled when the user cancels during backoff
- src/agent-host/acp/antigravity.test.ts — agy transient 404 auto-retry retries direct RPC transient 404 rejections but never retries non-404 errors
- src/agent-host/acp/antigravity.test.ts — agy's steered /compact and error notices emits a compaction divider and sets pending usage when /compact is steered into an open prompt
- src/agent-host/acp/antigravity.test.ts — agy's steered /compact and error notices rejects an agy prompt ending on an error notice and clears it if real progress follows
- src/agent-host/acp/antigravity.test.ts — agy's steered /compact and error notices stops a carried agy background command via host process tree and refreshes board tasks
- src/agent-host/acp/antigravity.test.ts — agy's steered /compact and error notices reads live and paginated agy background command logs from .system_generated/tasks via taskOutput and taskLog
- src/agent-host/acp/antigravity.test.ts — agy's steered /compact and error notices stops a macOS Framework Python background command and isolates sibling sessions via session-router process metadata
- src/agent-host/acp/antigravity.test.ts — agy's steered /compact and error notices reconciles board state when a previously bound background command has already exited before Stop is clicked
- src/agent-host/acp/antigravity.test.ts — agy's steered /compact and error notices reconciles board state via transcript completion record when an unbound background command exited earlier
- src/agent-host/acp/antigravity.test.ts — Antigravity /swarm 集成（状态同步、死文案剥离与 Worker 按需加载） 同步磁盘 Swarm 快照到根会话 SessionView.swarm，并在流式与收尾阶段剥离 CLI 死文案
- src/agent-host/acp/antigravity.test.ts — Antigravity /swarm 集成（状态同步、死文案剥离与 Worker 按需加载） 探测 ACP v1 fork 能力、兼容多账号实例，并对旧版与 -32601 提供优雅降级提示 (#4296)
- src/agent-host/acp/antigravity.test.ts — agy's binary media reads strips agy binary media placeholders for readable media files while keeping non-media and failed reads

</details>
