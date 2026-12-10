# v0.1.61 阶段 1 · 冲突预演与弃用判定

**整提交可弃 0 个。** 六次独立试拣依次产生 **0、4、2、0、2、15** 个未合并文件，共 **23 文件次，22 个不同路径**。唯一跨提交重复的冲突路径是 `src/agent-host/sessions.ts`。其中 37 个文本冲突段，另有 6 个修改/删除冲突文件次。原盘点的 154 个 diy 改动文件与 73 个双侧触及文件均已复核，二者衡量的是涉及范围。

## 提交裁决

下表路径与行号均指上游 tag `v0.1.61`（46b2dd2df），diy 证据另标提交。对五个非审批提交分别用其完整路径集运行 `git log --oneline v0.1.60..v0.1.61 -- <paths>`，五组都只返回发布提交 46b2dd2df（#4883）。以下裁决依据该对象内的实现、调用方与 diy 补丁的行为差异。

|提交|冲突文件数（文本段 / 修改删除文件）|判定与证据|
|---|---:|---|
|9594b07e9 · 非 HTTPS UUID|0（0 / 0）|**需保留**。上游仍在 `src/renderer/src/features/artifacts/use-canvas-doc.ts:106`、`features/session/reply-selection.tsx:289`、`features/usage/spend-reset.tsx:39`、`stores/file-reviews.ts:54`、`web/report.ts:45` 直接调用 crypto.randomUUID（后四处同属 src/renderer/src）。其他模块虽使用 getRandomValues，这五个入口未接入。diy random-id.ts 提供共用回退。|
|5fa37edb3 · Antigravity 附件预算|4（7 / 1）|**需重写**。`src/agent-host/attachments.ts:697,725,804` 按单份原始字节或附件能力处理文本与图片；`src/agent-host/sessions.ts:20103,20117` 逐块入列，`src/agent-host/acp/connection.ts:1592` 写出消息。多个小块、JSON 转义、base64 与正文叠加均可能突破最终预算。diy 在 acp/connection.ts:1432–1441 核算含换行的最终 JSON 帧，另覆盖首次发送、直接图片与重发。保留上游 macOS 受保护路径拷贝，再接预算。|
|74fda5f44 · Bot 交接摘要|2（0 / 2）|**需保留**。产品代码自动合入，两处旧测试路径已删。`src/agent-host/host.ts:3320` 接 sessions.lastReply；`src/agent-host/sessions.ts:28652` 读最近一轮；远端 `src/main/bot-remote-dispatch.ts:543–549` 逆序只取一个 agent 条目。diy latestWorkSessionReply 分段保留正文、只跨系统产生的用户轮边界，并在快照不足时查询 toolInspect。上游 `src/agent-host/bots/manager.ts:13441–13459,14751–14756` 先标 delivered 再异步读摘要；仍需 diy 的轮次守卫、delivery/子任务摘要回退。保留 U 的停止交付检查。|
|51dac2185 · 编辑框评论折叠|0（0 / 0）|**需保留**。`src/renderer/src/features/session/composer/comment-list.tsx:24–44` 仅在计数为零时隐藏，非空即遍历全部评论；现有行内 editing 状态只管编辑。diy nextCommentsExpanded 处理越过阈值及保留手动展开，补丁可直接应用。|
|e6f919b68 · 隐藏 Google Claude/GPT 配额池|2（0 / 2）|**需保留**。上游 `src/shared/plan-limits.ts:152,223` 按模型匹配额度，`src/shared/settings.ts:343,845` 的 usage 配置无此显示开关。`src/renderer/src/lib/plan-readings.ts:136` 与 `features/usage/plan-cards.ts:185`（同属 src/renderer/src）仍消费原数据。diy 按用户开关仅过滤 Google 来源的 Claude/GPT 专属池，保留 Gemini 混合池、告警与选模语义。两个冲突均为旧测试被删除。|
|5d0566db4 · 统一审批|15（30 / 1）|**需重写**。`src/agent-host/sessions.ts:26488,26570` 已有宿主与插件入口；`src/agent-host/pi/connection.ts:2112,2399` 仍有提前答复及在途重判；`src/agent-host/acp/connection.ts:1051` 有 OMP 自决；`src/agent-host/bots/manager.ts:4569` 有 Bot grant 路径。按施工方案把普通受管请求的决定集中到执行节点 askPermission，一次 evaluate、至多一个 pending、一次协议答复。|

