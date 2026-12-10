import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'fs'
import { dirname, join, resolve } from 'path'

const pkg = await Bun.file(new URL('../package.json', import.meta.url)).json() as {
  name: string
  version: string
}

const args = process.argv.slice(2)
const compile = args.includes('--compile')
const dev = args.includes('--dev')

const fullExperimentalFeatures = [
  'AGENT_MEMORY_SNAPSHOT',
  'AGENT_TRIGGERS',
  'AGENT_TRIGGERS_REMOTE',
  'AWAY_SUMMARY',
  'BASH_CLASSIFIER',
  'BRIDGE_MODE',
  'BUILTIN_EXPLORE_PLAN_AGENTS',
  'CACHED_MICROCOMPACT',
  'CCR_AUTO_CONNECT',
  'CCR_MIRROR',
  'CCR_REMOTE_SETUP',
  'COMPACTION_REMINDERS',
  'CONNECTOR_TEXT',
  'EXTRACT_MEMORIES',
  'HISTORY_PICKER',
  'HOOK_PROMPTS',
  'KAIROS_BRIEF',
  'KAIROS_CHANNELS',
  'LODESTONE',
  'MCP_RICH_OUTPUT',
  'MESSAGE_ACTIONS',
  'NATIVE_CLIPBOARD_IMAGE',
  'NEW_INIT',
  'POWERSHELL_AUTO_MODE',
  'PROMPT_CACHE_BREAK_DETECTION',
  'QUICK_SEARCH',
  'SHOT_STATS',
  'TEAMMEM',
  'TOKEN_BUDGET',
  'TRANSCRIPT_CLASSIFIER',
  'TREE_SITTER_BASH',
  'TREE_SITTER_BASH_SHADOW',
  'ULTRAPLAN',
  'ULTRATHINK',
  'UNATTENDED_RETRY',
  'VERIFICATION_AGENT',
  'VOICE_MODE',
] as const

function runCommand(cmd: string[]): string | null {
  const proc = Bun.spawnSync({
    cmd,
    cwd: process.cwd(),
    stdout: 'pipe',
    stderr: 'pipe',
  })

  if (proc.exitCode !== 0) {
    return null
  }

  return new TextDecoder().decode(proc.stdout).trim() || null
}

function getDevVersion(baseVersion: string): string {
  const timestamp = new Date().toISOString()
  const date = timestamp.slice(0, 10).replaceAll('-', '')
  const time = timestamp.slice(11, 19).replaceAll(':', '')
  const sha = runCommand(['git', 'rev-parse', '--short=8', 'HEAD']) ?? 'unknown'
  return `${baseVersion}-dev.${date}.t${time}.sha${sha}`
}

function getVersionChangelog(): string {
  return (
    runCommand(['git', 'log', '--format=%h %s', '-20']) ??
    'Local development build'
  )
}

const defaultFeatures = ['VOICE_MODE', 'TRANSCRIPT_CLASSIFIER']
const featureSet = new Set(defaultFeatures)
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i]
  if (arg === '--feature-set' && args[i + 1]) {
    if (args[i + 1] === 'dev-full') {
      for (const feature of fullExperimentalFeatures) {
        featureSet.add(feature)
      }
    }
    i += 1
    continue
  }
  if (arg === '--feature-set=dev-full') {
    for (const feature of fullExperimentalFeatures) {
      featureSet.add(feature)
    }
    continue
  }
  if (arg === '--feature' && args[i + 1]) {
    featureSet.add(args[i + 1]!)
    i += 1
    continue
  }
  if (arg.startsWith('--feature=')) {
    featureSet.add(arg.slice('--feature='.length))
  }
}
const features = [...featureSet]

const outfileArg = args.find(a => a.startsWith('--outfile='))
const outfile = outfileArg
  ? outfileArg.slice('--outfile='.length)
  : compile
    ? dev
      ? './dist/cli-dev'
      : './dist/cli'
    : dev
      ? './cli-dev'
      : './cli'
