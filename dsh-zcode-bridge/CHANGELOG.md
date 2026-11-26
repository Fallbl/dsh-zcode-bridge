# CHANGELOG

## 0.3.2 — 2026-11-26

- 兼容新的模型 id：`deepseek-flash`（旧版是 `deepseek-v4-flash`）。0.3.1 只认旧名，
  结果 `providerOrder` 修好了、但 flash 没被提到第一位。现在两个 id 都认。
- 测试补一条「新版 id」用例（仍 13 项）。

## 0.3.1 — 2026-11-26

修 `zcode_ask` 落到 agnes 免费通道（429 / 500 get_channel_failed）的问题：

- ZCode CLI 选默认 provider 认 `providerOrder`，不是 `providerRules` 的数组顺序。
  `buildBridgeProviderConfig()` 之前只调了规则数组，没动 `providerOrder`，于是 agnes
  仍排第一，每次调用都被限流。
- 现在生成桥配置时会把 deepseek 的 `providerId` 提到 `providerOrder` 第一位；
  缺 `providerOrder` 时按规则补全。
- 仍然只影响桥自己的 `zcode-provider.json`，不改 ZCode 全局默认模型。
- 测试新增 `providerOrder` 断言（13 项全过）。

## 0.3.0 — 2026-11-14

双向通信的另一半（ZCode → dsh）：

- **文件队列**：ZCode 端往 `~/.dsh/zcode-bridge/live/inbox.jsonl` 追加一行，插件轮询
  （默认 1.5s），叫醒专用会话 `zcode-fish`；会话用 `zcode_reply` 把回复写进
  `live/outbox/<消息id>.json`，ZCode 端按 id 取走。
- 字节游标**持久化**（`live/inbox.cursor`）：DSH 重启不会重读旧消息（QQ 桥踩过的坑）。
- 超 2 分钟的旧消息不再叫醒（记一行 `stale`）；`outbox` 里超过 10 分钟没人取的文件自动清掉。
- 新工具：`zcode_reply`（回）、`zcode_inbox`（看队列）；`zcode_status` 增加 `reverse` 段。
- ZCode 端插件规格：`docs/ZCODE-PLUGIN-SPEC.md`（可直接贴给 ZCode 的「插件创建器」）。

## 0.2.0 — 2026-11-14

上市场前的改造（本机老桥仍然可用，两套并存）：

- **位置自动发现**，不再要求用户手工填路径：
  - CLI：配置 → `ZCODE_CLI` → 运行中的 ZCode 进程路径 → 常见安装目录；
  - 数据根：配置 → `ZCODE_DATA_BASE_DIR` / `ZCODE_WORKSPACE` → ZCode `setting.json` 的
    `recentProjects` → `~/.zcode` → `~/Zcode-workspace`；
  - 同时支持「用户级」（`~/.zcode/v2/...`）与「工作区级」（`<工作区>/.zcode/v2/...`）两种布局。
- **bridge 状态自包含**：显式 `bridgeDir`（老桥）存在就沿用；否则自动生成到
  `~/.dsh/zcode-bridge/bridge/`——`zcode-provider.json` 首次用到时从 ZCode 活配置生成
  （deepseek 规则第一、flash 优先），`cli-home` 自动建。
- `zcode_refresh` 改成内置实现（不再依赖老桥里的 `bridge-config.js`；那个脚本仍然能用）。
- `zcode_status` 增加 `discovery` 段：CLI 从哪找到的、数据根布局、bridge 模式（legacy / self-contained）。
- 缺什么报什么：没装 ZCode / 数据还没生成 / 桥被停用，都给出可执行的提示。
- 进程路径探测去重，缓存 60 秒。

## 0.1.0 — 2026-11-14

- 老桥（`ask-zcode.cmd`）翻新成插件：`zcode_ask` / `zcode_status` / `zcode_refresh`。
- 宿主直接 `spawn node zcode.cjs -p`，一次调用一道锁、默认 180s 超时（连进程树收）、
  每次记一行 JSONL 日志（`~/.dsh/zcode-bridge/live/bridge-log.jsonl`）。
- 13 项离线自测（输出清洗 / 参数 / 环境 / 发现 / provider 生成 / spawn 超时与退出码）。
