import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import * as path from 'path'
import { logForDebugging } from './debug.js'
import { getClaudeConfigHomeDir } from './envUtils.js'

/**
 * The compiled executable embeds a platform ripgrep as a Bun asset (see
 * scripts/build.ts). The OS cannot exec a file inside Bun's virtual
 * filesystem, so it is copied to disk once and reused afterwards.
 *
 * The asset name carries Bun's content hash (`rg-<hash>.` or
 * `rg-<hash>.exe`), so each distinct ripgrep build gets its own directory and
 * upgrading zgent never reuses a stale copy.
 */
const EMBEDDED_RIPGREP_NAME = /^rg-[a-z0-9]+\.(exe)?$/

type EmbeddedAsset = { name: string; size: number }

function findEmbeddedRipgrepAsset(): EmbeddedAsset | null {
  if (typeof Bun === 'undefined' || !Array.isArray(Bun.embeddedFiles)) {
    return null
  }
  for (const file of Bun.embeddedFiles) {
    const name = (file as Blob & { name?: string }).name
    if (name && EMBEDDED_RIPGREP_NAME.test(name)) {
      return { name, size: file.size }
    }
  }
  return null
}

function extractionRoots(): string[] {
  // The config dir is preferred because tmp may be mounted noexec; tmp is the
  // fallback when the home directory is read-only (e.g. locked-down containers).
  return [
    path.join(getClaudeConfigHomeDir(), 'vendor', 'ripgrep'),
    path.join(tmpdir(), `zgent-ripgrep-${process.getuid?.() ?? 'user'}`),
  ]
}

function isCompleteCopy(filePath: string, expectedSize: number): boolean {
  try {
    return statSync(filePath).size === expectedSize
  } catch {
    return false
  }
}

/**
 * Writes to a private temp name and renames into place, so concurrent zgent
 * processes never observe or execute a partially written file.
 */
function writeAtomically(
  destination: string,
  contents: Uint8Array,
  expectedSize: number,
): void {
  const tempPath = `${destination}.${process.pid}.${Date.now()}.tmp`
  try {
    writeFileSync(tempPath, contents, { mode: 0o755 })
    chmodSync(tempPath, 0o755)
    renameSync(tempPath, destination)
  } catch (error) {
    // On Windows the rename fails while another process runs the existing
    // copy; that copy is equally valid.
    if (!isCompleteCopy(destination, expectedSize)) {
      throw error
    }
  } finally {
    if (existsSync(tempPath)) {
      unlinkSync(tempPath)
    }
  }
}

function extractTo(root: string, asset: EmbeddedAsset): string {
  const binaryName = process.platform === 'win32' ? 'rg.exe' : 'rg'
  const directory = path.join(root, asset.name.replace(/\.(exe)?$/, ''))
  const destination = path.join(directory, binaryName)
  if (isCompleteCopy(destination, asset.size)) {
    return destination
  }
  mkdirSync(directory, { recursive: true })
  const source = path.join(path.dirname(Bun.main), asset.name)
  writeAtomically(destination, readFileSync(source), asset.size)
  return destination
}

/**
 * Returns an executable path for the ripgrep embedded in this binary, or null
 * when running from source or when no writable location is available.
 */
export function extractEmbeddedRipgrep(): string | null {
  const asset = findEmbeddedRipgrepAsset()
  if (!asset) {
    return null
  }
  for (const root of extractionRoots()) {
    try {
      return extractTo(root, asset)
    } catch (error) {
      logForDebugging(
        `Failed to extract embedded ripgrep to ${root}: ${(error as Error).message}`,
      )
    }
  }
  return null
}
