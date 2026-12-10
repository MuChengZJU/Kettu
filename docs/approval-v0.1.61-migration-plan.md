# 统一审批迁移施工方案 · v0.1.61

建议从发布 tag 正向移植，每阶段独立提交。保留上游 gate 对协议、原生档位和卡片生命周期的控制；把受管工具的最终 allow / deny / ask 收到执行节点的一个入口。特别要拆开三件事：检测到安全特征、某个主体持有授权、当前请求获准执行。只有最后一件事可以答复 harness。

## 版本与边界

下文 U 指 `v0.1.61`（46b2dd2df），D 指 `diy`（5d0566db4）。行号均针对标明的 Git 对象，可用 `git show v0.1.61:<path> | nl -ba` 或 `git show diy:<path> | nl -ba` 复核。下文简写的 sessions、pi/、acp/、approval/、bots/、dsh/ 路径均在 `src/agent-host/` 下。拟新增接口明确标为“拟”。

- `git merge-base diy v0.1.61` 得 269c87bf4（v0.1.60）；`git log --oneline v0.1.60..diy` 有 6 提交，审批集中在末次。D 相对基线 154 文件、+18,323/−508；两侧 name-only 排序取交集为 73。sessions.ts 两侧分别 +1298/−174、+1303/−161，acp/connection.ts 分别 +219/−44、+473/−24，pi/connection.ts 分别 +52/−5、+451/−37。盘点所称 1472、263、497、57、488 是增删之和。工作量按交集看，移植内容按 `git diff diy^ diy` 选。
- U 的发布提交题名引用 #4883。51 个 PR 是所给发布盘点口径，单个 squash 的短日志无法逐项证实。两侧 `git grep -n autoApproval <ref> -- src` 均无结果；真正的配置证据见第 3 节。
- 设计取舍依据为指定笔记 `v0.1.61-vs-diy-approval.md:41–74`、`kettu-approval-rfc.md:15–53`、`plan-2b-approval-core.md:231–315`、`plan-step3-rules-and-smart-approval.md:36–44,205–229,268–318`。笔记里的旧行号、接口名和 actor 设想以 D 的结算实现为准。

## 1. 归并到执行节点的一次裁决

```mermaid
flowchart TB
  subgraph before["归并前 · 两套实现的接点"]
    B1[Pi tool_call 或 OMP ACP 请求] --> B2[上游本地策略]
    B2 -->|allow| B3[直接回 RPC]
    B2 -->|ask| B4[Sessions 作用域和授权检查]
    B4 --> B5[人工 pending]
    B6[diy 适配器事实] --> B7[ApprovalEngine]
    B7 -->|ask_user| B5
  end
  subgraph after["归并后 · 受管普通工具"]
    A1[验证协议并提取不可变事实] --> A2[Sessions.requestPermission 和插件否决预检]
    A2 --> A3[Sessions.askPermission]
    A3 --> A4[ApprovalEngine.evaluate]
    A4 -->|允许或拒绝| A5[审计并答复原请求]
    A4 -->|需人工| A6[一个 pending 与一个 requestId]
    A6 --> A7[校验主体和实时上限并结算]
    A7 --> A5
    A6 -.同 ID 通知或投影.-> A8[工作流 Routine 或 Bot 主会话]
  end
```

**唯一入口。** 保留 U sessions.ts:11697,26488–26497,26570–26588 的 `target.requestPermission → Sessions.requestPermission → pluginCheck → askPermission`；插件仍可在原有适用范围否决，未否决只续入一次。解码失败、过期进程、取消和协议硬拒可以提前终止。普通受管请求仅在 `Sessions.askPermission` 分配 requestId 并调用一次 `ApprovalEngine.evaluate`；后者调用 `RuleEngine.evaluate` 和按需调用 DecisionCoordinator。只有 ask_user 可以登记一次 pending；此后直接跳过所有旧自动答复分支。依据 D sessions.ts:26205–26232,26322–26354,26429，approval/engine.ts:191–213,453–535,591–637。D 的 `isApprovalEnabled` 与 `isApprovalManaged` 本来不同（sessions.ts:11525–11534,26232）；接线必须区分「能拦所有调用」和「只能检查上报请求」。部分覆盖的节点/原生模式要如实显示覆盖状态；收到的普通请求仍可检查红线。开关/能力协商在一次调用开始时确定归属，切换时不能让在途请求回流旧 gate。