## 可弃提交清单

空。可减掉以下局部施工量。

- 非 HTTPS 防崩溃在 `src/renderer/src/features/shell/mobile-history.ts:9–12` 和 `src/renderer/src/features/session/composer/draft-quotes.ts:166–176` 已有检测及回退。若只迁防崩目标，这两处调用替换可弃；若要求统一 UUID 来源，保留 diy 的低成本替换。其他五处仍需修复。
- Bot 工作卡就地答复链在 `src/agent-host/host.ts:6609–6625,9170` 已集中分派。可弃 diy 在 handler 内重复铺开的分派，给现有函数接 batch/actor/device，并保留队列重放时的身份。
- 审批提交在远端摘要读取器的冲突段只重排前序 handoff 补丁的格式（git diff 5d0566db4^ 5d0566db4）。该段可弃；摘要逻辑归 74fda5f44。远端审批能力协商与答复来源仍需移植。
- 附件单条超大文本已有链接降级，可复用 `src/agent-host/attachments.ts:697–705`；仍须核算全部块及最终帧。六个被上游删除的旧测试文件只迁本次新增或变化的断言，避免整份复活历史套件。

## 审批提交的施工顺序

以下 U 为 v0.1.61，D 为 5d0566db4。独立 cherry-pick 时 ours 为 U、theirs 为 D。两者都选择整份文件；标“否”的行即使只冲突一行，整取仍会抹掉另一侧未冲突的改动。段数是实际冲突标记对数。先备齐共享类型、引擎和配置读写，再原子启用 producer/consumer；上线条件沿用原施工方案 C1–C5。

|顺序与路径|段数 / 类型|建议取舍与整文件 ours / theirs 依据|
|---|---|---|
|1 · src/shared/permission-modes.ts|1，常量相邻插入，使用语义不同|重写合并，否。保留 U Bot 常量、Pi/OMP rank、Plan 与继承；增加 D 主机/细粒度会话 ID，受管路径停用粗粒度 always allow。|
|2 · src/agent-host/pi/extension.ts|2，常量与 gate 语义|重写合并，否。保留项目信任与 exit_plan 交互，受管普通工具关掉 held.autoAllow 豁免。|
|2 · src/agent-host/pi/connection.ts|4，导入、门条件、pending 与 MCP 来源|重写合并，否。保留 nonce/proc/父子调用与原协议单次回复；两条启动路径传递受管状态。full 和 recheck 不得自动结清受管请求。|
|2 · src/agent-host/acp/connection.ts|3，选项、风险、MCP 元数据|重写合并，否。保留 OMP 原生模式、非粘性选项与 wait 配对；Agy/OMP 提取事实后由共用出口请求一次，关闭受管旧 grant 读写。|
|2 · src/agent-host/claude/connection.ts|2，调用来源和事实|重写合并，否。保留 U direct MCP 来源，附加 D facts，仅普通工具走统一入口，Plan 保持独立。|
|3 · src/agent-host/sessions.ts|8，作用域、权限制裁、pending 和持久选项|重写合并，否。沿 U requestPermission → pluginCheck → askPermission。在后者一次评估，ask_user 直入唯一 pending。叠加父子 ceiling、原生 Plan 硬禁、策略版本、actor 与撤权复核。区分 Bot 与主机授权写入，处理批量、shadow 迟到与跨端竞争。|
|4 · src/agent-host/bots/manager.ts|1，远端持久化时机|重写合并，否。保留 U Bot grant/排队/双端消卡；执行宿主确认后才写授权，排队时保存并重验 actor/device。|
|4 · src/agent-host/host.ts|1，工作会话直审路由|跟随 U 集中分派，重写 actor 接线，否。保留 U 公用 helper，补 D 单次/批量来源与其他已自动合入的宿主配置变更。|
|4 · src/main/bot-remote-dispatch.ts|1，前序摘要依赖；审批 RPC 改动在块外|摘要块跟随已迁的 handoff，审批传输保留 D，否。检查远端能力、actor/device 传输与旧节点降级，禁止降级后扩大答复权限。|
|4 · src/main/ipc.ts|1，import 相邻插入|重写合并（机械合并导入），否。保留 U randomUUID 及 D credential 类型，保留正文双方接线。|
|5 · src/main/settings.test.ts|1，测试导入相邻|重写合并（机械合并导入），否。保留 U catalog/sync/i18n 和 D 审批用例、辅助依赖。|
|5 · src/renderer/src/features/session/entries/permission-card.tsx|3，选项 ID 与标签说明|重写合并，否。Bot、会话、主机三类授权分别展示作用域；只渲染执行宿主实际给出的选项。|
|5 · src/renderer/src/stores/overview-inbox.test.ts|修改/删除，0 文本段|跟随 U 删除旧套件，移植 D 的 manualOnce/user-only 禁批量断言。ours 无 stage 2，checkout --ours 无文件可取；theirs 会恢复整份旧套件。|
|5 · src/shared/locales/en/host.json|1，同对象追加键|重写合并（按键机械并集），否。保留 allowBotMcp 与主机/会话标签，核对插值。|
|5 · src/shared/locales/zh-CN/host.json|1，同对象追加键|重写合并（按键机械并集），否。与英文逐键对齐，两侧各有独有授权说明。|

