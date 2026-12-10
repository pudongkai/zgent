declare const MACRO: {
  /** zgent's own release version. */
  VERSION: string
  /** Upstream Claude Code release this build tracks. */
  CLAUDE_CODE_VERSION: string
  BUILD_TIME: string
  PACKAGE_URL?: string
  NATIVE_PACKAGE_URL?: string
  FEEDBACK_CHANNEL?: string
  ISSUES_EXPLAINER?: string
  VERSION_CHANGELOG?: string
}

declare module '*.node' {
  const value: unknown
  export default value
}