|接点与现状|施工决定|
|---|---|
|Pi 扩展 U pi/extension.ts:369–402 的顶层 `held.autoAllow` 提前返回，两条启动路径注入名单（U pi/connection.ts:1197–1206,1218–1225）。`handlePermissionGate` 先验证 nonce、proc、target，再有 full-access 和 policy 两处立即答复（2091–2160）。|保留 nonce、生命周期和父子调用身份。受管时取消工具名单的扩展豁免，仅对真正的 Plan 交互保留专用路由；两条启动路径与运行中启用均须生效。每个普通调用先 `buildPiPermission` 再构造冻结事实，full 也进引擎。单个 RPC confirm 是内部握手，只把最终答案回给原 proc 一次。|
|U pi/policy.ts:177–201,203–310,313–420,435–453 的 `evaluatePiPermission` 混合档位、grants、路径和命令判断。`computeBaseRisk` 对许多非命令直接回 safe。|拟抽纯函数 `collectPiRiskFacts`，共享规范化、敏感路径、工作区/额外目录、Git 元数据、Pi 凭据、命令解析、终端/MCP 包装器检查。输出实际目标、效果、风险与原因、完整性及原生 Plan 禁止标志，无 optionId、无 grant 写入。不能只把旧 allow 转成 safe，也不能仅调用 computeBaseRisk。既有 evaluatePiPermission 只包装同一分析结果服务未受管路径。|
|U acp/omp-access.ts:155–191,212–273,282–296 的 `evaluateOmpPermission` 识别命令和破坏性文件操作；ACP v1 在 `!nativeMode` 才走 OMP 策略，允许时直接回 selected，未命中才 requestPermission（U acp/connection.ts:1051–1086,1165–1218）。|拟抽 `collectOmpRiskFacts`，解码 rawInput、真实命令/shell/cwd、文件变更/MCP 来源和 destructive 信号；复用 evaluateAgyCommand 的分析，传空授权上下文，旧缓存匹配不能把危险事实洗成 safe。受管只调用 target 一次，PLUG-7 走 Sessions 预检；原来的 allow 分支和事后 grants.add 都只供未受管路径。保留 wait 开始/结束配对。OMP 默认只对自身上报的操作有 gate（U omp-access.ts:1–15,70–90），不可宣称全工具覆盖。|
|D sessions.ts:26235–26271,26339–26353 与 approval/rules.ts:1835–1859,2189–2222。缺事实会构造 unparseable；旧 adapterCandidate 可以携 optionId 并在后段放行。|将风险作为结构化输入，不向引擎传 Pi/OMP auto 决定的 optionId。最严风险合并，未知、事实不完整、未知附加能力均不得借 scope、Bot grant、adapterCandidate 或 L2 自动放行。L1 在可信事实基础上显式判断哪些 auto 安全特征可用；风险原因文本仅供显示。受管 session grant 统一由宿主推导/复核，禁用旧 Agy/Pi/OMP grants 的读写及重复按钮。|
|U pi/connection.ts:2214–2225,2245–2272,2399–2414，`recheckPendingGates` 可在模式变更后 abort 并将 pending 标记 autoAllowed。|受管时停用这条“撤卡即允许”路径；用宿主的策略版本、scope、撤权和身份守卫复核在途请求。过期则失效/取消，取消不映射为 confirmed。shadow 只更新已有卡。依据 D sessions.ts:26355–26373,26842,27186–27233。|

**enforced 与上限。** U sessions.ts:11995–11999 对 routine、task、bot_work 或存在 routineScope 设置 enforcePermissions；Pi 的 enforced+default 转交外层，其他档位并非一律停用 auto（U pi/policy.ts:184–201,319–327）。OMP enforced 只限制授权匹配/生成的一部分，auto safe 和 full 仍可先返回（U acp/omp-access.ts:217–246）。因此把 enforced 解释为“必须向宿主取外层约束”，不能翻译为 full、默认放行或一律拒绝。执行节点按调用当刻与结算当刻分别计算：