### 无文本冲突仍需改造的接点

- `src/agent-host/pi/policy.ts:177`、`src/agent-host/acp/omp-access.ts:155` 均在审批提交的文件集之外。以 U 为底拆出纯风险事实，保留未受管分支；保留 Pi Plan 硬禁止及 OMP 原生能力边界。同步复核 pi/permissions.ts、acp/v2/connection.ts、dsh/connection.ts 对事实和交互的区分。
- D 新增的 approval/engine.ts、approval/rules.ts 要适配新输入，不能让 adapterCandidate.optionId 或 scope 覆盖未知事实。保持插件否决、L3、父子上限、显式授权和 L2 的顺序。其余新增纯模块以 D 为底。
- `src/main/settings-schema.ts`、`src/shared/settings.ts`、`src/shared/settings-catalog.ts` 与 renderer 的 section-defs.tsx 按字段和 ID 叠加。保留 U v1，旧配置缺省与已有 managedHarnesses 分开处理。秘密走专用通道；renderer 最后接入实际能力和保存结果。

## 必须人工归并的文件清单（按预估工作量降序）

按同档工作归组。**粗体前三个路径**是改造工作量最大的文件。排序计入跨层语义，文本段数仅衡量 Git 冲突。

1. **src/agent-host/sessions.ts**。审批 8 段；附件另有 3 段（两处导入与 sendAttachment 调用）。分别移植审批生命周期、附件总预算，分开验收。
2. **src/agent-host/pi/connection.ts**。4 段；同时改启动、运行时切档、在途 gate、原生 Plan。配套 pi/policy.ts 和 pi/extension.ts。
3. **src/agent-host/acp/connection.ts**。3 段；Agy、OMP、nativeMode、插件预检与两版协议出口需要一致的裁决归属。附件提交对此文件的最终帧保护另行保留。
4. src/agent-host/bots/manager.ts、host.ts、src/main/bot-remote-dispatch.ts。各 1 段；人工核对远端授权持久化、工作卡直审、摘要读写轮次。审批引擎和规则新增文件亦须按前节调整。
5. src/agent-host/attachments.ts。2 段在 sendAttachment；一处 options 形状，一处降级后 URI/元数据返回。保留受保护路径复制，提示使用最终可读路径。src/agent-host/sessions.test.ts 两段是导入与文件尾同时追加不同场景，可按块并集。src/agent-host/attachments.test.ts 修改/删除，只重建预算回归。
6. src/agent-host/claude/connection.ts、src/shared/permission-modes.ts、src/renderer/src/features/session/entries/permission-card.tsx。按上表分别合入 MCP 来源、权限选项与用户可见作用域。
7. src/agent-host/bots/bot-handoff-intake.test.ts、src/agent-host/carried-context.test.ts；src/renderer/src/lib/plan-readings.test.ts、src/shared/plan-limits.test.ts；src/renderer/src/stores/overview-inbox.test.ts。五处都是修改/删除：分别移植交接结算与轮边界、显示过滤与池归属、人工卡禁批量断言。
8. src/main/ipc.ts、src/main/settings.test.ts、src/shared/locales/en/host.json、src/shared/locales/zh-CN/host.json。各 1 段，以 U 为底合导入或键。