const buildTime = new Date().toISOString()
const version = dev ? getDevVersion(pkg.version) : pkg.version

const outDir = dirname(outfile)
if (outDir !== '.') {
  mkdirSync(outDir, { recursive: true })
}

const externals = [
  '@ant/*',
  'audio-capture-napi',
  'image-processor-napi',
  'modifiers-napi',
  'url-handler-napi',
]

const defines = {
  'process.env.USER_TYPE': JSON.stringify('external'),
  'process.env.CLAUDE_CODE_FORCE_FULL_LOGO': JSON.stringify('true'),
  ...(dev
    ? { 'process.env.NODE_ENV': JSON.stringify('development') }
    : {}),
  ...(dev
    ? {
        'process.env.CLAUDE_CODE_EXPERIMENTAL_BUILD': JSON.stringify('true'),
      }
    : {}),
  'process.env.CLAUDE_CODE_VERIFY_PLAN': JSON.stringify('false'),
  'process.env.CCR_FORCE_BUNDLE': JSON.stringify('true'),
  'MACRO.VERSION': JSON.stringify(version),
  'MACRO.BUILD_TIME': JSON.stringify(buildTime),
  'MACRO.PACKAGE_URL': JSON.stringify(pkg.name),
  'MACRO.NATIVE_PACKAGE_URL': 'undefined',
  'MACRO.FEEDBACK_CHANNEL': JSON.stringify('github'),
  'MACRO.ISSUES_EXPLAINER': JSON.stringify(
    'This reconstructed source snapshot does not include Anthropic internal issue routing.',
  ),
  'MACRO.VERSION_CHANGELOG': JSON.stringify(
    dev ? getVersionChangelog() : 'https://github.com/paoloanzn/claude-code',
  ),
} as const

// Allow cross-compilation: --bun-target=bun-linux-x64-baseline etc.
const bunTargetArg = args.find(a => a.startsWith('--bun-target='))
const bunTarget = bunTargetArg ? bunTargetArg.slice('--bun-target='.length) : 'bun'

// The compiled runtime cannot execute files from Bun's embedded filesystem, so
// ripgrep ships as a platform-specific sidecar next to the binary.
const RIPGREP_VERSION = '14.1.1'

const ripgrepTriples: Record<string, string> = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-musl',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'windows-x64': 'x86_64-pc-windows-msvc',
}

function ripgrepTripleForTarget(target: string): string | null {
  if (target === 'bun') {
    return ripgrepTriples[`${process.platform}-${process.arch}`] ?? null
  }
  const match = /^bun-(darwin|linux|windows)-(x64|arm64)/.exec(target)
  return match ? (ripgrepTriples[`${match[1]}-${match[2]}`] ?? null) : null
}

function extractRipgrep(
  archivePath: string,
  archiveBase: string,
  archiveIsZip: boolean,
  cacheDir: string,
  binaryName: string,
): string | null {
  if (archiveIsZip) {
    const extract = Bun.spawnSync(['unzip', '-oq', archivePath, '-d', cacheDir])
    if (extract.exitCode !== 0) {
      return null
    }
    return join(cacheDir, archiveBase, binaryName)
  }

  const extract = Bun.spawnSync([
    'tar',
    '-xzf',
    archivePath,
    '-C',
    cacheDir,
    '--strip-components=1',
    `${archiveBase}/${binaryName}`,
  ])
  return extract.exitCode === 0 ? join(cacheDir, binaryName) : null
}

