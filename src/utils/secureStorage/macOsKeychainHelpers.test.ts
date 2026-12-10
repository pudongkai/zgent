import { afterEach, describe, expect, test } from 'bun:test'
import { createHash } from 'crypto'
import { homedir } from 'os'
import { join } from 'path'
import { getMacOsKeychainStorageServiceName } from './macOsKeychainHelpers.js'

const originalConfigDir = process.env.CLAUDE_CONFIG_DIR

function pathHash(dir: string): string {
  return createHash('sha256').update(dir).digest('hex').substring(0, 8)
}

afterEach(() => {
  if (originalConfigDir === undefined) {
    delete process.env.CLAUDE_CONFIG_DIR
  } else {
    process.env.CLAUDE_CONFIG_DIR = originalConfigDir
  }
})

describe('getMacOsKeychainStorageServiceName', () => {
  test('default ~/.zgent gets the same suffix as an explicit CLAUDE_CONFIG_DIR', () => {
    const zgentDir = join(homedir(), '.zgent')
    process.env.CLAUDE_CONFIG_DIR = zgentDir
    const explicit = getMacOsKeychainStorageServiceName()
    delete process.env.CLAUDE_CONFIG_DIR
    const implicit = getMacOsKeychainStorageServiceName()
    expect(implicit).toBe(explicit)
    expect(implicit.endsWith(`-${pathHash(zgentDir)}`)).toBe(true)
  })

  test('the official ~/.claude dir keeps the unsuffixed service name', () => {
    process.env.CLAUDE_CONFIG_DIR = join(homedir(), '.claude')
    expect(getMacOsKeychainStorageServiceName('-credentials')).toMatch(
      /^Claude Code.*-credentials$/,
    )
  })
})