1. 用 D sessions.ts:26272–26338,27159–27183 的 approvalChain、effectiveCeilingMode、startedModeHold，取父子路径上最严约束；结合 U src/shared/permission-modes.ts:98–110,129–150 的 rank 与 Bot ceiling。default 与 plan 可同 rank，Plan 必须单独标记。Pi Plan 中非读取/搜索是原生硬禁止（U pi/policy.ts:240–247），在引擎内先作为不可人工越过的 hard deny，同时保留红线证据。不能降成 D 引擎常规 ceiling_exceeded 的一次人工例外（D approval/engine.ts:321–377）。
2. Routine 首轮取 routineScope、显式额外只读根与首轮结束状态；workflow 仅在 working(step) 内使用 stepAnswer/STEP_SCOPE；Bot 区分 main/work、starter 与所授权读写根，子代理与全部祖先约束求交。U sessions.ts:26471–26485,26637–26774；D sessions.ts:26275–26302。显式 read root 的命中只能证明该次读取；未命中不能当“无范围限制”去走 auto。enforced 但拿不到应有的 owner、有效档位或范围时转人工，headless 拒绝。例外不得突破原生硬禁止。
3. 强制拒绝/策略防篡改优先，L3 交互仅一次真人确认，headless 拒绝；然后才处理普通 ceiling、forceManual/ask、授权候选、L2。force ask 与 L3 均不得落进旧 scope 自动答复。scope 内仅为有条件候选，须过事实完整性、版本与审计守卫。依据 D approval/rules.ts:1618,1686–1722,1762–1836,2194–2222；D approval/engine.ts:321–377,591–637。普通 ceiling 外的人工例外沿用 user-only，绝不生成长期授权。

## 2. 发卡、投影和持久授权

U 两个 policy 的 ask 本身均不发卡。真实问题有三类：同一请求重复进入 Sessions、待审请求被另一路自动回答，以及一张工作卡的多个视图各自结算。按普通工具请求的生产、转发与结算路径核对如下。

|路径和实证|归并措施与计数标准|
|---|---|
|Pi tool_call → confirm → handlePermissionGate → target.requestPermission；另有 handleExitPlan → requestPermission（U pi/extension.ts:261–278,369–393；pi/connection.ts:2214–2225,2290–2350）。|普通 confirm 仅传输；保留顶层 exit_plan_mode 专用 Plan 输入卡和模式转换，核验 nonce、当前 Plan 和 parentToolCallId，不能既提交交互 plan 又为同一提交生成工具卡。questions、elicitation、plan 依 D sessions.ts:26205–26208 走专用交互。|
|ACP v1 Agy/OMP 候选预检、v1 共用出口、v2 subject 映射；另有 OMP elicitation（U acp/connection.ts:927–954,982–1047,1064–1086,1174–1218,1220–1242；acp/v2/connection.ts:380–418；D acp/v2/connection.ts:398–399,485；D dsh/connection.ts:1302–1378）。|按协议版本选择一个入口，受管分支只在公用出口发一次，不在风险采集器里 ask；隐藏 collector 保留独立限制，不可绑定到前台用户。交互表单沿既有路由。DSH 也保留普通门与交互门的区分。|
|Sessions 插件通过时回到 askPermission；scope、全权/会话 gate 和 Bot grant 在正式 pending 之前短路；正式登记后才发工具 entry 和 attention（U sessions.ts:26488–26497,26570–26588,26632–26878,26955–27001,27064–27085）。|使用已有一个 Promise/pending。插件否决即终止；ask_user 只进建卡尾段。消息通知带同一 requestId。重复传输按 host/session 与原协议请求身份复用进行中结果，不能只用 toolCallId 或模型缓存键合并合法的两次调用。|
|workflow/task：stepAnswer、Pi 无 mode config 的 session gate、task.current.waiting；Routine：首轮 routineAnswer、额外读根、session gate、routine.current.waiting（U sessions.ts:26637–26691,26756–26778,26827–26861,27041–27050,27112–27118；U src/shared/permission-modes.ts:517–542）。|两个 waiting 都是状态通知，不另建审批。AutoFix 无人时立即拒绝。受管禁止 resolveSessionAlwaysAllowAction 将 task fallback 变成粗粒度 gate；首轮后恢复相应交互路径，保留 waiting 的结算清理。|
|Bot：工作 entry → snapshot → 唤醒/升级主聊天；主卡和工作会话直审分别进 answerEscalatedWorkRequest / answerWorkPermissionFromUser，再汇入 answerTrackedPermission；Bot MCP 代答另走 answerWorkRequestFromBot（U sessions.ts:27050–27063,27118；bots/manager.ts:4637–4669,4708–4738,4763–4818,4822–4876）。|主卡是工作请求的投影，保留两端可见与直审，按同一工作 host/session/requestId 锁定一次执行、一次终态，携 device 广播消卡；同时点的后到方收到已答。heldAnswers 连同 actor、device 与选项保存，恢复时重新验证，普通卡维持原排队反馈；manualOnce/仅用户卡等工作宿主确认再确认主卡。批量/relay/Bot 不得伪装成人类。依据 U bots/manager.ts:3070–3087,4771–4800；D sessions.ts:27186–27244,28112,28138。|
|后台评分和 Pi 档位变化都可能在卡已消失时回调（D approval/engine.ts:519–528；D sessions.ts:26842；U pi/connection.ts:2399–2414）。|shadow 以原 requestId 追加审计，只有同一 pending 仍在才更新 hint，绝不创建/复活卡。禁止旧 Pi recheck 与宿主批量结算竞速。|

