# Kettu DIY 网页端极简开关指南

> 适用环境：WSL 本机 `kettu` 已指向 `0.1.61-diy`（`/home/qcy/.local/bin/kettu`），直连端口 `50915`。

## 1. 打开网页端

在 WSL 终端执行：

```bash
kettu direct web on
```

然后在 Mac 浏览器访问（优先走 Tailscale 加密网络）：

- **Tailscale（推荐）**：`http://100.101.164.126:50915`
- **同一局域网备选**：`http://192.168.31.157:50915`

## 2. 首次浏览器配对（若提示未配对）

在 WSL 终端执行：

```bash
kettu pair --link
```

按终端输出的配对码 / 链接在浏览器完成授权即可（Mac 桌面端已配对，但浏览器算独立 `web` 设备）。

## 3. 配置统一审批

在网页端进入：

**设置 → 智能体 → 「统一审批拦截器」**（英文界面：`Settings › Agents › Unified approval interceptor`）

修改后点击保存即**热更新生效**，不需要重启 `kettu`。

## 4. 配完立即关闭

网页客户端走明文 HTTP，配完后在 WSL 终端关掉：

```bash
kettu direct web off
```

## 常用排查命令（按需）

```bash
kettu direct               # 查看 web 开关状态、端口与可用 IP
kettu devices              # 查看已配对设备
kettu devices remove <id>  # 移除不再保留的浏览器设备
```
