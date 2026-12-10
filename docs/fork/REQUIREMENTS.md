# MyFork 需求总表

> 当前在役基线：`diy-v0.1.61`（基于上游 `v0.1.61` `46b2dd2df`）
> 详细实测证据见 [`decisions/v0.1.61-post-release-handoff.md`](./decisions/v0.1.61-post-release-handoff.md)。

## 一、已上线定制（当前在役）

| 编号   | 需求项                                                        | 类别       | 状态               | 上游 PR 分支                         | 说明                                                                                  |
| ------ | ------------------------------------------------------------- | ---------- | ------------------ | ------------------------------------ | ------------------------------------------------------------------------------------- |
| `F-01` | 统一三层自动审批引擎（L1 白名单 + L3 红线 + L2 JEV 智能审卡） | 核心特性   | 已上线（持续演进） | 仅 Fork                              | 受管普通工具收口至 `Sessions.askPermission` 单一裁决入口，保持 `SettingsFile` v1 兼容 |
| `F-02` | Antigravity ACP 附件 64 KiB 整帧预算与降级                    | 稳定性修复 | 已上线             | `pr/fix-agy-64k-attachments`         | 核算含换行与转义的最终 JSON 帧，防止超限静默卡死                                      |
| `F-03` | Bot `handoff_to_bot` 交接摘要保留                             | 稳定性修复 | 已上线             | `pr/fix-bot-handoff-summary`         | 跨本地与远端会话保留回复正文与轮次边界，避免退化为纯标题                              |
| `F-04` | 编辑框待发评论超阈值自动折叠                                  | UI 体验    | 已上线             | `pr/feat-composer-collapse-comments` | 评论数越过阈值时自动收起并保留手动展开态                                              |
| `F-05` | 隐藏 Google 来源的 Claude/GPT 专属配额池开关                  | UI 体验    | 已上线             | `pr/feat-usage-hide-claude-gpt`      | Usage 页按开关过滤 Google 侧 Claude/GPT 池，保留 Gemini 混合池与选模语义              |
| `F-06` | 非 HTTPS 网页环境 UUID 生成回退                               | 兼容性修复 | 已上线             | `pr/fix-non-https-uuid`              | 修复局域网 HTTP 访问网页端时 `crypto.randomUUID` 报错                                 |

## 二、下一轮待办（来自 `v0.1.61-diy` 上线实测）

| 编号   | 优先级 | 需求项                                  | 关键代码锚点                                                                                                     | 验收目标                                                                                                                                                           |
| ------ | ------ | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `R-01` | **P0** | 打通网页端与远程节点能力协商及 JEV 面板 | `src/daemon/`、`src/renderer/src/stores/web-host.ts`、`src/renderer/src/features/settings/approval-settings.tsx` | daemon `welcome.features` 下发 `approval-engine`/`approval-v3`，`reduceWebHost` 保留该字段；网页端可正常配置 `approval-secrets` 与 `rules`/`smart`                 |
| `R-02` | **P1** | 对齐 `Auto` 常规放行与边界策略          | `src/agent-host/approval/rules.ts`、`src/agent-host/approval/rule-parser.ts`                                     | 将 `managed_auto_write`/`managed_auto_command` 扩展至所有受管引擎的 `auto` 档；将 `git merge` 移出无害自动放行；允许前缀白名单匹配 `-m "..."`、`-u` 等常规安全参数 |
| `R-03` | **P1** | L3 红线降噪与 L2 JEV 分流               | `src/agent-host/approval/facts.ts`、`src/agent-host/approval/redlines.ts`                                        | 纯只读+简单通配符归入 L1；非高危复合脚本、heredoc、常规 `ssh` 降级交由 L2 JEV 或 `default:ask`，L3 聚焦真正高危不可逆边界                                          |
| `R-04` | **P2** | 审批卡中文/系统语言意图说明增强         | `src/agent-host/approval/explainer.ts`、审批卡组件                                                               | 优先展示 AI 传入的 `toolSummary`/`reason`/`description`；对 L3 或高危模糊调用探索缺理由自动驳回机制                                                                |

## 三、候选 Backlog（待确认是否纳入排期）

| 编号   | 需求项                                      | 来源       | 当前状态                                                          |
| ------ | ------------------------------------------- | ---------- | ----------------------------------------------------------------- |
| `B-01` | Bot 面板一键批量清理失败/已终结任务入口     | 早期路线图 | 待评估（上游已提供单条 `bots.cleanupRequests`）                   |
| `B-02` | Bot 工作区卡/智能体卡就地收起与对话列宽回收 | 早期路线图 | 待评估（核对当前 `v0.1.61` 侧栏/浮窗现状）                        |
| `B-03` | 统括官右侧单屏态势看板原生融合              | 早期路线图 | 待定稿（依赖视觉方案与数据契约）                                  |
| `B-04` | `/home/qcy/Kettu/ops/` 切换与回滚脚本参数化 | 运维整理   | 待排期（合并按版本复制的 `switch-to-diy-*.sh` / `rollback-*.sh`） |

## 四、新增需求录入格式

后续有新需求直接在本表追加，每条至少包含：**编号 · 优先级（P0/P1/P2）· 痛点/目标 · 范围（仅 Fork / 可反哺上游 PR）· 验收标准**。