**两个持久库的顺序与所有者。** 建议维持 D 的 deny/L3/ceiling/强制人工/细粒度会话授权，再在完整事实的 L1 中先匹配已有声明式及确定性白名单，未命中再查当前 Bot 的精确 server+tool grant，随后才进入剩余 scope/智能审查。两者同时命中记 L1 ruleId；仅 Bot 命中记独立来源和 botId。撤销一种不修改另一种，分别测试单独授权及双命中。MCP 执行/写入包装器须检查解包后的效果，不能因名字匹配获准。依据 D approval/rules.ts:1787–1836,1859–1876,1919–2006,2194；U sessions.ts:26778–26822 与 bots/manager.ts:4569–4599。后者是远端/无缓存时的第二个自动答复点：受管时只把获授权的可信事实送执行宿主求值；无协商、离线或无法确认撤权则保留人工卡，禁止按卡标题推断授权或发卡后自动代答。

**按钮与写入。** U sessions.ts:26935–26955,27371–27373 的 Bot 选项仅写该 Bot 的 grant；D sessions.ts:27367–27404 的 L1 选项只更新主机 approval 设置。卡上写明“此 Bot 的此工具”与“此主机的规则范围”；同一次点击只写所选库。U bots/manager.ts:4685（拒绝 Bot 自授）、4782（排队）、4811（远端持久化）三个分支分别接入 actor / option 白名单，后两处分离“接受用户意图”和“执行宿主验证成功后持久化”。强制人工、只读硬禁、破坏性、不完整、非普通工具或未知 actor 均隐藏并在服务端拒收持久选项。只有经身份验证的用户可授予；远端用户直点与插件 relay 分开。对同一 requestId 做幂等写入，撤权/策略变化先复核，写失败显示仅本次并记录，禁止因重试再执行。D sessions.ts:27194–27231 的特殊 ID 黑名单须补 Bot ID，防止用 kind=allow_once 的合成选项冒充单次答复。

## 3. 配置合并与兼容

**磁盘键为 `SettingsFile.approval`。** D src/shared/settings.ts:308–311,740–749,867–875,919–923 分别接入类型、独立默认值、局部 patch、可选 host 字段；D src/shared/approval.ts:69–75,117–162 的默认开启且受管名单为 Pi/Agy/DeepSeek。新实现应在具备完整 OMP ACP gate 能力且回归通过后，把 OMP 加入新配置默认名单；已有显式 managedHarnesses 原样保留。未上报的 OMP 原生调用明确标注覆盖界限。

