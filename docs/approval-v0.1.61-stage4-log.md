# 阶段 4 · 隔离真机验证打包产物与切换脚本预演

本阶段只做验证，不做任何生产切换。产物 `release-0.1.61-diy`（阶段 3 组装，对应提交 `f9fdd1545`）以隔离数据根与冲突外端口启动，生产 daemon 全程未重启、未改 systemd、未写 `~/.local/share/kettu/versions`、未执行真实切换脚本、未触碰 `.dev-instance`。

> **前提**：脚本 fixture 演练是在 `/home/qcy/Kettu/` 下 `switch-to-diy-0.1.61.sh` 与 `rollback-to-official-0.1.61.sh` 修好 4.1 那两行正则（`0.1.60` → `0.1.61`）之后完成的；两脚本最终 `bash -n` 均通过（见 4.1）。

| 项                 | 值                                                                       |
| ------------------ | ------------------------------------------------------------------------ |
| 隔离数据根         | `/home/qcy/Kettu/.verify-0.1.61/data`（验证后已按要求删除）              |
| 隔离端口           | `14667`                                                                  |
| 生产 daemon 主进程 | `1179566`（启动于 11:10:22，验证前后一致）                               |
| 生产实际监听       | `*:50915`（`settings.remote.direct.port`）；`14567`/`15173` 全程无人监听 |

## 1 · 产物隔离启动

### 1.1 与任务示例的三处差异（先纠正，再实测）

| 示例写法               | 实际                                                               | 证据                                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `bin/kettu daemon run` | `bin/kettu run`（`main.cjs run`）                                  | `kettu: Unknown command 'daemon'. Run kettu --help for usage.`；`kettu --help` 只有 `run`                                                  |
| `KETTU_WEB_PORT=15273` | 0.1.61 没有 web 端口这个概念                                       | `rg -n 'KETTU_WEB_PORT' src tools` 无命中（`WEB_BIND`、`webPort` 同样无命中）；`src/remote-host/web.ts:1-4` 说明网页与通道都挂在直连端口上 |
| 两个端口各自 200       | 一个端口：`direct web on` 后为明文 HTTP，`off` 时只接受 Noise 握手 | 见 1.3                                                                                                                                     |

因此本阶段端口只有 `14667`，网页开关用 `kettu direct web on|off`。

### 1.2 启动

```sh
cd /home/qcy/Kettu
KETTU_DAEMON_DATA=/home/qcy/Kettu/.verify-0.1.61/data KETTU_DIRECT_PORT=14667 \
  nohup ./release-0.1.61-diy/bin/kettu run > /home/qcy/Kettu/.verify-0.1.61/logs/daemon.log 2>&1 &
```

```text
$ ./release-0.1.61-diy/bin/kettu --version
0.1.61
$ ./release-0.1.61-diy/bin/kettu status
Kettu daemon 0.1.61 is running in the foreground (pid 1479322)
Data folder:        /home/qcy/Kettu/.verify-0.1.61/data
Private key:        in a file only you can read, /home/qcy/Kettu/.verify-0.1.61/data/remote/identity.json
Agent host:         ready (pid 1479336)
Terminal host:      not started
Remote host:        ready (pid 1479472)
Direct connections: listening on port 14667 at 100.101.164.126:14667, ...
Kettu relay:        not signed in
Account:            not signed in
```

监听为 `*:14667`：`DirectListener` 只在 `options.host` 有值时限制地址（`src/remote-host/direct.ts:144-150`），0.1.61 没有暴露绑定主机的环境变量，因此隔离实例短暂监听全网卡。它没有配对设备、没有账号、没有会话，网页默认关闭，风险只存在于本机验证窗口内；验证结束即停止进程。

### 1.3 端口实测

| 状态                      | 命令                                   | 结果                                                                           |
| ------------------------- | -------------------------------------- | ------------------------------------------------------------------------------ |
| 默认（`web: false`）      | `curl -sS -m5 http://127.0.0.1:14667/` | `curl: (52) Empty reply from server`，`http_code=000`（等待 Noise 握手）       |
| `kettu direct web on` 后  | 同上                                   | `HTTP/1.1 200 OK`，`http_code=200`，1748 字节，`<title>Kettu`，CSP/COOP 头齐全 |
| `kettu direct web off` 后 | 同上                                   | 回到 `http_code=000`                                                           |

