#!/usr/bin/env node
/**
 * dsh-bridge —— ZCode 端到 DSH 的文件队列客户端（无第三方依赖）
 *
 * 用法：
 *   node dsh-bridge.mjs send "要发给 DSH 的话" [--reply-to <消息id>] [--timeout 120]
 *   node dsh-bridge.mjs inbox [--limit 10]
 *   node dsh-bridge.mjs transcript [--limit 20]
 *   node dsh-bridge.mjs status
 *
 * 协议（与 DSH 端 dsh-zcode-bridge 插件约定）：
 *   发：追加一行 {"id","ts","from":"zcode","text"} 到 %USERPROFILE%\.dsh\zcode-bridge\live\inbox.jsonl
 *   收：轮询 outbox\<id>.json，读 text，然后删掉该文件
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'

const HOME = process.env.USERPROFILE || process.env.HOME || os.homedir()
const LIVE = path.join(HOME, '.dsh', 'zcode-bridge', 'live')
const INBOX = path.join(LIVE, 'inbox.jsonl')
const OUTBOX = path.join(LIVE, 'outbox')
// 共享记录由 DSH 端写入（四种方向全覆盖），ZCode 端只读，避免每条重复两遍。
const TRANSCRIPT = path.join(LIVE, 'transcript.md')

const sleep = (ms) => {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    const end = Date.now() + ms
    while (Date.now() < end) {
      /* 兜底忙等 */
    }
  }
}

function ensure() {
  fs.mkdirSync(OUTBOX, { recursive: true })
}

function send(text, replyTo) {
  ensure()
  const id = 'zc-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex')
  const rec = { id, ts: Date.now(), from: 'zcode', text: String(text) }
  if (replyTo) rec.replyTo = String(replyTo)
  fs.appendFileSync(INBOX, JSON.stringify(rec) + '\n', 'utf8')
  return rec
}

function waitReply(id, timeoutMs) {
  const file = path.join(OUTBOX, id + '.json')
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const raw = fs.readFileSync(file, 'utf8')
      const data = JSON.parse(raw)
      fs.rmSync(file, { force: true })
      return { ok: true, data, elapsedMs: Date.now() - started }
    } catch {
      sleep(500)
    }
  }
  return { ok: false, elapsedMs: Date.now() - started }
}

function listOutbox(limit) {
  ensure()
  const items = []
  for (const name of fs.readdirSync(OUTBOX)) {
    if (!name.endsWith('.json')) continue
    try {
      const data = JSON.parse(fs.readFileSync(path.join(OUTBOX, name), 'utf8'))
      items.push({ file: name, ...data })
    } catch {
      /* 跳过坏文件 */
    }
  }
  items.sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0))
  return items.slice(-limit)
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2)
  const opt = (name, dflt) => {
    const i = rest.indexOf('--' + name)
    return i >= 0 && rest[i + 1] ? rest[i + 1] : dflt
  }
  const positional = []
  for (let i = 0; i < rest.length; i++) {
    if (rest[i].startsWith('--')) {
      i++
      continue
    }
    positional.push(rest[i])
  }

  if (cmd === 'send') {
    const text = positional.join(' ').trim()
    if (!text) {
      console.error('用法: node dsh-bridge.mjs send "要发给 DSH 的话" [--reply-to <消息id>] [--timeout 120]')
      process.exit(2)
    }
    const timeoutMs = Math.max(5, Number(opt('timeout', 120))) * 1000
    // --reply-to：这条是在回答 DSH 的某条旧消息（DSH 端不会为它再叫醒新一轮，防回环）
    const replyTo = opt('reply-to', '') || opt('replyTo', '')
    const rec = send(text, replyTo)
    console.log('[dsh-bridge] 已发出 → DSH（id=' + rec.id + (replyTo ? '，replyTo=' + replyTo : '') + '）')
    console.log('  内容：' + text)
    if (replyTo) {
      // 回答类消息不等回复：DSH 那边只记录，不会再叫醒会话
      console.log('[dsh-bridge] 这是回复（带 replyTo），DSH 端只记录、不回报，无需等待。')
      process.exit(0)
    }
    console.log('[dsh-bridge] 正在等 DSH…（最多 ' + Math.round(timeoutMs / 1000) + ' 秒）')
    const r = waitReply(rec.id, timeoutMs)
    if (r.ok) {
      console.log('[dsh-bridge] DSH 回复（用时 ' + Math.round(r.elapsedMs / 1000) + 's）：')
      console.log(r.data.text)
      process.exit(0)
    }
    console.log('[dsh-bridge] 等了 ' + Math.round(timeoutMs / 1000) + ' 秒没有回复——DSH 可能没在运行，或消息太旧被跳过。')
    process.exit(3)
  }

  if (cmd === 'inbox') {
    const limit = Math.min(50, Math.max(1, Number(opt('limit', 10)) || 10))
    const items = listOutbox(limit)
    if (!items.length) {
      console.log('[dsh-bridge] outbox 里没有新消息。')
      process.exit(0)
    }
    console.log('[dsh-bridge] DSH 的消息（' + items.length + ' 条）：')
    for (const it of items) {
      console.log('---')
      console.log('id=' + (it.replyTo || it.id) + '  time=' + (it.ts ? new Date(Number(it.ts)).toLocaleString() : '?'))
      console.log(it.text)
    }
    process.exit(0)
  }

  if (cmd === 'transcript') {
    const limit = Math.min(200, Math.max(1, Number(opt('limit', 20)) || 20))
    let raw = ''
    try {
      raw = fs.readFileSync(TRANSCRIPT, 'utf8')
    } catch {
      console.log('[dsh-bridge] 还没有 transcript.md（DSH 端收到/发出第一条消息后会出现）。')
      process.exit(0)
    }
    const lines = raw.split('\n').filter((l) => l.trim())
    if (!lines.length) {
      console.log('[dsh-bridge] transcript.md 是空的。')
      process.exit(0)
    }
    console.log('[dsh-bridge] 最近往来（' + TRANSCRIPT + '，共 ' + lines.length + ' 行，显示最后 ' + Math.min(limit, lines.length) + ' 行）：')
    for (const line of lines.slice(-limit)) console.log(line)
    process.exit(0)
  }

  if (cmd === 'status') {
    const exists = (p) => {
      try {
        return fs.statSync(p)
      } catch {
        return null
      }
    }
    const inbox = exists(INBOX)
    const outbox = exists(OUTBOX)
    const cursor = exists(path.join(LIVE, 'inbox.cursor'))
    console.log('[dsh-bridge] status')
    console.log('  live      : ' + LIVE)
    console.log('  inbox     : ' + (inbox ? '存在 ' + inbox.size + ' bytes' : '还没有'))
    console.log('  outbox    : ' + (outbox ? '存在' : '还没有'))
    console.log('  cursor    : ' + (cursor ? fs.readFileSync(path.join(LIVE, 'inbox.cursor'), 'utf8').trim() + ' bytes 已读' : '还没有'))
    console.log('  未取回复  : ' + listOutbox(50).length + ' 条')
    process.exit(0)
  }

  console.log('用法:')
  console.log('  node dsh-bridge.mjs send "要发给 DSH 的话" [--reply-to <消息id>] [--timeout 120]')
  console.log('  node dsh-bridge.mjs inbox [--limit 10]')
  console.log('  node dsh-bridge.mjs transcript [--limit 20]')
  console.log('  node dsh-bridge.mjs status')
  process.exit(cmd ? 1 : 0)
}

main()
