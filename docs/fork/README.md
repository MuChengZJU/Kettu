# MyFork 项目管理与文档入口

`MyFork` 是基于 [KettuAI/Kettu](https://github.com/KettuAI/Kettu) 的个人定制发行分支（`origin`: `MuChengZJU/Kettu`）。本目录 `docs/fork/` 是 Fork 需求、路线决策与上游同步规范的**单一真相源**，供所有开发与 PM 会话直接查阅。

> **PR 边界约定**：`docs/fork/` 仅随个人 `diy*` 主线维护；向 `upstream` 提 PR 的 `pr/*` 分支**严禁**包含本目录。

## 文档导航

| 文档                                                                                       | 用途                                                        |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| [`REQUIREMENTS.md`](./REQUIREMENTS.md)                                                     | 需求总表：已上线定制、下一轮 P0–P2 待办、远期候选与 PR 归属 |
| [`UPSTREAM-SYNC.md`](./UPSTREAM-SYNC.md)                                                   | 跟进上游新版本的标准 SOP、四组审批回归与打包切换清单        |
| [`decisions/v0.1.61-post-release-handoff.md`](./decisions/v0.1.61-post-release-handoff.md) | `v0.1.61-diy` 上线实测审计证据与下轮改造交接单              |
| [`decisions/web-client-quick-guide.md`](./decisions/web-client-quick-guide.md)             | 网页端审批开关与配置速查                                    |
| [`archive/v0.1.61/`](./archive/v0.1.61/)                                                   | `v0.1.61` 迁移施工方案、冲突预演及阶段 2a–4 验收日志        |

## 本地目录结构（`/home/qcy/Kettu/`）

```text
/home/qcy/Kettu/
├── MyFork/                 # 唯一主开发仓（当前分支 diy-v0.1.61）
├── MyFork-worktrees/       # 仅放进行中的临时任务 worktree，合入即删
├── ops/                    # 运维与切换脚本（switch-to-diy / rollback / approval-noise）
├── releases/               # 构建产物与官方锚点（official-0.1.61-anchor / release-0.1.61-diy）
├── .dev-instance/          # 隔离开发沙盒（独立数据根与端口，不触碰生产 daemon）
└── Bot/                    # 早期 Bot 对比笔记（历史参考）
```

## 分支与版本约定

- **当前在用基线**：`diy-v0.1.61`（基于上游 `v0.1.61` `46b2dd2df`），已打包部署到 `~/.local/share/kettu/versions/0.1.61-diy`。
- **版本锚点**：每次完成大版本迁移后，主工作区切到最新 `diy-vX.Y.Z`（或滚动 `diy`）并推送 `origin`，历史版本以 tag 归档，及时清理一次性 `kettu/*`、`bench/*` 与临时 worktree。
- **特性开发**：新需求从当前主力分支切短期分支（如 `feat/<slug>` / `fix/<slug>`），合入后删除 worktree。
- **上游反哺**：准备向上游提 PR 的通用修复单独维护在 `pr/*` 分支，只包含纯净代码与必要核心测试。
