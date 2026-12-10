# 上游版本跟进与发布 SOP

本手册沉淀自 `v0.1.59 → v0.1.60 → v0.1.61` 迁移实操，用于规范后续跟进上游 Kettu 新版本的全流程。

## 一、版本迁移五步法

1. **拉取上游并做冲突预演（只读）**
   - `git fetch upstream --tags`
   - 在独立临时 worktree 从目标 tag `vX.Y.Z` 逐一试拣当前在役定制（F-01 至 F-06），判定哪些已被上游吸收、哪些可干净重放、哪些需重写合并。
2. **正向移植到新分支 `diy-vX.Y.Z`**
   - 先重放 5 个独立小定制，再按「契约与纯核心 → 配置与密钥 → 宿主与适配器唯一入口 → Bot 与跨端直审 → 设置界面」分步接入统一审批引擎。
   - 统一审批核心红线：受管普通工具的最终 `allow / deny / ask` 必须收口到 `Sessions.askPermission` 单一入口（一次 `ApprovalEngine.evaluate`、至多一个 `pending`、一次协议答复）。
3. **质量门槛与四组审批回归**
   - 必跑：`pnpm format:check`、`pnpm lint`、`pnpm typecheck`、`pnpm test:unit`、`pnpm test:integration`、`pnpm build`。
   - 审批引擎四组专项回归（L3 红线 / L1 白名单持久 / shadow 审计结算 / Bot 跨端直审）参考 [`archive/v0.1.61/approval-v0.1.61-migration-plan.md`](./archive/v0.1.61/approval-v0.1.61-migration-plan.md) 第 5 节。
4. **打包产物与版本号校验**
   - **硬坑提醒**：Kettu 产物版本号在构建期内联自 `package.json`。打包前务必确认 `package.json` 的 `version` 已置为目标版本，否则 `bin/kettu --version` 会输出 `0.0.0`。
   - 产出目录统一放入 `/home/qcy/Kettu/releases/release-X.Y.Z-diy/`，官方锚点保留在 `/home/qcy/Kettu/releases/official-X.Y.Z-anchor/`。
5. **隔离真机验证后再切换生产**
   - 使用临时隔离数据根（`KETTU_DAEMON_DATA`）和冲突外端口（`KETTU_DIRECT_PORT`）启动 `./bin/kettu run`，验证 `--version`、`status`、`kettu direct web on|off` HTTP 200 及网页端连接，**全程不触碰生产 daemon**。
   - 验证通过后再更新 `/home/qcy/Kettu/ops/` 中的切换与回滚脚本并执行切换。

## 二、运维脚本与部署注意事项

- **脚本位置**：`/home/qcy/Kettu/ops/`
  - `switch-to-diy-0.1.61.sh`：将 systemd `kettu.service` 与 `~/.local/bin/kettu` 原子切换到 `0.1.61-diy` 并备份官方 unit。
  - `rollback-to-official-0.1.61.sh`：一键回滚至官方 `0.1.61`。
  - `apply-approval-noise.sh` + `approval-noise.mjs`：给 `settings.json` 追加审批降噪白名单前缀（自动备份）。
- **版本正则检查**：升级新版本复制/修改切换脚本时，务必同步更新 `release=`、`official=`、`diy=`、`backup=`、`official_path_re` 与 `diy_path_re`，并用 `bash -n` 校验。
- **官方安装器风险**：官方 `install.sh` 会清理 `~/.local/share/kettu/versions/` 中除目标版本和当前 launcher 外的旧目录；切换 `diy` 后不要直接跑官方更新器覆盖。
- **开发沙盒隔离**：日常开发调试使用 `/home/qcy/Kettu/.dev-instance/`（或 `MyFork/.dev-sandbox/`），绝不直接连生产 `~/.local/share/kettu`。
