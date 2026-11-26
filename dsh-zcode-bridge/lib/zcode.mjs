/**
 * dsh-zcode-bridge · 内核
 *
 * 老桥（L:\Zcode-workspace\ZCode-dsh-bridge）是一组 cmd + node 脚本：
 *
 *   ask-zcode.cmd  →  node C:\Program Files\ZCode\resources\glm\zcode.cjs -p <prompt>
 *
 * 这一层做同一件事，但由 DSH 宿主进程直接 spawn，并且**自己去找 ZCode**：
 *
 *   · CLI 位置：配置 → ZCODE_CLI → 运行中的 ZCode 进程 → 常见安装目录
 *   · 数据根（provider 配置 / builtin 配置）：配置 → 环境变量 → ZCode 的
 *     setting.json 里 recentProjects → ~/.zcode → ~/Zcode-workspace
 *   · bridge 状态（provider 副本、cli-home）：老桥目录存在就沿用；不存在就自包含到
 *     ~/.dsh/zcode-bridge/bridge/（市场版对第一次装的人就是这样）
 *
 * 这里不 import 任何 DSH 模块：纯 node，方便单独测试。
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn, execFile } from 'node:child_process'

/** ZCode CLI 相对安装目录的位置（Windows 安装版）。 */
export const CLI_RELATIVE = path.join('resources', 'glm', 'zcode.cjs')

export const DEFAULTS = {
  /** 显式指定时优先；留空就自动发现。 */
  zcodeCli: '',
  /** 老桥目录：存在就沿用它做 bridge 状态来源；留空 = 自包含。 */
  bridgeDir: '',
  /** ZCode 数据根；留空自动发现。 */
  dataBaseDir: '',
  /** 一次调用的默认上限（秒）。 */
  timeoutSeconds: 180,
  /** 拿到的回答最多保留多少字符。 */
  maxAnswerChars: 40000,
}

// ---------------------------------------------------------------- 小工具

export function homeDir(env = process.env) {
  return env.USERPROFILE || env.HOME || os.homedir()
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

/** 清掉 ANSI 颜色，并统一换行。 */
export function normalizeOutput(raw) {
  return String(raw || '')
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .trim()
}

// ---------------------------------------------------------------- 发现：ZCode CLI

/**
 * 找 zcode.cjs。
 * @returns {{path: string, source: string}|null}
 */
export function discoverZcodeCli(cfg = {}, env = process.env, extraInstallDirs = []) {
  // 1) 显式配置 / 环境变量：直接当“文件”或“安装目录”都接受
  const accept = (p, source) => {
    if (!p) return null
    const s = String(p).trim()
    if (!s) return null
    if (isFile(s)) return { path: s, source }
    if (isDir(s)) {
      const c = path.join(s, CLI_RELATIVE)
      if (isFile(c)) return { path: c, source }
    }
    return null
  }
  const fromCfg = accept(cfg.zcodeCli, 'config')
  if (fromCfg) return fromCfg
  const fromEnv = accept(env.ZCODE_CLI, 'env:ZCODE_CLI')
  if (fromEnv) return fromEnv

  // 2) 安装目录候选：进程路径推断的、常见路径
  const dirs = [...extraInstallDirs]
  const home = homeDir(env)
  for (const k of ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA', 'ProgramW6432']) {
    if (env[k]) dirs.push(path.join(env[k], 'ZCode'))
  }
  dirs.push(path.join(home, 'AppData', 'Local', 'Programs', 'ZCode'))
  dirs.push(path.join(home, 'ZCode'))
  dirs.push('C:/ZCode', 'D:/ZCode', 'E:/ZCode', 'F:/ZCode')

  for (const d of dirs) {
    const c = path.join(d, CLI_RELATIVE)
    if (isFile(c)) return { path: c, source: 'install-dir:' + d }
  }
  return null
}

/**
 * 问系统：现在跑着的 ZCode.exe 在哪（用来推断安装目录）。
 * 只在 win32 上有意义；失败返回 []。这个调用慢（1–2 秒），调用方要缓存。
 */
export function probeZcodeProcessPaths() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve([])
    const ps =
      "Get-CimInstance Win32_Process -Filter \"Name='ZCode.exe'\" -ErrorAction SilentlyContinue | " +
      'Select-Object -ExpandProperty ExecutablePath'
    try {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 20000 }, (err, stdout) => {
        if (err || !stdout) return resolve([])
        const list = [
          ...new Set(
            String(stdout)
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean)
              .map((p) => path.dirname(p)),
          ),
        ]
        resolve(list)
      })
    } catch {
      resolve([])
    }
  })
}

// ---------------------------------------------------------------- 发现：ZCode 数据根

/** 一个 root 下可能的 provider / builtin 位置（用户级 vs 工作区级两种布局）。 */
function layoutsFor(root) {
  return [
    {
      layout: 'user',
      providerFile: path.join(root, 'v2', 'provider_config.json'),
      builtinRoot: path.join(root, 'v2', 'runtime', 'provider', 'windows-x86_64'),
      settingFile: path.join(root, 'v2', 'setting.json'),
    },
    {
      layout: 'workspace',
      providerFile: path.join(root, '.zcode', 'v2', 'provider_config.json'),
      builtinRoot: path.join(root, '.zcode', 'v2', 'runtime', 'provider', 'windows-x86_64'),
      settingFile: path.join(root, '.zcode', 'v2', 'setting.json'),
    },
  ]
}