- U src/main/settings-schema.ts:161,577,1838–1860,2047,2468,2657,2955,3004–3027 实际使用 SECTION_FIELDS、手写 patch 检查、merge、加载和 host 分发。仅改 TS 类型或 settings-catalog 会导致 patch 被拒或重启丢字段。以 U 为底，对照 D 同文件:645–701,1787–1793,2007–2035,2433–2506,2925–2932,2971–2978 逐块加 approval，保留 U 新 section 和字段。rules 解析/编译完整后原子替换，smart 按 tier 深合并，拒绝客户端自填 shadowStartedAt 和非法 endpoint，磁盘损坏退 forceManualAll。守住连续 24 小时旁听的服务端时间戳。
- U settings 版本 1（src/main/settings-schema.ts:161,2657）；本次是带默认值的可选读入扩展，建议不升版本、不全盘重写。旧 v1 缺 section 使用默认、旧 diy v1 直接识别 approval、未来版本仍只读。若外部实际发现 autoApproval 格式，另以脱敏 fixture 定义导入映射与优先级；当前 Git 没有依据发布双写/自动改名。旧程序的重写可能丢新字段，回退二进制前单独备份设置，回退后用升级前快照。
- D src/shared/settings-catalog.ts:2142–2240 的 agents.approval-* 按 ID 插入 U catalog；对应 renderer settings/approval-*.tsx、section-defs 与 src/shared/locales/{en,zh-CN}/{settings,session,host}.json 按键合并。主进程保存并广播，远程 patch、agent-host 动态 update、版本失效和 grants 清理一起接线；密钥沿 D src/main/approval-secrets.ts、src/main/host-admin.ts 与 src/shared/host-control.ts 的专用通道，测试 renderer/远端设置回读与审计均无密钥。实证可复核 `git diff diy^ diy -- src/main/settings-call.ts src/main/approval-secrets.ts src/agent-host/host.ts src/shared/host-control.ts`。

## 4. 分期施工、验收与回滚

```mermaid
flowchart LR
  B[U 发布快照] --> C[契约与纯核心]
  C --> S[配置和凭据通道]
  S --> G[宿主裁决及协议 gate]
  G --> W[Bot 持久化与跨端]
  W --> V[设置界面及发布验收]
```

以下均为**后续施工命令**。在独立集成分支从 U 起步，每阶段仅暂存本阶段差异，绿灯后提交并记下 SHA 为 C1…C5；C0 为 46b2dd2df。使用已有依赖环境，所有阶段都运行 `pnpm typecheck`。若阶段失败，未提交工作留在集成工作区排查；已提交则从上个绿点另开修复线或对本阶段提交执行 `git revert <SHA>`，后一阶段依赖前一阶段时逆序撤回。不开整串 rebase。其余五个非审批提交另案评估，不夹入本次 diff。

