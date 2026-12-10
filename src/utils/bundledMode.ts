/**
 * Detects if the current runtime is Bun.
 * Returns true when:
 * - Running a JS file via the `bun` command
 * - Running a Bun-compiled standalone executable
 */
export function isRunningWithBun(): boolean {
  // https://bun.com/guides/util/detect-bun
  return process.versions.bun !== undefined
}

/**
 * Detects if running as a Bun-compiled standalone executable.
 * The entry module of a compiled binary lives in Bun's virtual filesystem
 * (`/$bunfs/` on POSIX, `B:/~BUN/` on Windows). Embedded files are checked as
 * well for builds that embed assets.
 */
export function isInBundledMode(): boolean {
  if (typeof Bun === 'undefined') {
    return false
  }
  const entry = Bun.main.replaceAll('\\', '/')
  if (entry.startsWith('/$bunfs/') || entry.includes('/~BUN/')) {
    return true
  }
  return Array.isArray(Bun.embeddedFiles) && Bun.embeddedFiles.length > 0
}
