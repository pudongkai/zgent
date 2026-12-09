/**
 * Row selection and tree shape for CoordinatorTaskPanel (the agent list
 * below the prompt input). Pure functions over AppState.tasks so the panel,
 * the footer row count and the footer key handlers resolve the same rows.
 *
 * The tree is centered on the agent being viewed: on the main session only
 * top-level agents are listed (descendants collapse into a "(+N)" suffix);
 * while viewing agent X the panel lists X's ancestor chain, X's siblings and
 * X's direct children.
 */

import figures from 'figures'
import { getIsNonInteractiveSession } from '../bootstrap/state.js'
import type { AppState } from '../state/AppState.js'
import { isTerminalTaskStatus } from '../Task.js'
import {
  isPanelAgentTask,
  type LocalAgentTaskState,
} from '../tasks/LocalAgentTask/LocalAgentTask.js'
import { formatDuration, formatNumber } from '../utils/format.js'

type Tasks = AppState['tasks']

/** Panel rows shown at once; the rest scroll behind "↑/↓ N more". */
export const PANEL_WINDOW_SIZE = 5

/** The panel only exists in the interactive REPL. */
export function isCoordinatorPanelEnabled(): boolean {
  return !getIsNonInteractiveSession()
}

/** Still listed (not dismissed with x, which sets evictAfter to 0). */
function isPresentPanelAgent(task: unknown): task is LocalAgentTaskState {
  return isPanelAgentTask(task) && task.evictAfter !== 0
}

/**
 * A finished background agent. Its result is delivered as a notification and
 * stays reachable from /tasks, so it leaves the panel right away unless it is
 * on the viewing chain.
 */
function isParkedBackgroundAgent(task: unknown): boolean {
  return (
    isPanelAgentTask(task) &&
    task.status === 'completed' &&
    task.isBackgrounded === true
  )
}

/** The viewed agent plus all of its listed ancestors. */
export function getViewingChain(
  tasks: Tasks,
  viewingAgentTaskId: string | undefined,
): Set<string> {
  const chain = new Set<string>()
  const viewed = viewingAgentTaskId ? tasks[viewingAgentTaskId] : undefined
  let current = isPanelAgentTask(viewed) ? viewed : undefined
  while (current && !chain.has(current.id)) {
    chain.add(current.id)
    const parentId = current.parentAgentId
    const parent = parentId !== undefined ? tasks[parentId] : undefined
    current = isPresentPanelAgent(parent) ? parent : undefined
  }
  return chain
}

/**
 * Nearest ancestor that has a row of its own. Parked ancestors are skipped
 * (unless on the viewing chain) so their children attach one level higher;
 * a missing ancestor makes the agent top-level.
 */
export function getVisibleParentId(
  tasks: Tasks,
  task: LocalAgentTaskState,
  viewingChain: Set<string>,
): string | undefined {
  const seen = new Set<string>()
  let parentId = task.parentAgentId
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId)
    const parent = tasks[parentId]
    if (!isPresentPanelAgent(parent)) return undefined
    if (!isParkedBackgroundAgent(parent) || viewingChain.has(parentId)) {
      return parentId
    }
    parentId = parent.parentAgentId
  }
  return undefined
}

/** Number of visible ancestors, i.e. the indentation level of the row. */
export function getTreeDepth(
  tasks: Tasks,
  task: LocalAgentTaskState,
  viewingChain: Set<string>,
): number {
  let depth = 0
  const seen = new Set<string>()
  let parentId = getVisibleParentId(tasks, task, viewingChain)
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId)
    depth++
    const parent = tasks[parentId]
    parentId = isPanelAgentTask(parent)
      ? getVisibleParentId(tasks, parent, viewingChain)
      : undefined
  }
  return depth
}

/** Descendants of agentId that are not expanded, shown as "(+N)". */
export function countHiddenDescendants(
  tasks: Tasks,
  agentId: string,
  viewingChain: Set<string>,
): number {
  let total = 0
  for (const task of Object.values(tasks)) {
    if (!isPresentPanelAgent(task) || isParkedBackgroundAgent(task)) continue
    const seen = new Set<string>()
    let ancestorId = getVisibleParentId(tasks, task, viewingChain)
    while (ancestorId && !seen.has(ancestorId)) {
      if (ancestorId === agentId) {
        total++
        break
      }
      seen.add(ancestorId)
      const ancestor = tasks[ancestorId]
      ancestorId = isPanelAgentTask(ancestor)
        ? getVisibleParentId(tasks, ancestor, viewingChain)
        : undefined
    }
  }
  return total
}

function isListedAgent(
  tasks: Tasks,
  task: unknown,
  viewingChain: Set<string>,
  focusIds: { viewedId?: string; viewedParentId?: string },
): task is LocalAgentTaskState {
  if (!isPanelAgentTask(task)) return false
  const onChain = viewingChain.has(task.id)
  if (task.evictAfter === 0 && !onChain) return false
  if (isParkedBackgroundAgent(task) && !onChain) return false
  const parentId = getVisibleParentId(tasks, task, viewingChain)
  return (
    onChain ||
    parentId === focusIds.viewedId ||
    parentId === focusIds.viewedParentId
  )
}