/**
 * 找 ZCode 数据根（哪里存 provider_config.json / runtime）。
 * @returns {{root, layout, providerFile, builtinRoot, settingFile, source}|null}
 */
export function discoverDataRoot(cfg = {}, env = process.env) {
  const home = homeDir(env)
  const roots = []
  const push = (root, source) => {
    if (!root) return
    const s = path.resolve(String(root))
    if (roots.some((r) => r.root === s)) return
    roots.push({ root: s, source })
  }

  push(cfg.dataBaseDir, 'config')
  push(env.ZCODE_DATA_BASE_DIR, 'env:ZCODE_DATA_BASE_DIR')
  push(env.ZCODE_WORKSPACE, 'env:ZCODE_WORKSPACE')

  // ZCode 自己的 setting.json 里最近打开的项目
  try {
    const settingFile = path.join(home, '.zcode', 'v2', 'setting.json')
    const s = JSON.parse(fs.readFileSync(settingFile, 'utf8'))
    for (const p of Array.isArray(s.recentProjects) ? s.recentProjects : []) push(p, 'setting.recentProjects')
  } catch {
    /* 没有就算了 */
  }

  push(path.join(home, '.zcode'), 'default:~/.zcode')
  push(path.join(home, 'Zcode-workspace'), 'default:~/Zcode-workspace')
  push(path.join(home, 'ZCodeProject'), 'default:~/ZCodeProject')

  for (const { root, source } of roots) {
    for (const l of layoutsFor(root)) {
      const hasProvider = isFile(l.providerFile)
      const hasBuiltin = isDir(l.builtinRoot)
      if (hasProvider || hasBuiltin) {
        return { ...l, root, source: source + (l.layout === 'workspace' ? ' (workspace)' : '') }
      }
    }
  }
  return null
}

// ---------------------------------------------------------------- bridge 状态（自包含）

/**
 * 决定 bridge 状态放哪：
 *   · 显式 bridgeDir（她这台机器 = 老桥目录）存在 → 沿用老桥
 *   · 否则自包含到 ~/.dsh/zcode-bridge/bridge/
 */
export function resolveBridgeState(cfg = {}, env = process.env) {
  const home = homeDir(env)
  const explicit = String(cfg.bridgeDir || '').trim()
  if (explicit) {
    const abs = path.resolve(explicit)
    if (isDir(abs)) {
      return {
        mode: 'legacy',
        dir: abs,
        cliHome: path.join(abs, 'cli-home'),
        providerFile: path.join(abs, 'zcode-provider.json'),
      }
    }
  }
  const dir = path.join(home, '.dsh', 'zcode-bridge', 'bridge')
  return {
    mode: 'self-contained',
    dir,
    cliHome: path.join(dir, 'cli-home'),
    providerFile: path.join(dir, 'zcode-provider.json'),
  }
}

/**
 * 从 ZCode 活配置生成桥专用 provider 配置（老桥 bridge-config.js 的同一逻辑）：
 *   deepseek 规则排第一、deepseek-v4-flash 排在该规则模型列表第一。
 * 返回新对象，不改入参。
 */
export function buildBridgeProviderConfig(live) {
  if (!live || typeof live !== 'object') return null
  const cfgr = live.config && live.config.providerConfigRules
  if (!cfgr || !Array.isArray(cfgr.providerRules)) return null
  const copy = JSON.parse(JSON.stringify(live))
  const pr = copy.config.providerConfigRules
  const isDeepSeek = (r) => r && r.providerName === 'deepseek'
  pr.providerRules = pr.providerRules.filter(isDeepSeek).concat(pr.providerRules.filter((r) => !isDeepSeek(r)))
  const ds = pr.providerRules[0]
  if (ds && ds.config) {
    // 模型 id 各版本不一样：新版是 deepseek-flash，旧版是 deepseek-v4-flash，两个都认。
    const flashIds = ['deepseek-flash', 'deepseek-v4-flash']
    for (const k of ['personalModelIds', 'modelOrder']) {
      const ms = Array.isArray(ds.config[k]) ? ds.config[k] : []
      const flash = ms.find((m) => flashIds.includes(m))
      if (flash) {
        ds.config[k] = [flash].concat(ms.filter((m) => m !== flash))
      }
    }
  }
  // CLI 选默认 provider 认的是 providerOrder，不是 providerRules 的顺序。
  // 不把它一起提前，就会落回 agnes 免费通道（429 限流 / 500 get_channel_failed）。
  if (ds && ds.providerId) {
    const ids = pr.providerRules.map((r) => r && r.providerId).filter(Boolean)
    const order = Array.isArray(copy.config.providerOrder) ? copy.config.providerOrder : []
    const merged = order.concat(ids.filter((id) => !order.includes(id)))
    copy.config.providerOrder = [ds.providerId].concat(merged.filter((id) => id !== ds.providerId))
  }
  return copy
}

