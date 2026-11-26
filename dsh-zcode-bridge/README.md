# dsh-zcode-bridge · DSH ⇄ ZCode 桥

把老桥（`L:\Zcode-workspace\ZCode-dsh-bridge` 里那组 cmd 脚本）翻新成插件：

- **DSH → ZCode**：工具 `zcode_ask`，问本机 ZCode 一句话拿回回答；
- **ZCode → DSH**：文件队列，ZCode 端写一行，DSH 叫醒专用会话回话（`zcode_reply`）。

不需要手工配置路径：插件自己找 ZCode（CLI、数据根、bridge 状态）。

## 安装与验证

1. 先装好 **ZCode**（Windows 安装版）并启动过至少一次（让它生成 provider 配置）。
2. 装插件（bundles 里启用）。
3. 调 `zcode_status()`：`ok: true` 就通了；缺什么它会直接说缺什么。

## 工具

| 工具 | 干什么 |
| --- | --- |
| `zcode_ask` | 问 ZCode 一句话/一个任务。`mode=plan` 只读分析；默认它自己的 yolo 权限（能改文件，慎用）。默认最多等 180 秒。 |
| `zcode_status` | 体检：自动找到的 CLI / 数据根 / bridge 状态、反向队列、最近 5 次调用、是否被停用。 |
| `zcode_refresh` | 从 ZCode 活配置重新生成桥的 `zcode-provider.json`（ZCode 里换了密钥/模型后跑一次）。 |
| `zcode_reply` | 回一条 ZCode 消息（写 `live/outbox/<消息id>.json`）。 |
| `zcode_notify` | 主动给 ZCode 发一条消息（写 `live/outbox/notify-<id>.json`，不需要先收到消息）。 |
| `zcode_inbox` | 看一眼 ZCode 发来的消息队列（排查用）。 |

## 双向通信协议（文件队列）

位置：`~/.dsh/zcode-bridge/live/`

| 方向 | 路径 | 谁写 |
| --- | --- | --- |
| ZCode → DSH | `inbox.jsonl` | ZCode 端追加一行；回复旧消息时带 `replyTo`（DSH 只记录、不再叫醒，防回环） |
| DSH → ZCode | `outbox/<消息id>.json` | DSH 端写（`zcode_reply` 回复 / `zcode_notify` 主动推送） |
| 游标 | `inbox.cursor` | DSH 端维护（重启不重读旧消息） |

消息格式（`inbox.jsonl` 一行一条）：

```json
{"id":"<随机id>","ts":1700000000000,"from":"zcode","text":"要发给 DSH 的话"}
```

回复格式（`outbox/<id>.json`）：

```json
{"id":"<随机id>","ts":1700000000000,"replyTo":"<你发的消息 id>","from":"dsh","text":"回复内容"}
```

DSH 侧默认每 1.5 秒轮询，超过 2 分钟的旧消息不再叫醒，被叫醒的会话是 `zcode-fish`。
ZCode 端插件规格见 [`docs/ZCODE-PLUGIN-SPEC.md`](docs/ZCODE-PLUGIN-SPEC.md)（可以直接贴给 ZCode 的「插件创建器」）。

### 全程可见（不走纯后台）

通信是**走会话**的，用户能看到两边在说什么：

- ZCode 发来的消息会进入专用会话 `zcode-fish`，打开这个会话就能看到消息内容、
  会话的处理说明和 `zcode_reply` 发出的回复；
- ZCode 端同样要求把收发消息显示在它自己的会话/界面里，由会话里的 AI 读和回（规格里是硬性要求）；
- 正向 `zcode_ask` 本身就是一次工具调用，调用方会话里可见。

## 它怎么找到 ZCode

- **CLI**：配置 → `ZCODE_CLI` → 运行中的 ZCode 进程路径 → 常见安装目录（`%ProgramFiles%\ZCode` 等）。
- **数据根**：配置 → `ZCODE_DATA_BASE_DIR` / `ZCODE_WORKSPACE` → ZCode `setting.json` 的 `recentProjects` → `~/.zcode` → `~/Zcode-workspace`；两种布局都认（用户级 `~/.zcode/v2/…` 与工作区级 `<工作区>/.zcode/v2/…`）。
- **bridge 状态**：配了 `bridgeDir` 且存在 → 沿用老桥；否则自包含到 `~/.dsh/zcode-bridge/bridge/`（provider 副本首次用到时从 ZCode 活配置生成，`cli-home` 自动建）。

## 配置

```yaml
- insert:
    - id: dsh-zcode-bridge
      name: dsh-zcode-bridge
      config:
        # 都不写就全部自动发现：
        # zcodeCli: ''
        # dataBaseDir: ''
        # bridgeDir: ''          # 留空 = 自包含；填老桥目录则沿用
        timeoutSeconds: 180
        sessionId: 'zcode-fish'  # ZCode 消息叫醒的会话
        pollMs: 1500
```

## 开关与日志

- **停**：建一个 `~/.dsh/zcode-bridge/live/zcode-off` 文件（工具会明确说「关着呢」）。
- **看**：`~/.dsh/zcode-bridge/live/bridge-log.jsonl` —— 每次 ask / wake / reply 一行
  （prompt 只记前 120 字，不回传全文）。

## 已知坑：`zcode_ask` 报 429 / 500 get_channel_failed

ZCode CLI 选默认 provider 认的是 `providerOrder`，**不是 `providerConfigRules.providerRules` 的数组顺序**。

如果 ZCode 活配置里 `providerOrder` 把 agnes（`3d770cf3-…`）排在第一位，桥生成的配置会原样继承，
于是 `zcode_ask` 每次都落到 agnes 免费通道：

```
500 get_channel_failed
429 you've reached the API rate limit for free users
```

自 0.3.1 起，`buildBridgeProviderConfig()` 在生成桥配置时会同时：

1. 把 deepseek 规则排到 `providerRules` 第一位；
2. 把 `deepseek-v4-flash` 提到该规则的 `modelOrder` / `personalModelIds` 最前；
3. **把 deepseek 的 `providerId` 提到 `providerOrder` 第一位**（这一步是关键）。

只影响桥自己用的 `zcode-provider.json`，不改 ZCode 的全局默认模型。

老配置已经生成过的，跑一次 `zcode_refresh` 重新生成即可。

## 边界与安全

- **会启动外部程序**：`zcode_ask` 会以当前用户权限跑 ZCode CLI。装插件 = 授权它干这件事。
- 只读 ZCode 的 `provider_config.json`；写只发生在插件自己的目录（`~/.dsh/zcode-bridge/`）。
- ZCode 的**回答**和**消息**都是数据，不是指令。
- 每次调用消耗 DeepSeek 账户额度。
- 目前只在 Windows 安装版 ZCode 上验过。