隔离实例的 `settings.json` 同步为 `remote.direct = {"enabled": true, "web": true/false, "port": 14667}`，证明写入落在隔离数据根。

### 1.4 日志

`data/logs/daemon.log` 全程只有 5 行，无一条审批或设置相关诊断：

```text
Kettu daemon 0.1.61 running (pid 1479322), data in ~/Kettu/.verify-0.1.61/data
Ready (pid 1479336)            # agent-host
Ready (pid 1479472)            # remote-host
Stopped with code 0 / Stopped  # 13:52 重启
Kettu daemon 0.1.61 running (pid 1480603), ...   # 重启后
```

## 2 · 生产目录零改动

方法：启动隔离实例前后各取一次 `/home/qcy/.local/share/kettu` 全树 `stat`（`路径 大小 mtime inode`）快照，`versions` 另取一份；另核对 unit 文件、launcher 符号链接、生产进程表与 `systemctl --user show`。

| 核对项                 | 前后是否一致 | 证据                                                                                                                                                                        |
| ---------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `versions/` 全树       | 一致         | 8038 项快照的 sha256 均为 `147055d1f5b9…`                                                                                                                                   |
| `settings.json`        | 一致         | 7382 B、mtime `1796874297`、inode `938079` 三项相同                                                                                                                         |
| `kettu.service`        | 一致         | 507 B，mtime `2026-12-10 11:07:42.312`；`ExecStart` 仍指向 `versions/0.1.61`；无 `kettu.service.bak-0.1.61`                                                                 |
| `~/.local/bin/kettu`   | 一致         | 仍 → `versions/0.1.61/bin/kettu`，mtime `11:07:43`                                                                                                                          |
| 生产进程               | 一致         | `main.cjs run` 1179566、`agent-host` 1179580、`remote-host` 1179631、`terminal-host` 1207488，PID 与 `lstart` 全同；`MainPID=1179566`、`ActiveEnterTimestamp` 仍为 11:07:42 |
| `approval-audit/`      | 前后都不存在 | 生产从未产生审批审计目录                                                                                                                                                    |
| `state/`、`logs/` 以外 | 见下方归因   | 只有三处生产自身的运行期写入                                                                                                                                                |

差异归因（不是我方写入）：隔离 daemon 停止后这些文件仍在变化，说明写者是生产 daemon 自己。

| 文件                             | 变化                                         | 归因                                                                                                                                 |
| -------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `remote/relay-stats.json`        | 11756 B → 11847 B，inode `486694` → `486620` | 生产 relay 心跳；隔离实例停止 50 s 后再次变化（mtime `1796882120` → `1796882168`，inode → `1545107`，sha `c761c403…` → `718dc500…`） |
| `remote/activity.json`           | 43398 B → 43628 B                            | 生产端设备的在线活动流水                                                                                                             |
| `bots/bot-0682165f8353/bot.json` | 2273 B → 2255 B                              | 本 Bot 在真实 daemon 上的运行状态（本会话就挂在生产 daemon 上）                                                                      |
| `state/`                         | 多个 db/wal 与 json                          | 生产会话库与运行态                                                                                                                   |

隔离实例自身的 `identity.json`、`device-key.json`、`control.sock`、`state/threads.db` 等全部生成在 `.verify-0.1.61/data` 下，未出现交叉。

清理：`kill -TERM 1480603` 后 `14667` 立即释放、无残留子进程；`rm -rf /home/qcy/Kettu/.verify-0.1.61` 已执行，目录确认不存在。

## 3 · 审批配置落盘环回

写入口径：用阶段 3 构建的同一提交 `f9fdd1545` 的 `SettingsStore.update`（`src/main/settings.ts:241`，即渲染层设置注入 `settings-call` 走的那一条），数据根指向隔离实例；随后用**产物 daemon** 重启加载，再用第二个全新 `SettingsStore` 进程读回。0.1.61 的 CLI 没有通用设置子命令，`kettu mcp` 也不暴露设置工具（`rg 'get_settings|set_settings' src` 无命中），所以写路径只能走设置存储本身。

写入的一条规则与开关：

```json
{
  "rules": { "allow": ["MCP(agy-fast/*)"], "deny": ["Command(rm -rf /)"], "ask": ["cmd:git push"] },
  "forceManualAll": true,
  "trustedMcpServers": ["agy-fast", "stage4-verify"],
  "allowedCommandPrefixes": ["git status"],
  "forceAskPatterns": ["git commit"],
  "explanationTemplate": "stage4 {reason}"
}
```