/** 把桥 provider 配置写到磁盘（父目录自动建）。 */
export function writeBridgeProviderConfig(bridgeProviderFile, liveProviderFile) {
  try {
    const live = JSON.parse(fs.readFileSync(liveProviderFile, 'utf8'))
    const built = buildBridgeProviderConfig(live)
    if (!built) return { ok: false, note: '活配置里没有 providerConfigRules，生成不了桥配置' }
    fs.mkdirSync(path.dirname(bridgeProviderFile), { recursive: true })
    fs.writeFileSync(bridgeProviderFile, JSON.stringify(built, null, 2), 'utf8')
    return { ok: true, note: '已从活配置生成 ' + bridgeProviderFile }
  } catch (err) {
    return { ok: false, note: '生成桥配置失败：' + String((err && err.message) || err) }
  }
}

// ---------------------------------------------------------------- 调用

/** 拼 zcode CLI 的参数（和老 cmd 的 `-p %* --no-color` 等价）。 */
export function buildArgs(prompt, mode) {
  const args = ['-p', String(prompt || '')]
  const m = String(mode || '').trim().toLowerCase()
  if (m === 'plan' || m === 'readonly' || m === 'read-only') args.push('--mode', 'plan')
  else if (m && m !== 'default' && m !== 'yolo') args.push('--mode', m)
  args.push('--no-color')
  return args
}

/** 构造 spawn 用的环境：桥的老规矩，HOME 指到 cli-home。 */
export function buildEnv(baseEnv, opts) {
  const env = { ...(baseEnv || process.env) }
  env.USERPROFILE = opts.cliHome
  env.HOME = opts.cliHome
  env.ZCODE_DATA_BASE_DIR = opts.dataBaseDir
  env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE = opts.providerFile
  env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = opts.builtinFile || ''
  return env
}

/** 找最新的 zcode-builtin.json（ZCode 升级后目录版本号会变）。 */
export function findBuiltinConfig(root) {
  let best = null
  let bestM = 0
  const walk = (dir, depth) => {
    if (depth > 4) return
    let ents = []
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of ents) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) {
        walk(p, depth + 1)
      } else if (e.name === 'zcode-builtin.json') {
        try {
          const m = fs.statSync(p).mtimeMs
          if (m > bestM) {
            bestM = m
            best = p
          }
        } catch {
          /* 忽略 */
        }
      }
    }
  }
  walk(path.resolve(String(root || '')), 0)
  return best
}

/** Windows 上把子进程连子子孙孙一起收掉。 */
function killTree(child) {
  if (!child) return
  try {
    child.kill()
  } catch {
    /* 忽略 */
  }
  if (process.platform === 'win32' && child.pid) {
    try {
      const k = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true })
      k.on('error', () => {})
    } catch {
      /* 忽略 */
    }
  }
}

/**
 * 跑一次 ZCode CLI（单发）。
 * @returns Promise<{ok, code, signal, stdout, stderr, elapsedMs, timedOut, error?}>
 */
export function runZcode({ nodePath, cli, args, cwd, env, timeoutMs = 180000, maxBytes = 4 * 1024 * 1024 }) {
  return new Promise((resolve) => {
    const startedAt = Date.now()
    let child
    try {
      child = spawn(String(nodePath || 'node'), [String(cli), ...(args || [])], {
        cwd: cwd || undefined,
        env: env || process.env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (err) {
      resolve({
        ok: false,
        code: null,
        signal: null,
        stdout: '',
        stderr: '',
        elapsedMs: Date.now() - startedAt,
        timedOut: false,
        error: 'spawn 失败：' + String((err && err.message) || err),
      })
      return
    }

    let stdout = ''
    let stderr = ''
    let timedOut = false

    child.stdout?.on('data', (d) => {
      if (stdout.length < maxBytes) stdout += d.toString('utf8')
    })
    child.stderr?.on('data', (d) => {
      if (stderr.length < maxBytes) stderr += d.toString('utf8')
    })

    const killer = setTimeout(() => {
      timedOut = true
      killTree(child)
    }, Math.max(1000, Number(timeoutMs) || 180000))

    child.on('error', (err) => {
      clearTimeout(killer)
      resolve({
        ok: false,
        code: null,
        signal: null,
        stdout,
        stderr,
        elapsedMs: Date.now() - startedAt,
        timedOut,
        error: '子进程出错：' + String((err && err.message) || err),
      })
    })

    child.on('close', (code, signal) => {
      clearTimeout(killer)
      resolve({
        ok: code === 0 && !timedOut,
        code: code === null ? null : Number(code),
        signal: signal || null,
        stdout,
        stderr,
        elapsedMs: Date.now() - startedAt,
        timedOut,
      })
    })
  })
}

/** 环境体检用：文件在不在、多大。 */
export function inspectPathSync(p) {
  try {
    const st = fs.statSync(p)
    return { path: p, exists: true, isDirectory: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs }
  } catch {
    return { path: p, exists: false, isDirectory: false, size: 0, mtime: 0 }
  }
}

export const inspectPath = async (p) => inspectPathSync(p)