/**
 * Agent rows in display order: grouped under their visible parent, siblings
 * by start time, flattened depth-first.
 */
export function getVisibleAgentTasks(
  tasks: Tasks,
  viewingAgentTaskId: string | undefined,
): LocalAgentTaskState[] {
  const viewed = viewingAgentTaskId ? tasks[viewingAgentTaskId] : undefined
  const viewingChain = getViewingChain(tasks, viewingAgentTaskId)
  const focusIds = isPanelAgentTask(viewed)
    ? {
        viewedId: viewed.agentId,
        viewedParentId: getVisibleParentId(tasks, viewed, viewingChain),
      }
    : {}
  const listed = Object.values(tasks).filter(task =>
    isListedAgent(tasks, task, viewingChain, focusIds),
  )
  const listedIds = new Set(listed.map(task => task.id))
  const childrenByParent = new Map<string | undefined, LocalAgentTaskState[]>()
  for (const task of listed) {
    const parentId = getVisibleParentId(tasks, task, viewingChain)
    const groupKey =
      parentId !== undefined && listedIds.has(parentId) ? parentId : undefined
    const group = childrenByParent.get(groupKey)
    if (group) group.push(task)
    else childrenByParent.set(groupKey, [task])
  }
  for (const group of childrenByParent.values()) {
    group.sort((a, b) => a.startTime - b.startTime)
  }
  const ordered: LocalAgentTaskState[] = []
  const appendSubtree = (parentId: string | undefined): void => {
    for (const task of childrenByParent.get(parentId) ?? []) {
      ordered.push(task)
      appendSubtree(task.id)
    }
  }
  appendSubtree(undefined)
  return ordered
}

/** True when the viewed agent is one the panel manages. */
export function isViewingPanelAgent(
  tasks: Tasks,
  viewingAgentTaskId: string | undefined,
): boolean {
  return (
    viewingAgentTaskId !== undefined &&
    isPanelAgentTask(tasks[viewingAgentTaskId])
  )
}

/**
 * Selectable panel rows: the agent rows plus the "main" row. The main row is
 * kept while viewing an agent even when no other agent is listed, so the user
 * can always get back to the main session.
 */
export function getCoordinatorRowCount(state: AppState): number {
  const agentRows = getVisibleAgentTasks(
    state.tasks,
    state.viewingAgentTaskId,
  ).length
  const viewing = isViewingPanelAgent(state.tasks, state.viewingAgentTaskId)
  return agentRows > 0 || viewing ? agentRows + 1 : 0
}

/** Running agents count as stoppable; finished ones can only be cleared. */
export function isStoppableAgent(task: LocalAgentTaskState): boolean {
  return !isTerminalTaskStatus(task.status)
}

export function isStoppablePanelAgent(task: unknown): boolean {
  return isPresentPanelAgent(task) && isStoppableAgent(task)
}

export type AgentStatusParts = {
  elapsed: string
  tokenText: string
  queuedText: string
  queuedCount: number
}

/** Right-aligned status column: "1m 2s · ↑ 3.4k tokens · 2 queued". */
export function getAgentStatusParts(
  task: LocalAgentTaskState,
  now: number,
  hasRegisteredName: boolean,
): AgentStatusParts {
  const queuedCount = task.pendingMessages.length
  const queuedText = queuedCount > 0 ? `${queuedCount} queued` : ''
  const tokenCount = task.progress?.tokenCount
  const arrow = task.progress?.lastActivity
    ? figures.arrowDown
    : figures.arrowUp
  const tokenText =
    tokenCount !== undefined && tokenCount > 0
      ? `${arrow} ${formatNumber(tokenCount)} tokens`
      : ''
  // A finished named agent can still be resumed with SendMessage.
  if (task.status === 'completed' && hasRegisteredName) {
    return { elapsed: 'idle', tokenText: '', queuedText, queuedCount }
  }
  const pausedMs = task.totalPausedMs ?? 0
  const endTime = isStoppableAgent(task)
    ? now
    : (task.endTime ?? task.startTime)
  const elapsedMs = Math.max(0, endTime - task.startTime - pausedMs)
  return {
    elapsed: formatDuration(elapsedMs),
    tokenText,
    queuedText,
    queuedCount,
  }
}

export function formatStatusText(parts: AgentStatusParts): string {
  return [parts.elapsed, parts.tokenText, parts.queuedText]
    .filter(Boolean)
    .join(' · ')
}

export type PanelWindow = {
  windowStart: number
  windowEnd: number
  moreAbove: number
  moreBelow: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

/** Scroll window that keeps the focused row as the last visible one. */
export function getPanelWindow(
  focusedIndex: number,
  rowCount: number,
  windowSize: number,
): PanelWindow {
  const windowStart = clamp(
    focusedIndex - windowSize + 1,
    0,
    Math.max(0, rowCount - windowSize),
  )
  const windowEnd = Math.min(windowStart + windowSize, rowCount)
  return {
    windowStart,
    windowEnd,
    moreAbove: windowStart,
    moreBelow: rowCount - windowEnd,
  }
}