|阶段与回滚基点|文件、版本选择和范围|除 typecheck 外的验收命令|
|---|---|---|
|C1 契约与核心 → C0|保留 D 新增的 src/shared/approval*.ts 及 approval/{facts,redlines,rules,rule-parser,session-grants,engine,decision-coordinator,audit,explainer,safe-outbound,providers}；用 `git diff --name-status diy^ diy` 选新增文件，`git checkout diy -- <新增文件>`。手合依赖的 shared 类型与 Agy 分析接口，避免用 D 覆盖 U 分类器。先收纯模块测试，依赖 Sessions 的集成测试随后引入。| `pnpm exec vitest run src/agent-host/approval/{facts,redlines,rules,rule-parser,engine,audit,session-grants,safe-outbound}.test.ts src/agent-host/approval/providers/{protocol,transport}.test.ts` |
|C2 设置/密钥 → C1|以 U src/main/{settings-schema,settings,settings-call,agent-host,host-admin,ipc}.ts、src/shared/{settings,host-control,ipc,settings-catalog}.ts 为底手合第 3 节。保留 D 新增 approval-secrets 与测试；按 D host.ts 实现配置热更/安全下发，远端 host-admin/protocol 走能力协商。先具备存取和版本控制，再启用消费端。| `pnpm exec vitest run src/main/{settings,approval-secrets}.test.ts src/shared/{approval,remote/protocol}.test.ts` |
|C3 宿主与适配器原子接线 → C2|U 为底手改 sessions.ts、host.ts、acp/{connection,v2/connection,omp-access}.ts、pi/{connection,extension,permissions,policy}.ts、dsh/connection.ts、src/shared/{permission-modes,thread,agent-host}.ts；D 仅移植事实、actor、审计及结算片段。src/shared/permission-modes.ts 保留 Pi/OMP 排名、继承和未受管 resolveSessionAlwaysAllowAction；受管改用 scoped grant（U:488–576）。在同一提交切换 producer 和 consumer；Bot 持久特殊 ID 尚未接通时在受管卡禁用，远端 manager 自动代答亦须关闭。| `pnpm exec vitest run src/agent-host/pi/{policy,permissions,extension,connection}.test.ts src/agent-host/acp/{omp-access,v2/v2}.test.ts src/agent-host/dsh/connection.test.ts src/shared/permission-modes.test.ts src/agent-host/approval/sessions-gate.test.ts` |
|C4 Bot 与远端 → C3|U bots/manager.ts、sessions.ts、host.ts、src/main/bot-remote-dispatch.ts、src/shared/{bots,remote/protocol}.ts 手合；保留 U Bot grant 存储及同步，合入 D actor、guard 和 pending 标记。落地两个库互斥写、远端确认、队列重放与混版降级后才开放按钮。| `pnpm exec vitest run src/agent-host/bots/{bot-mcp-grants,bot-approval-release}.test.ts src/main/bot-remote-dispatch.test.ts src/agent-host/approval/{pr2-security-regressions,unified-closeout}.test.ts` |
|C5 界面、发布门槛 → C4|保留 D 新增 settings/approval-*.tsx 与 lint 工具；以 U 的 section-defs.tsx、审批卡、共享 catalog、英中 locale 为底按 ID/键合并。各节点显示实际受管状态，区分 Bot、会话和主机授权范围。启用 OMP 之前验证 nativeMode/旧节点降级。| `pnpm exec vitest run src/main/settings.test.ts src/shared/approval.test.ts src/agent-host/approval src/agent-host/bots/bot-mcp-grants.test.ts`，再运行 `pnpm test:unit` 和 `pnpm test:integration`；隔离实例验收中文/英文、两端同时点击和撤权。|

若冲突处理中需要取上游原件，例：C3 在修改前 `git checkout v0.1.61 -- src/agent-host/pi/policy.ts src/agent-host/acp/omp-access.ts`，在此底稿抽取事实。sessions.ts 在 C4 已含 C3 改动，不再整文件 checkout。每阶段用 `git diff --cached --check`、`git diff --cached --stat` 查范围。C1–C4 都是集成检查点，面向用户的发布以 C5 和下表全绿为条件。

## 5. 四组发布回归

以仓库根目录为工作目录。命令中的既有测试在上表对应阶段随来源引入；标为补测的断言是迁移验收要求。

