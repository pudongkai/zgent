/**
 * Version line printed by `--version`. MACRO.VERSION is zgent's own release
 * version (dev builds append build time and commit).
 *
 * Evaluated lazily because the entrypoint installs its MACRO fallback for
 * unbundled runs after static imports are evaluated.
 */
export function formatVersionLine(): string {
  return `${MACRO.VERSION} (zgent)`
}