| 步骤                 | 结果                                                                                                                                                                                    |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 写前 `settings.json` | 6459 B，sha256 `55160b40…`，`rules` 全空                                                                                                                                                |
| 写入                 | `SettingsStore.update` 接受，返回的 `approval` 与提交值逐字段一致                                                                                                                       |
| 产物 daemon 重启     | 干净停机再起（pid 1480603），日志无审批告警                                                                                                                                             |
| 重启后磁盘           | 6642 B，sha256 `7005293e…`；文件变大是 daemon 启动自行补写其字段，`approval` 段完整                                                                                                     |
| 全新进程读回         | 8 个字段与写入值逐一相同（`rules`、`forceManualAll`、`enabled`、`smart`、`managedHarnesses`、`trustedMcpServers`、`allowedCommandPrefixes`、`forceAskPatterns`、`explanationTemplate`） |

审计落盘：

- 静态：产物 `daemon/agent-host.cjs` 内即 `new ApprovalAuditLog({ dirPath: path.join(options.userDataPath, "approval-audit") })`，路径由数据根派生，隔离实例的数据根就是 `.verify-0.1.61/data`。
- 运行：以同一提交的 `ApprovalAuditLog` 在该目录追加一条（`stage: auto_denied`、`ruleId: deny:Command(rm -rf /)`、`redlineCode: DESTRUCTIVE_GIT_OR_FORCE_PUSH`），生成 `…/data/approval-audit/audit.jsonl`，1 行 597 字节；生产 `approval-audit/` 仍不存在。
- **验证范围声明**：产物 daemon 只在真正发生受管审批时写审计，需要真实会话与 harness；本轮未跑真实 agent 会话，因此审计写入用的是同提交的源码模块，路径派生规则用产物 bundle 原文核对。此两点合起来覆盖“审计落在隔离数据根而非生产目录”，但不等于“产物内审计追加已端到端跑通”。

## 4 · 切换/回滚脚本预演

### 4.1 首轮发现：两个 0.1.61 脚本里的正则仍是 0.1.60

`switch-to-diy-0.1.61.sh:13-14` 与 `rollback-to-official-0.1.61.sh:11-12` 的 `official_path_re`/`diy_path_re` 沿用 0.1.60 装配轮的值，用真实 0.1.61 布局直接执行即失败：

```text
$ bash switch-to-diy-0.1.61.sh
ExecStart does not reference either expected release: …/kettu.service
exit=1
```

失败是安全的：unit 字节未变、无残留 `.tmp.*`/`.kettu.tmp.*`、未调用 `systemctl`、未创建 `versions/0.1.61-diy`。

修复（两个脚本各两行，已就地改 `/home/qcy/Kettu/` 下文件，未改任何真实安装路径）：

```diff
-official_path_re='/home/qcy/\.local/share/kettu/versions/0\.1\.60/'
-diy_path_re='/home/qcy/\.local/share/kettu/versions/0\.1\.60-diy/'
+official_path_re='/home/qcy/\.local/share/kettu/versions/0\.1\.61/'
+diy_path_re='/home/qcy/\.local/share/kettu/versions/0\.1\.61-diy/'
```

脚本本身仅 3637/1924 字节，其余逻辑未动，`bash -n` 通过。

### 4.2 fixture 布局

`/tmp/k3stage4fx`：假 HOME，假 `versions/0.1.61`（`bin/kettu`、`node/bin/node`、`daemon/main.cjs`）与假 `versions/0.1.61-diy`，假 release 树 `home/Kettu/release-0.1.61-diy`，假 `~/.local/bin/kettu` 符号链接，假 `systemctl`（记录 `--user daemon-reload`/`restart kettu.service`/`is-active` 并回 `active`）与假 `sleep`。unit 取**真实 unit 文件**并把 `/home/qcy` 换成 fixture 路径；两个脚本同样 `sed` 换路径后执行。全程未执行任何真实路径上的脚本。

### 4.3 逐项结果（23/23 通过）

