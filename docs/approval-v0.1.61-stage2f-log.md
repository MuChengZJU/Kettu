# 阶段 2f · agent-host 两个环境前置条件

2e 完成时分支已从 2d 的 `2516ed819` 前进到 `76d212aa0`。在同一宿主分别运行两个原始文件，结果如下。各列为通过 / 失败，所有运行均为零跳过。

| 版本与条件 | plugin-runtime/network.test.ts | proxy-fetch.test.ts |
| --- | ---: | ---: |
| v0.1.61（46b2dd2df），宿主 | 24 / 1 | 12 / 1 |
| 2516ed819，宿主 | 24 / 1 | 12 / 1 |
| 76d212aa0，宿主 | 24 / 1 | 12 / 1 |
| v0.1.61，隔离回环 | 25 / 0 | 13 / 0 |
| 76d212aa0，隔离回环 | 25 / 0 | 13 / 0 |

基线为 /tmp/kettu-base-0161 的 detached worktree，先执行 `pnpm install --frozen-lockfile`。指定的 2d 提交用 git archive 导出到临时目录，复用 2e 工作树的已安装依赖，两提交间的 package.json、pnpm-lock.yaml 和 pnpm-workspace.yaml 相同。对 tag 与两个提交分别以 git diff 核对 plugin-runtime/、proxy-fetch.ts 和 proxy-fetch.test.ts，此范围只有 plugin-runtime/channels.ts 有差异。

## 逐例定性

- **环境前置条件一** · network.test.ts 的 “blocks undeclared domains, literal loopback/private IPs, and local/internal hosts in proxy mode”。三版都在直接调用 transport 的 app.localhost 断言处得到 “Could not reach app.localhost (Client…”；原断言要求 “this computer or a private network”。宿主 `getent hosts app.localhost` 输出 `198.18.2.194    app.localhost`。/etc/hosts 无该名称，按变量名忽略大小写检查，环境中无 *_proxy 变量。用例自己提供 HTTPS_PROXY，但回环名称走直连。本例要求系统解析器对 app.localhost 返回回环地址。
- **环境前置条件二** · proxy-fetch.test.ts 的 “fails with the reason when the proxy cannot be reached or refuses the tunnel”。三版均在原有 5000 ms 限制内未完成。第一条 await 要求连接 127.0.0.1:9 时得到 ECONNREFUSED，随后才创建本地拒绝 CONNECT 的代理。宿主上 ss -lnt 看不到 9 端口监听，独立 Node TCP 探针等待 5507 ms 仍无 connect 或 error。隔离回环立即返回 ECONNREFUSED，原用例完整通过，包含后半段隧道拒绝检查。此项前置条件是及时拒连，与外部域名解析无关。
- 宿主 curl 访问 https://github.com 的首次 8 秒探测超时，20 秒上限重试得到 HTTP 200。该探测仅记录外网现场。

## 安全影响

IANA 将 198.18.0.0/15 登记为 Benchmarking，Globally Reachable 为 False。宿主解析结果符合代理 fake-IP 的表现，单凭解析结果无法确定代理产品或最终转发地址。[IANA IPv4 专用地址登记表](https://www.iana.org/assignments/iana-ipv4-special-registry/iana-ipv4-special-registry.xhtml)

network.ts 的 PRIVATE 明确为了兼容 fake-IP 而排除此段，已有单测把 198.18.0.12 列为允许地址。publicLookup 只过滤实际解析得到的地址，因而会放行 198.18.2.194；它无法检查 fake-IP 后面的最终地址。这对底层直连传输有实际影响：本次到达连接阶段并返回传输错误，失去了预期的私网拒绝。普通插件声明域名请求还会在传输前调用 isPublicHost 拒绝 .localhost 等保留名称。本次没有证据表明普通插件经该入口成功访问了内网。

## 复验

在依赖已安装的待验版本根目录运行。宿主直接运行下面的 pnpm 命令。隔离验证需要可创建用户及网络命名空间的 Linux，临时 hosts 副本只绑定在私有挂载命名空间内。仅启用该命名空间自己的回环设备。测试命令、断言及超时两组相同。

```bash
evidence=$(mktemp -d)
cp /etc/hosts "$evidence/hosts"
echo '127.0.0.1 app.localhost' >> "$evidence/hosts"
unshare --user --map-root-user --net --mount --propagation private bash -eu -c '
  ip link set lo up
  mount --bind "$1/hosts" /etc/hosts
  getent hosts app.localhost
  pnpm exec vitest run src/agent-host/plugin-runtime/network.test.ts src/agent-host/proxy-fetch.test.ts --maxWorkers=2
' bash "$evidence"
```

阶段 3 可采用按完整用例名和错误特征匹配的宿主门槛：其余全部通过、零跳过；只有在对应环境前置条件缺失且错误相符时，才接受上述例外，最多两例。隔离环境下这两份文件仍须 38/38。2e 全量日志为 3816 通过、2 失败；本阶段实跑范围为上述两份文件。
