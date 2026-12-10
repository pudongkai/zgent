/**
 * Build zgent into a single self-contained executable (ripgrep embedded).
 * Run `bun run ./scripts/build.ts --help` for usage.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, unlinkSync } from 'fs'
import { dirname, join, resolve } from 'path'

const USAGE = `zgent build script

Usage:
  bun run ./scripts/build.ts [options]

Common commands (package.json):
  bun run build                   Release build for this machine -> dist/zgent-<os>-<arch>
  bun run build:dev               Dev build, version stamped with
                                  build time and commit         -> dist/zgent-<os>-<arch>-dev
  bun run build:darwin-arm64      macOS Apple Silicon          -> dist/zgent-darwin-arm64
  bun run build:darwin-x64        macOS Intel                  -> dist/zgent-darwin-x64
  bun run build:linux-x64         Linux x86_64, glibc          -> dist/zgent-linux-x64
  bun run build:linux-arm64       Linux arm64, glibc           -> dist/zgent-linux-arm64
  bun run build:linux-x64-musl    Linux x86_64, musl (Alpine)  -> dist/zgent-linux-x64-musl
  bun run build:linux-arm64-musl  Linux arm64, musl (Alpine)   -> dist/zgent-linux-arm64-musl
  ./build-image.sh                Build the musl binary and the Docker image

Options:
  --dev                  Stamp the version with build time and commit
  --outfile=<path>       Output path (default: dist/zgent-<os>-<arch>[-musl][-dev])
  --bun-target=<target>  Cross-compile target, e.g. bun-linux-x64-musl-baseline
  --feature=<FLAG>       Enable an extra feature flag (repeatable)
  -h, --help             Show this help

Notes:
  The output is one file; copy it to a machine with the same OS/CPU and run it.
  Config lives in ~/.zgent (override with CLAUDE_CONFIG_DIR).
  RIPGREP_BINARY=<path> overrides the ripgrep binary that gets embedded.
`

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(USAGE)
  process.exit(0)
}

// `version` is zgent's own release version. `claudeCodeVersion` is the upstream
// Claude Code release this source tree tracks; it is reported wherever Anthropic
// services, the Agent SDK or IDE extensions interpret the version as a Claude
// Code version.
const pkg = await Bun.file(new URL('../package.json', import.meta.url)).json() as {
  name: string
  version: string
  claudeCodeVersion: string
}

const args = process.argv.slice(2)
// `--dev` only stamps the version and enables development-mode runtime
// behavior; every build compiles the same feature set.
const dev = args.includes('--dev')

const enabledFeatures = [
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

// `--feature=NAME` adds a flag outside the standard set for local experiments.
const featureSet = new Set<string>(enabledFeatures)
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i]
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

// Allow cross-compilation: --bun-target=bun-linux-x64-baseline etc.
const bunTargetArg = args.find(a => a.startsWith('--bun-target='))
const bunTarget = bunTargetArg ? bunTargetArg.slice('--bun-target='.length) : 'bun'

// Output names carry OS and CPU (zgent-darwin-arm64, zgent-linux-x64-musl…) so
// a copied binary cannot be mistaken for another platform's build.
function defaultOutfile(): string {
  const platformKey = targetPlatformKey(bunTarget) ?? 'unknown'
  const musl = bunTarget.includes('-musl') ? '-musl' : ''
  const suffix = dev ? '-dev' : ''
  return `./dist/zgent-${platformKey}${musl}${suffix}`
}

const outfileArg = args.find(a => a.startsWith('--outfile='))
const outfile = outfileArg
  ? outfileArg.slice('--outfile='.length)
  : defaultOutfile()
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
  'MACRO.CLAUDE_CODE_VERSION': JSON.stringify(pkg.claudeCodeVersion),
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


// Ripgrep is embedded in the executable as a Bun asset and extracted to disk on
// first use (src/utils/embeddedRipgrep.ts), so a copied binary works on
// machines without rg. The binaries come from the Agent SDK's vendor directory,
// which is pinned by bun.lock and statically linked on Linux (glibc and musl).
const ripgrepVendorDirs: Record<string, string> = {
  'darwin-arm64': 'arm64-darwin',
  'darwin-x64': 'x64-darwin',
  'linux-arm64': 'arm64-linux',
  'linux-x64': 'x64-linux',
  'windows-arm64': 'arm64-win32',
  'windows-x64': 'x64-win32',
}

function targetPlatformKey(target: string): string | null {
  if (target === 'bun') {
    const platform = process.platform === 'win32' ? 'windows' : process.platform
    return `${platform}-${process.arch}`
  }
  const match = /^bun-(darwin|linux|windows)-(x64|arm64)/.exec(target)
  return match ? `${match[1]}-${match[2]}` : null
}

/**
 * Copies the target's ripgrep to `.cache/ripgrep/<platform>/` under the name
 * `rg`/`rg.exe`, which is the asset name the runtime looks for.
 * RIPGREP_BINARY overrides the source binary.
 */
function stageRipgrep(target: string): string {
  const platformKey = targetPlatformKey(target)
  const vendorDir = platformKey ? ripgrepVendorDirs[platformKey] : undefined
  if (!platformKey || !vendorDir) {
    throw new Error(`[build] no ripgrep available for target ${target}`)
  }
  const binaryName = platformKey.startsWith('windows') ? 'rg.exe' : 'rg'
  const source =
    process.env.RIPGREP_BINARY ??
    resolve(
      'node_modules/@anthropic-ai/claude-agent-sdk/vendor/ripgrep',
      vendorDir,
      binaryName,
    )
  if (!existsSync(source)) {
    throw new Error(
      `[build] ripgrep not found at ${source}; run \`bun install\` or set RIPGREP_BINARY`,
    )
  }
  const stagedDir = resolve('.cache', 'ripgrep', platformKey)
  mkdirSync(stagedDir, { recursive: true })
  const staged = join(stagedDir, binaryName)
  copyFileSync(source, staged)
  chmodSync(staged, 0o755)
  return staged
}

const stagedRipgrep = stageRipgrep(bunTarget)

const cmd = [
  'bun',
  'build',
  './src/entrypoints/cli.tsx',
  stagedRipgrep,
  '--compile',
  '--target',
  bunTarget,
  '--format',
  'esm',
  '--outfile',
  outfile,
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

chmodSync(outfile, 0o755)

// Earlier builds produced `{outfile}.bin` plus a shell wrapper at `{outfile}`.
// The executable now defaults to ~/.zgent on its own, so drop the stale copy.
const legacyBinFile = `${outfile}.bin`
if (existsSync(legacyBinFile)) {
  unlinkSync(legacyBinFile)
  console.log(`Removed legacy ${legacyBinFile}`)
}

console.log(`Built ${outfile} (target: ${bunTarget}, config: ~/.zgent)`)