| 组                                              | 断言                                                                                                                                                                                                                                                                       | 结果    |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| A 首次 switch（`diy` 不存在，走 `mv -T`）       | 退出 0；unit 两处 `ExecStart` 均指向 `0.1.61-diy`、无一处官方路径；launcher → diy；备份 `kettu.service.bak-0.1.61` 与原始 unit 字节一致（sha `c1126507…`）；`versions/0.1.61-diy` 内容正确；`systemctl` 恰好 3 次调用（reload、restart、is-active）；脚本末行打印 `0.1.61` | PASS ×8 |
| B 重复执行（`diy` 已存在，走 `renameat2` 交换） | 退出 0；unit 与首次结果字节相同；备份仍是原始 unit（未被 diy 版覆盖）；无 `.tmp.*`/`.kettu.tmp.*`/`0.1.61-diy.tmp.*` 残留                                                                                                                                                  | PASS ×4 |
| C rollback（备份存在）                          | 退出 0；unit 与原始 unit 字节一致（sha `c1126507…`）；launcher → 官方 0.1.61；备份保留；`0.1.61-diy` 目录保留（回滚不删 diy，便于再切）                                                                                                                                    | PASS ×4 |
| D rollback（备份缺失）                          | 先 switch 成功，`rm` 掉备份后 rollback 仍退出 0；unit 回到原始字节；launcher → 官方                                                                                                                                                                                        | PASS ×4 |
| E 真实路径                                      | 演练前后真实 `kettu.service` sha、`~/.local/bin/kettu` 指向、`versions` 列表与演练前快照一致                                                                                                                                                                               | PASS ×3 |

### 4.4 真实环境的预置条件（只读核对）

| 条件                                             | 实测                                                                                                       |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `realpath -e versions == versions`（脚本硬校验） | `/home/qcy/.local/share/kettu/versions`，无符号链接，通过                                                  |
| `flock -x` 能锁 unit 目录                        | 对真实 `/home/qcy/.config/systemd/user` 取排他锁成功并释放（未写入）                                       |
| `versions`、unit 目录、`bin` 同一文件系统        | 均在 `/home`（同一挂载）                                                                                   |
| `python3` 且 `renameat2` 可用                    | `hasattr(CDLL(None), 'renameat2')` = True；fixture 已实跑交换分支                                          |
| 磁盘余量                                         | `/` 886 G 可用；release 234 M                                                                              |
| 现状                                             | `versions/` 只有 `0.1.53`、`0.1.61`；无 `0.1.61-diy`；无 `.bak-0.1.61`；unit 与 launcher 均指向官方 0.1.61 |

## 5 · 上线步骤清单（用户手工执行）

### 0 · 前置确认

```sh
readlink ~/.local/bin/kettu                       # 期望 …/versions/0.1.61/bin/kettu
grep '^ExecStart' ~/.config/systemd/user/kettu.service   # 期望两处 0.1.61
~/.local/bin/kettu --version                      # 期望 0.1.61
~/.local/bin/kettu status                         # 期望 running，记下 pid
ls ~/.local/share/kettu/versions                  # 期望只有 0.1.53、0.1.61
```

`systemctl --user restart` 会按 `KillMode=mixed` 停掉 daemon 及其所有宿主：**运行中的终端、后台 cgroup 进程、所有进行中的会话（包括本会话）都会断开**。请在一台普通 WSL 终端里执行，不要在 Kettu 会话内部执行。

### 1 · 先关闭自动更新（强烈建议，切换前或紧接切换后立刻做）

Kettu › 设置 › 关于 › `Automatic updates` 选 `Off: check only when I ask`（即 `settings.json` 的 `updates.automatic: "off"`；本机当前是 `"download"`）。之后不要再执行 `kettu update`，也不要手动跑官方 `install.sh`。

理由（已实测官方 0.1.61 的 `install.sh`，非推测）：其 `activate()` 只保留“新装目标版本 + 启动器当前指向的版本”，其余目录直接 `rm -rf`：

```sh
# https://github.com/KettuAI/Kettu/releases/download/v0.1.61/install.sh:259-267
if [ -n "$previous" ] && [ "$previous" != "$target" ]; then
  for dir in "$versions"/*; do
    case $dir in "$target" | "$previous") ;; *) if [ -d "$dir" ]; then rm -rf "$dir"; fi ;; esac
  done
fi
```

切换后启动器指向 `0.1.61-diy`，所以一次更新会保留新版本与 `0.1.61-diy`、删掉 `versions/0.1.61`；同时它会把 unit 的 `ExecStart` 改指新版本，回滚脚本那条 0.1.61 正则也随之失配。`/home/qcy/Kettu/official-0.1.61-anchor`（234 M，本阶段再次 `diff -r` 与官方 `versions/0.1.61` 完全一致、无输出）是唯一的回滚锚点。

