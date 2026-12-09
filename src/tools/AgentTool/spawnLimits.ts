// Spawn governance for subagents. Caps concurrent and cumulative spawns per
// process and limits nesting depth, so a runaway delegation chain cannot
// consume the whole machine or recurse without bound. Counters are
// process-wide: one CLI process is one session.

const MAX_CONCURRENT_SPAWNS = 20
const MAX_SESSION_SPAWNS = 200
const MAX_SPAWN_DEPTH = 3

let activeSpawns = 0
let sessionSpawns = 0

export type SpawnLimitReason = 'concurrent' | 'session' | 'depth'

export function getSpawnLimitReason(
  depth: number | undefined,
): SpawnLimitReason | null {
  if (depth !== undefined && depth >= MAX_SPAWN_DEPTH) {
    return 'depth'
  }
  if (activeSpawns >= MAX_CONCURRENT_SPAWNS) {
    return 'concurrent'
  }
  if (sessionSpawns >= MAX_SESSION_SPAWNS) {
    return 'session'
  }
  return null
}

export function describeSpawnLimit(reason: SpawnLimitReason): string {
  switch (reason) {
    case 'depth':
      return `Subagent spawn depth limit reached (max ${MAX_SPAWN_DEPTH}). Complete the task directly with your tools instead of spawning further agents.`
    case 'concurrent':
      return `Concurrent subagent limit reached (max ${MAX_CONCURRENT_SPAWNS}). Wait for existing agents to finish before spawning more.`
    case 'session':
      return `Session subagent limit reached (max ${MAX_SESSION_SPAWNS} spawns). Start a new session to continue spawning agents.`
  }
}

export function acquireSpawnSlot(): void {
  activeSpawns++
  sessionSpawns++
}

export function releaseSpawnSlot(): void {
  activeSpawns = Math.max(0, activeSpawns - 1)
}

export function getSpawnStats(): { active: number; sessionTotal: number } {
  return { active: activeSpawns, sessionTotal: sessionSpawns }
}