**阶段 2 预估工作量**：按一名熟悉宿主审批链的开发者估算，完整迁移六项并完成施工方案中的单元、集成和双端回归约 **6–9 人日**，其中统一审批约 4–6 人日。此估算基于静态分析及隔离试拣，未做编译、运行时验证或冲突解决。

## 测量口径及文件来源索引

在指定的 detached worktree 建立 probe/0161。每个提交按给定顺序从同一 tag 单独执行 cherry-pick -x；四次冲突均采集 diff --name-only --diff-filter=U 及 diff --diff-filter=U --stat 后 abort。stat 对每个 U 路径列 Unmerged，末行显示 0 files changed，因而表中用未合并路径数计数。文本段按冲突标记对计，不按 combined diff 的 @@ 上下文计；修改/删除每文件单列。两次零冲突试拣首次因环境无 committer identity 停止，另用命令级临时身份分别复核成功并立即 reset 到 tag。此次不累积前序提交，故 bot-remote-dispatch.ts 的格式依赖显现。未安装依赖、未构建、未运行测试、未推送。

下列索引覆盖审批提交的全部 116 个路径（38 新增、78 修改）。对未报冲突项，建议针对本提交增量移植；“可取 D”仅表示文件来源，不代表接线已完成。对于干净合入的普通修改，保留 Git 合并结果，无须使用 ours/theirs。