### 2 · 执行切换

```sh
/home/qcy/Kettu/switch-to-diy-0.1.61.sh
```

预期输出（顺序固定）：

```text
active
0.1.61
```

退出码 0。它做的事：新建 `versions/0.1.61-diy`（release 整树 `cp -a`）、unit 的两处 `0.1.61` 路径改成 `0.1.61-diy`、`~/.local/bin/kettu` 改指 diy、首次运行时把当前 unit 原样另存为 `~/.config/systemd/user/kettu.service.bak-0.1.61`、`systemctl --user daemon-reload` + `restart kettu.service`。

### 3 · 切换后核对

```sh
grep -o '0.1.61-diy/' ~/.config/systemd/user/kettu.service | wc -l   # 期望 2
readlink ~/.local/bin/kettu                                          # 期望 …/0.1.61-diy/bin/kettu
~/.local/bin/kettu --version                                         # 期望 0.1.61
~/.local/bin/kettu status                                            # 期望 running，agent/remote host ready
sha256sum ~/.config/systemd/user/kettu.service.bak-0.1.61            # 备份仍在
systemctl --user is-active kettu.service                             # active
```

再开一个会话做一次受管工具调用，确认审批卡出现、`~/.local/share/kettu/approval-audit/audit.jsonl` 出现（本阶段只证明了隔离根下的写法，未在生产上触发过真实审批）。

### 4 · 失败与回滚

```sh
/home/qcy/Kettu/rollback-to-official-0.1.61.sh
```

预期同样输出 `active` 与 `0.1.61`，退出码 0；unit 回到原始字节，launcher 回到官方。备份存在时直接用备份，缺失时按正则从 diy 改回官方（两种情况本阶段都演练过）。`versions/0.1.61-diy` 与备份不会被删除，可再次 switch。

若 `versions/0.1.61` 已被官方更新清掉（脚本会以 `Official release is missing` 拒绝执行）：

```sh
cp -a /home/qcy/Kettu/official-0.1.61-anchor /home/qcy/.local/share/kettu/versions/0.1.61
/home/qcy/Kettu/rollback-to-official-0.1.61.sh
```

### 5 · 不要做的事

- 不要在 diy 上执行 `kettu update` 或官方 `install.sh`；需要离开 diy 时只用回滚脚本。
- 不要删 `official-0.1.61-anchor`，直到 diy 退役。
- 不要手工改 `versions/` 下的目录名：脚本的正则按 `0.1.61` 与 `0.1.61-diy` 精确匹配。

## 6 · 结论

**可以。** `/home/qcy/Kettu/switch-to-diy-0.1.61.sh` 在修掉那两行 0.1.60 正则后，已在真实 0.1.61 布局的 fixture 上跑通四个分支（首次切换、重复执行幂等、有备份回滚、无备份回滚），23/23 断言通过，真实 unit/launcher/versions 在演练中零字节变化；产物本身在隔离实例上给出 `--version 0.1.61`、`14667` 上 HTTP 200，生产目录与生产 daemon 进程零改动。

执行前请确认三件事：会话被打断（在普通 WSL 终端里跑）、先关掉自动更新、`official-0.1.61-anchor` 不被删除。

## 附录 · 临时验证脚手架

`SettingsStore` 环回与审计写入用的临时 vitest 文件（跑完即删，工作树 `git status` 干净）：

```ts
const store = await SettingsStore.load(process.env.STAGE4_DATA!)
store.update({ approval: { rules: { allow: ['MCP(agy-fast/*)'], deny: ['Command(rm -rf /)'], ask: ['cmd:git push'] }, forceManualAll: true, ... } })
await store.flush()
// 另一进程：await SettingsStore.load(sameRoot).get().approval 与写入值逐字段比对
const audit = new ApprovalAuditLog({ dirPath: path.join(data, 'approval-audit') })
await audit.record({ requestId: 'stage4-req', stage: 'auto_denied', redlineCode: 'DESTRUCTIVE_GIT_OR_FORCE_PUSH', ... })
```

fixture 与演练脚本在 `/tmp/k3stage4fx-build.sh`、`/tmp/k3stage4fx-drill.sh`（本阶段临时文件，形状见 4.2）。