|回归组与已有锚点|重点断言与补测|预期命令|
|---|---|---|
|L3 红线 · D approval/engine.test.ts:104、approval/sessions-gate.test.ts:209,406、approval/rules.test.ts:163,200；U pi/policy.test.ts、acp/omp-access.test.ts|对同一危险效果组合 auto/full、scope 内、L1/Bot/会话 grant 命中。交互只给允许一次/拒绝一次，真人以外不能准许；headless 拒绝无挂起；声明式 deny 记录红线原因。新增 Pi/OMP 真实入口断言是一次 engine、零或一卡、一次协议答复，Pi Plan 写直接拒绝。| `pnpm exec vitest run src/agent-host/approval/{redlines,rules,engine,sessions-gate}.test.ts src/agent-host/pi/{connection,policy}.test.ts src/agent-host/acp/omp-access.test.ts` |
|L1 白名单持久 · D approval/unified-closeout.test.ts:354、src/main/settings.test.ts；U bots/bot-mcp-grants.test.ts:380|精确断言目标字段、重新打开 SettingsStore、策略版本递增；跨 harness 只在范围内生效。Bot 单独命中隔离于其他 Bot/工具，各自撤销；双命中按 L1 归因；写失败本次最多执行一次、下次须重新问。用临时数据目录补冷启动、双库及失败用例。| `pnpm exec vitest run src/agent-host/approval/{unified-closeout,session-grants}.test.ts src/main/settings.test.ts src/agent-host/bots/bot-mcp-grants.test.ts` |
|shadow 审计与结算 · D approval/engine.test.ts:245、approval/audit.test.ts:22、approval/pr2-security-regressions.test.ts:913|慢模型时人工卡先到，tier/shadow 与人工终态共享 requestId；先手动拒绝、后到评分不复活卡。相同 facts 的并发请求可共享评分但有各自审计 ID；切档/撤权/版本变化时迟到结果不能执行，审计写失败不得自动允许。补测 Pi recheck 对在途 shadow 的竞争与满 24h 边界。| `pnpm exec vitest run src/agent-host/approval/{audit,engine,pr2-security-regressions}.test.ts src/agent-host/pi/connection.test.ts src/main/settings.test.ts` |
|Bot 跨端直审 · D bots/bot-approval-release.test.ts:291,348、approval/pr2-security-regressions.test.ts:226、src/main/bot-remote-dispatch.test.ts；U bots/bot-mcp-grants.test.ts:380|A 设备主卡与 B 设备 work 卡同时点，一次回答、两端同步、输家已答；槽满暂存真实 actor，恢复后红线仍仅真人，Bot/relay/批量不能借直审写长期 grant。补测远端工作宿主拒绝过期卡时主机不落 grant；旧节点缺能力时只保留支持的单次人工答复。| `pnpm exec vitest run src/agent-host/bots/{bot-approval-release,bot-mcp-grants}.test.ts src/main/bot-remote-dispatch.test.ts src/agent-host/approval/pr2-security-regressions.test.ts` |

建议新建 `src/agent-host/approval/v0161-gate-integration.test.ts` 专测跨层计数与 origin 矩阵。覆盖 Pi/OMP、user/bot_work/task/routine、首轮结束、子代理、协议重放、Plan 交互、scope 内外和策略热变。给引擎调用、pending 注册、等待通知、执行宿主回包、持久写分别计数，允许多视图，一个逻辑请求至多一个可结算 pending。C3 起运行 `pnpm exec vitest run src/agent-host/approval/v0161-gate-integration.test.ts`；C4 扩充双库与跨端竞争。

## 6. 上游取舍与以后收敛

- **直接采纳协议和产品行为。** 保留 Pi 的 nonce 校验、原生只读 Plan 和退出 Plan 卡、pi/omp 排名和继承、OMP 原生 Plan 协商和非粘性单次回复、Bot 按工具撤权及双端直审。U pi/extension.ts:261–323、pi/connection.ts:2290–2350、acp/omp-access.ts:1–15,70–90、src/shared/permission-modes.ts:98–121,488–576、bots/manager.ts:4822–4876。OMP 仅收到 sticky 选项时，U omp-access.ts:282–296 有退回 mapped 的分支；受管不得假造 allow_once，缺少安全答复时拒绝或取消。
- **受管路径拒收四类捷径。** auto/full 直接回包、预授权工具跳过采集、旧 grant/模式变更自动结清队列、从 Bot 主机按快照绕过执行宿主自动放行。也不接受把 Pi 原生 Plan 硬禁改为可人工放行。定位分别见 U pi/connection.ts:2112–2157,2399–2414、pi/extension.ts:369–393、acp/connection.ts:1052–1086、bots/manager.ts:4569–4591 与 D approval/engine.ts:321–377。任何仅有新版 UI、没有执行节点守卫的组合都不能标识为完全受管。
- **后续上游若提供通用引擎。** 以这次冻结的事实输入、引擎结果、actor/ceiling、审计与卡片副作用作为契约（D sessions.ts:26322–26373,27186–27233；D approval/engine.ts:519–528,591–637）。先离线重放同一脱敏矩阵，分别比对 L3、L1 命中、模型旁听、撤权/跨端终态；再用只记录结果、无发卡/写授权/执行能力的上游实现旁听。通过四组回归后按 harness 切换唯一 owner，保留 fork 特有规则为上游扩展或前置硬约束。上游能表达的 fork 分支才删除；回退切同一 owner 开关，已有在途请求仍由原 owner 收尾。
