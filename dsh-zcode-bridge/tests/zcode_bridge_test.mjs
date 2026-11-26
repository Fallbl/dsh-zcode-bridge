/**
 * dsh-zcode-bridge 自测（不连 ZCode、不耗额度）
 *
 * 覆盖：输出清洗、参数、环境、发现（CLI / 数据根 / bridge 状态）、provider 生成、spawn 正常/超时/非零。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

import {
  CLI_RELATIVE,
  discoverZcodeCli,
  discoverDataRoot,
  resolveBridgeState,
  buildBridgeProviderConfig,
  writeBridgeProviderConfig,
  findBuiltinConfig,
  buildEnv,
  buildArgs,
  runZcode,
  normalizeOutput,
  inspectPathSync,
} from '../lib/zcode.mjs'

const PASS = []
const check = (name, fn) => {
  fn()
  PASS.push(name)
}
const checkAsync = async (name, fn) => {
  await fn()
  PASS.push(name)
}
const node = process.execPath

// ---------- normalizeOutput ----------
check('normalizeOutput 去 ANSI / 统一换行 / 去行尾空格', () => {
  assert.equal(normalizeOutput('\x1b[31mRED\x1b[0m\r\nline2  \r\n\n'), 'RED\nline2')
  assert.equal(normalizeOutput(''), '')
  assert.equal(normalizeOutput(null), '')
})

// ---------- buildArgs / buildEnv ----------
check('buildArgs 默认 / plan / 其它模式', () => {
  assert.deepEqual(buildArgs('hi'), ['-p', 'hi', '--no-color'])
  assert.deepEqual(buildArgs('hi', ''), ['-p', 'hi', '--no-color'])
  assert.deepEqual(buildArgs('hi', 'default'), ['-p', 'hi', '--no-color'])
  assert.deepEqual(buildArgs('hi', 'plan'), ['-p', 'hi', '--mode', 'plan', '--no-color'])
  assert.deepEqual(buildArgs('hi', 'PLAN'), ['-p', 'hi', '--mode', 'plan', '--no-color'])
  assert.deepEqual(buildArgs('hi', 'something'), ['-p', 'hi', '--mode', 'something', '--no-color'])
})

check('buildEnv 把 HOME/provider/builtin 指向桥，不改原对象', () => {
  const base = { PATH: 'C:\\x', USERPROFILE: 'C:\\real-user', HOME: 'C:\\real-user', KEEP: '1' }
  const env = buildEnv(base, {
    cliHome: 'L:\\b\\cli-home',
    dataBaseDir: 'L:\\data',
    providerFile: 'L:\\b\\zcode-provider.json',
    builtinFile: 'L:\\data\\zcode-builtin.json',
  })
  assert.equal(env.USERPROFILE, 'L:\\b\\cli-home')
  assert.equal(env.HOME, 'L:\\b\\cli-home')
  assert.equal(env.ZCODE_DATA_BASE_DIR, 'L:\\data')
  assert.equal(env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE, 'L:\\b\\zcode-provider.json')
  assert.equal(env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE, 'L:\\data\\zcode-builtin.json')
  assert.equal(env.KEEP, '1')
  assert.equal(base.USERPROFILE, 'C:\\real-user')
})

// ---------- discoverZcodeCli ----------
check('discoverZcodeCli：显式配置（目录/文件）、env、安装目录候选', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zcb-cli-'))
  const install = path.join(root, 'ZCode')
  const cli = path.join(install, CLI_RELATIVE)
  fs.mkdirSync(path.dirname(cli), { recursive: true })
  fs.writeFileSync(cli, '// cli', 'utf8')

  // 显式配置：给安装目录
  const a = discoverZcodeCli({ zcodeCli: install }, {})
  assert.equal(a.path, cli)
  assert.equal(a.source, 'config')

  // 显式配置：给文件
  const b = discoverZcodeCli({ zcodeCli: cli }, {})
  assert.equal(b.path, cli)

  // 环境变量
  const c = discoverZcodeCli({}, { ZCODE_CLI: install })
  assert.equal(c.path, cli)
  assert.equal(c.source, 'env:ZCODE_CLI')

  // 安装目录候选（进程推断出来的）
  const d = discoverZcodeCli({}, {}, [install])
  assert.equal(d.path, cli)

  // 都找不到
  assert.equal(discoverZcodeCli({}, {}, [path.join(root, 'nope')]), null)
})

// ---------- discoverDataRoot ----------
check('discoverDataRoot：用户级布局 / setting.recentProjects 的工作区布局', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zcb-home-'))
  const userProvider = path.join(home, '.zcode', 'v2', 'provider_config.json')
  fs.mkdirSync(path.dirname(userProvider), { recursive: true })
  fs.writeFileSync(userProvider, '{}', 'utf8')
  const env = { USERPROFILE: home, HOME: home }
  const a = discoverDataRoot({}, env)
  assert.equal(a.layout, 'user')
  assert.equal(a.providerFile, userProvider)
  assert.ok(a.source.includes('~/.zcode'))

  // 工作区布局 + recentProjects 优先
  const home2 = fs.mkdtempSync(path.join(os.tmpdir(), 'zcb-home2-'))
  const ws = path.join(home2, 'Zcode-workspace')
  const wsProvider = path.join(ws, '.zcode', 'v2', 'provider_config.json')
  fs.mkdirSync(path.dirname(wsProvider), { recursive: true })
  fs.writeFileSync(wsProvider, '{}', 'utf8')
  const setting = path.join(home2, '.zcode', 'v2', 'setting.json')
  fs.mkdirSync(path.dirname(setting), { recursive: true })
  fs.writeFileSync(setting, JSON.stringify({ recentProjects: [ws] }), 'utf8')
  const b = discoverDataRoot({}, { USERPROFILE: home2, HOME: home2 })
  assert.equal(b.root, path.resolve(ws))
  assert.equal(b.layout, 'workspace')
  assert.equal(b.providerFile, wsProvider)

  // 什么都没有
  const home3 = fs.mkdtempSync(path.join(os.tmpdir(), 'zcb-home3-'))
  assert.equal(discoverDataRoot({}, { USERPROFILE: home3, HOME: home3 }), null)
})

// ---------- resolveBridgeState ----------
check('resolveBridgeState：老桥目录存在就沿用，否则自包含', () => {
  const legacy = fs.mkdtempSync(path.join(os.tmpdir(), 'zcb-legacy-'))
  const a = resolveBridgeState({ bridgeDir: legacy }, { USERPROFILE: os.tmpdir() })
  assert.equal(a.mode, 'legacy')
  assert.equal(a.cliHome, path.join(legacy, 'cli-home'))
  assert.equal(a.providerFile, path.join(legacy, 'zcode-provider.json'))

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zcb-home4-'))
  const b = resolveBridgeState({ bridgeDir: '' }, { USERPROFILE: home })
  assert.equal(b.mode, 'self-contained')
  assert.ok(b.dir.endsWith(path.join('.dsh', 'zcode-bridge', 'bridge')), b.dir)
})

// ---------- buildBridgeProviderConfig / writeBridgeProviderConfig ----------
check('buildBridgeProviderConfig：deepseek 排第一、flash 排第一、providerOrder 同步、不改入参', () => {
  const live = {
    config: {
      providerOrder: ['agnes-id', 'deepseek-id'],
      providerConfigRules: {
        providerRules: [
          { providerId: 'agnes-id', providerName: 'agnes', config: { modelOrder: ['a'] } },
          {
            providerId: 'deepseek-id',
            providerName: 'deepseek',
            config: { personalModelIds: ['deepseek-v4', 'deepseek-v4-flash'], modelOrder: ['deepseek-v4', 'deepseek-v4-flash'] },
          },
        ],
      },
    },
  }
  const out = buildBridgeProviderConfig(live)
  const rules = out.config.providerConfigRules.providerRules
  assert.equal(rules[0].providerName, 'deepseek')
  assert.equal(rules[1].providerName, 'agnes')
  assert.deepEqual(rules[0].config.personalModelIds, ['deepseek-v4-flash', 'deepseek-v4'])
  assert.deepEqual(rules[0].config.modelOrder, ['deepseek-v4-flash', 'deepseek-v4'])
  // CLI 认 providerOrder：deepseek 必须排第一，否则会落回 agnes 免费通道
  assert.deepEqual(out.config.providerOrder, ['deepseek-id', 'agnes-id'])
  // 入参没被改
  assert.equal(live.config.providerConfigRules.providerRules[0].providerName, 'agnes')
  assert.deepEqual(live.config.providerConfigRules.providerRules[1].config.modelOrder, ['deepseek-v4', 'deepseek-v4-flash'])
  assert.deepEqual(live.config.providerOrder, ['agnes-id', 'deepseek-id'])
  // 没有 providerOrder 时按规则补全
  const noOrder = JSON.parse(JSON.stringify(live))
  delete noOrder.config.providerOrder
  assert.deepEqual(buildBridgeProviderConfig(noOrder).config.providerOrder, ['deepseek-id', 'agnes-id'])
  // 没规则 -> null
  assert.equal(buildBridgeProviderConfig({}), null)
  // 新版模型 id 是 deepseek-flash（没有 v4 前缀），也要能提到第一
  const newId = {
    config: {
      providerConfigRules: {
        providerRules: [
          { providerId: 'agnes-id', providerName: 'agnes' },
          { providerId: 'ds-id', providerName: 'deepseek', config: { modelOrder: ['deepseek-v4-pro', 'deepseek-flash'] } },
        ],
      },
    },
  }
  assert.deepEqual(buildBridgeProviderConfig(newId).config.providerConfigRules.providerRules[0].config.modelOrder, [
    'deepseek-flash',
    'deepseek-v4-pro',
  ])
})

await checkAsync('writeBridgeProviderConfig：从活配置写桥配置', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zcb-write-'))
  const live = path.join(dir, 'live.json')
  const dst = path.join(dir, 'bridge', 'zcode-provider.json')
  fs.writeFileSync(
    live,
    JSON.stringify({
      config: {
        providerConfigRules: {
          providerRules: [
            { providerName: 'x', config: {} },
            { providerName: 'deepseek', config: { modelOrder: ['m', 'deepseek-v4-flash'] } },
          ],
        },
      },
    }),
    'utf8',
  )
  const r = writeBridgeProviderConfig(dst, live)
  assert.equal(r.ok, true)
  const written = JSON.parse(fs.readFileSync(dst, 'utf8'))
  assert.equal(written.config.providerConfigRules.providerRules[0].providerName, 'deepseek')
  assert.equal(written.config.providerConfigRules.providerRules[0].config.modelOrder[0], 'deepseek-v4-flash')
})

// ---------- findBuiltinConfig ----------
check('findBuiltinConfig：取最新那份 / 空目录返回 null', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zcb-'))
  const mk = (rel, when) => {
    const p = path.join(root, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, '{}', 'utf8')
    if (when) fs.utimesSync(p, when, when)
  }
  mk(path.join('1.0', 'zcode-builtin.json'), new Date(2026, 0, 1))
  mk(path.join('2.0', 'deep', 'zcode-builtin.json'), new Date(2026, 5, 1))
  const found = await findBuiltinConfig(root)
  assert.ok(found && found.includes('2.0'), '应选 mtime 更新的那份，实际：' + found)
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'zcb-empty-'))
  assert.equal(await findBuiltinConfig(empty), null)
})

// ---------- inspectPathSync ----------
check('inspectPathSync 区分文件 / 目录 / 不存在', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zcb-ins-'))
  const file = path.join(dir, 'a.txt')
  fs.writeFileSync(file, 'hello', 'utf8')
  const a = inspectPathSync(file)
  assert.equal(a.exists, true)
  assert.equal(a.isDirectory, false)
  assert.equal(a.size, 5)
  const b = inspectPathSync(dir)
  assert.equal(b.exists, true)
  assert.equal(b.isDirectory, true)
  assert.equal(inspectPathSync(path.join(dir, 'nope.txt')).exists, false)
})

// ---------- runZcode ----------
await checkAsync('runZcode 正常输出', async () => {
  const res = await runZcode({ nodePath: node, cli: '-e', args: ['console.log("hello-bridge")'], timeoutMs: 15000 })
  assert.equal(res.ok, true)
  assert.equal(normalizeOutput(res.stdout), 'hello-bridge')
  assert.equal(res.timedOut, false)
})

await checkAsync('runZcode 非零退出 → ok=false 带 code', async () => {
  const res = await runZcode({ nodePath: node, cli: '-e', args: ['process.exit(3)'], timeoutMs: 15000 })
  assert.equal(res.ok, false)
  assert.equal(res.code, 3)
})

await checkAsync('runZcode 超时 → timedOut=true 且被收掉', async () => {
  const started = Date.now()
  const res = await runZcode({
    nodePath: node,
    cli: '-e',
    args: ['console.log("before"); setTimeout(() => {}, 60000)'],
    timeoutMs: 1200,
  })
  const elapsed = Date.now() - started
  assert.equal(res.timedOut, true)
  assert.equal(res.ok, false)
  assert.ok(elapsed < 15000, '超时后应很快返回，实际 ' + elapsed + 'ms')
  assert.ok(normalizeOutput(res.stdout).includes('before'))
})

console.log('PASS zcode-bridge: ' + PASS.length + ' 项')
for (const p of PASS) console.log(' · ' + p)