async function downloadRipgrep(triple: string): Promise<string | null> {
  const isWindows = triple.includes('windows')
  const binaryName = isWindows ? 'rg.exe' : 'rg'
  const cacheDir = resolve('.cache', 'ripgrep', triple)
  const binaryPath = join(cacheDir, binaryName)
  if (existsSync(binaryPath)) {
    return binaryPath
  }

  const archiveBase = `ripgrep-${RIPGREP_VERSION}-${triple}`
  const archiveExtension = isWindows ? 'zip' : 'tar.gz'
  const archivePath = resolve('.cache', 'ripgrep', `${archiveBase}.${archiveExtension}`)
  if (!existsSync(archivePath)) {
    const url = `https://github.com/BurntSushi/ripgrep/releases/download/${RIPGREP_VERSION}/${archiveBase}.${archiveExtension}`
    let response: Response
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(300_000) })
    } catch (error) {
      console.warn(`[build] ripgrep download failed: ${(error as Error).message}`)
      return null
    }
    if (!response.ok) {
      console.warn(`[build] ripgrep download failed (${response.status}): ${url}`)
      return null
    }
    // Write atomically so an interrupted download is not reused as a cache hit.
    const partialPath = `${archivePath}.part`
    mkdirSync(dirname(archivePath), { recursive: true })
    await Bun.write(partialPath, response)
    renameSync(partialPath, archivePath)
  }

  mkdirSync(cacheDir, { recursive: true })
  const extracted = extractRipgrep(
    archivePath,
    archiveBase,
    isWindows,
    cacheDir,
    binaryName,
  )
  if (!extracted || !existsSync(extracted)) {
    console.warn(`[build] failed to extract ripgrep from ${archivePath}`)
    unlinkSync(archivePath)
    return null
  }
  if (extracted !== binaryPath) {
    copyFileSync(extracted, binaryPath)
  }

  return binaryPath
}

async function copyRipgrepNextToBinary(
  outfile: string,
  target: string,
): Promise<void> {
  const binaryName = target.includes('windows') ? 'rg.exe' : 'rg'
  const override = process.env.RIPGREP_BINARY
  let source = override && existsSync(override) ? override : null

  if (!source) {
    const triple = ripgrepTripleForTarget(target)
    if (!triple) {
      console.warn(`[build] no ripgrep build for target ${target}`)
      return
    }
    source = await downloadRipgrep(triple)
  }

  if (!source) {
    return
  }

  const destination = resolve(dirname(outfile), binaryName)
  copyFileSync(source, destination)
  chmodSync(destination, 0o755)
  console.log(`Bundled ${binaryName} → ${destination}`)
}

const cmd = [
  'bun',
  'build',
  './src/entrypoints/cli.tsx',
  '--compile',
  '--target',
  bunTarget,
  '--format',
  'esm',
  '--outfile',
  `${outfile}.bin`,
  '--minify',
  '--bytecode',
  '--packages',
  'bundle',
  '--conditions',
  'bun',
]

for (const external of externals) {
  cmd.push('--external', external)
}

for (const feature of features) {
  cmd.push(`--feature=${feature}`)
}

for (const [key, value] of Object.entries(defines)) {
  cmd.push('--define', `${key}=${value}`)
}

const proc = Bun.spawnSync({
  cmd,
  cwd: process.cwd(),
  stdout: 'inherit',
  stderr: 'inherit',
})

if (proc.exitCode !== 0) {
  process.exit(proc.exitCode ?? 1)
}

// The binary is built to `{outfile}.bin`. Create a shell wrapper at `{outfile}`
// that sets CLAUDE_CONFIG_DIR so this build uses its own isolated config,
// separate from the official Claude Code installation at ~/.claude.
const binFile = `${outfile}.bin`
if (existsSync(binFile)) {
  chmodSync(binFile, 0o755)
}

const wrapperScript = `#!/bin/sh
# Launch zgent CLI with its own isolated configuration directory.
# Override by setting CLAUDE_CONFIG_DIR in the environment before running.
export CLAUDE_CONFIG_DIR="\${CLAUDE_CONFIG_DIR:-\$HOME/.zgent}"
exec "\$(dirname "\$0")/${outfile.replace(/.*\//, '')}.bin" "\$@"
`
writeFileSync(outfile, wrapperScript, { mode: 0o755 })

console.log(`Built ${binFile} → wrapper ${outfile} (config: ~/.zgent)`)

await copyRipgrepNextToBinary(outfile, bunTarget)