|文件|冲突类型、取舍与整文件选择依据|
|---|---|
| `src/agent-host/acp/agy-auto-policy.ts` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/agent-host/acp/agy-tools.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/agent-host/acp/antigravity.test.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/agent-host/acp/connection.ts` |实际 U 冲突。逐文件取舍及 ours/theirs 依据见施工顺序表。|
| `src/agent-host/acp/v2/connection.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/agent-host/approval/audit.test.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/audit.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/decision-coordinator.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/engine.test.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/engine.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。 随后按唯一入口约束改写。|
| `src/agent-host/approval/explainer.test.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/explainer.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/facts.test.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/facts.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/pr2-security-regressions.test.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/providers/protocol.test.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/providers/protocol.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/providers/sanitize.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/providers/transport.test.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/redlines.test.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/redlines.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/rule-parser.test.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/rule-parser.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/rules.test.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/rules.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。 随后按唯一入口约束改写。|
| `src/agent-host/approval/safe-outbound.test.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/safe-outbound.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/session-grants.test.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/session-grants.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/sessions-gate.test.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/approval/unified-closeout.test.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/agent-host/bots/bots.test.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/agent-host/bots/manager.ts` |实际 U 冲突。逐文件取舍及 ours/theirs 依据见施工顺序表。|
| `src/agent-host/claude/connection.ts` |实际 U 冲突。逐文件取舍及 ours/theirs 依据见施工顺序表。|
| `src/agent-host/codex/connection.ts` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/agent-host/codex/mapper.ts` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/agent-host/command-safety.ts` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/agent-host/connection.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/agent-host/dsh/connection.ts` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/agent-host/dsh/mapper.ts` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/agent-host/host.ts` |实际 U 冲突。逐文件取舍及 ours/theirs 依据见施工顺序表。|
| `src/agent-host/pi/connection.ts` |实际 U 冲突。逐文件取舍及 ours/theirs 依据见施工顺序表。|
| `src/agent-host/pi/extension.ts` |实际 U 冲突。逐文件取舍及 ours/theirs 依据见施工顺序表。|
| `src/agent-host/pi/permissions.ts` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/agent-host/plugin-runtime/network.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/agent-host/proxy-fetch.test.ts` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/agent-host/sessions.ts` |实际 U 冲突。逐文件取舍及 ours/theirs 依据见施工顺序表。|
| `src/agent-host/start.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/agent-host/validate.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/daemon/admin.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/daemon/daemon.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/daemon/hosts.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/main/agent-host.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/main/approval-secrets.test.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/main/approval-secrets.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/main/bot-remote-dispatch.test.ts` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/main/bot-remote-dispatch.ts` |实际 U 冲突。逐文件取舍及 ours/theirs 依据见施工顺序表。|
| `src/main/host-admin.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/main/index.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/main/ipc.ts` |实际 U 冲突。逐文件取舍及 ours/theirs 依据见施工顺序表。|
| `src/main/remote-host.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/main/settings-call.ts` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/main/settings-schema.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/main/settings.test.ts` |实际 U 冲突。逐文件取舍及 ours/theirs 依据见施工顺序表。|
| `src/main/settings.ts` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/preload/index.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/remote-host/client.ts` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/remote-host/server.test.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/remote-host/server.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/remote-host/start.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/renderer/src/features/overview/inbox-model.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/renderer/src/features/overview/inbox-view.tsx` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/renderer/src/features/session/composer/host-chip.tsx` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/renderer/src/features/session/composer/session-place.tsx` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/renderer/src/features/session/entries/helpers.ts` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/renderer/src/features/session/entries/permission-card.tsx` |实际 U 冲突。逐文件取舍及 ours/theirs 依据见施工顺序表。|
| `src/renderer/src/features/session/entries/tool-call.tsx` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/renderer/src/features/session/thread-items.ts` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/renderer/src/features/settings/antigravity-login-dialog.tsx` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/renderer/src/features/settings/approval-parts.tsx` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/renderer/src/features/settings/approval-rule-lint.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/renderer/src/features/settings/approval-settings-rows.tsx` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/renderer/src/features/settings/approval-settings.tsx` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/renderer/src/features/settings/approval-smart-rows.tsx` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/renderer/src/features/settings/section-defs.tsx` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/renderer/src/features/settings/use-flash.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/renderer/src/stores/host-scope.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/renderer/src/stores/overview-inbox.test.ts` |实际 U 冲突。逐文件取舍及 ours/theirs 依据见施工顺序表。|
| `src/renderer/src/stores/web-host.ts` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/renderer/src/styles/session.css` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/renderer/src/web/api.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/shared/agent-host.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/shared/approval-provider.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/shared/approval-rules.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/shared/approval.test.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/shared/approval.ts` |新增，保留 diy 原件；无冲突 stage，取 D 对象。|
| `src/shared/bots.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/shared/host-control.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/shared/host-request-limits.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/shared/ipc.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/shared/locales/en/composer.json` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/shared/locales/en/host.json` |实际 U 冲突。逐文件取舍及 ours/theirs 依据见施工顺序表。|
| `src/shared/locales/en/session.json` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/shared/locales/en/settings.json` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/shared/locales/zh-CN/composer.json` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/shared/locales/zh-CN/host.json` |实际 U 冲突。逐文件取舍及 ours/theirs 依据见施工顺序表。|
| `src/shared/locales/zh-CN/session.json` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/shared/locales/zh-CN/settings.json` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/shared/permission-modes.ts` |实际 U 冲突。逐文件取舍及 ours/theirs 依据见施工顺序表。|
| `src/shared/remote/host-admin.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/shared/remote/hosts.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/shared/remote/protocol.test.ts` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/shared/remote/protocol.ts` |无文本冲突，上游与补丁父版本相同；可取 D 对象移植该文件差量。|
| `src/shared/settings-catalog.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/shared/settings.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
| `src/shared/thread.ts` |无文本冲突，父版本与上游不同；跟随 U 底稿保留自动合入的 D 增量，不整取任一侧。|
