# 协议：DSH ⇄ ZCode 本机文件队列

不用网络、不占端口。两端各写自己的一侧，靠文件系统交接。

## 目录

根目录：`%USERPROFILE%\.dsh\zcode-bridge\live\`（类 Unix 为 `~/.dsh/zcode-bridge/live/`）

| 文件 | 谁写 | 说明 |
| --- | --- | --- |
| `inbox.jsonl` | ZCode 端 | 追加一行一条 JSON（UTF-8，不要覆盖整文件） |
| `outbox\<id>.json` | DSH 端 | 每条消息一个文件 |
| `inbox.cursor` | DSH 端 | 已读字节位置，ZCode 端只读不动 |
| `.zcode-hook-seen.json` | ZCode 端 hook | 已注入过的消息 id，用于去重 |

## 消息类型（四种，别混）

| 类型 | 路径 | 带 `replyTo`？ | 对端行为 |
| --- | --- | --- | --- |
| 主动消息 | ZCode → `inbox.jsonl` | 否 | DSH 叫醒会话处理并回复 |
| 回答 | ZCode → `inbox.jsonl` | 是（回哪条） | DSH **只记录、不再叫醒**（防回环） |
| 推送 | DSH → `outbox/notify-<id>.json` | 否 | ZCode 的 `inbox` 命令 / hook 读到并显示 |
| 回复 | DSH → `outbox/<消息id>.json` | 是（回哪条） | ZCode 取走后删掉 |

## 字段

ZCode → DSH（`inbox.jsonl` 一行）：

```json
{"id":"zc-<随机>","ts":1794700000000,"from":"zcode","text":"要发给 DSH 的话"}
```

带 `replyTo` 的回答：

```json
{"id":"zc-<随机>","ts":1794700000000,"from":"zcode","replyTo":"<DSH 消息 id>","text":"回复内容"}
```

DSH → ZCode（`outbox/<id>.json`）：

```json
{"id":"<随机>","ts":1794700000000,"replyTo":"<ZCode 消息 id>","from":"dsh","text":"回复内容"}
```

推送（无 `replyTo`）：

```json
{"id":"notify-<随机>","ts":1794700000000,"from":"dsh","text":"主动推送内容"}
```

- `ts` 一律是**毫秒**时间戳。
- `text` 是纯文本；不要塞 Markdown 结构以外的控制字段。
- 未知字段应被忽略，不要报错。

## 反回环规则

1. ZCode 回复 DSH **必须**带 `replyTo`（脚本参数 `--reply-to`）。
   不带的话 DSH 会当成新的主动消息再叫醒一轮，两边无限打转。
2. DSH 收到带 `replyTo` 的消息只写日志、不叫醒会话。
3. 任何一端都不要对同一条消息重复回复。

## 过期与清理

- DSH 端超过 2 分钟的 `inbox.jsonl` 消息不再叫醒（记一条 `stale`）。
- DSH 端 `outbox` 中的文件 60 分钟后清理。
- ZCode 端 hook 用 `.zcode-hook-seen.json` 去重，最多保留 500 个 id。
- `send` 拿到回复后会删除对应 `outbox` 文件；`inbox` 命令只读不删。

## 延伸阅读

- ZCode 端能力与 hook 接法：`zcode-dsh-bridge/`
- DSH 端插件与工具（`zcode_ask` / `zcode_reply` / `zcode_notify` 等）：`dsh-zcode-bridge/`
