import { describe, expect, test } from 'bun:test'
import type { AppState } from '../state/AppState.js'
import {
  enterTeammateView,
  exitTeammateView,
} from '../state/teammateViewHelpers.js'
import {
  type LocalAgentTaskState,
  unregisterAgentForeground,
} from '../tasks/LocalAgentTask/LocalAgentTask.js'
import { evictTerminalTask, PANEL_GRACE_MS } from '../utils/task/framework.js'
import { getVisibleAgentTasks } from './coordinatorPanelTree.js'

type Tasks = AppState['tasks']

function agent(
  id: string,
  overrides: Partial<LocalAgentTaskState> = {},
): LocalAgentTaskState {
  return {
    id,
    type: 'local_agent',
    status: 'running',
    description: id,
    startTime: 1,
    outputFile: `/tmp/${id}`,
    outputOffset: 0,
    notified: false,
    agentId: id,
    prompt: '',
    agentType: 'general-purpose',
    retrieved: false,
    lastReportedToolCount: 0,
    lastReportedTokenCount: 0,
    isBackgrounded: false,
    pendingMessages: [],
    retain: false,
    diskLoaded: false,
    ...overrides,
  } as LocalAgentTaskState
}

/** Minimal store: updaters run against a plain AppState-shaped object. */
function createStore(tasks: Tasks, viewingAgentTaskId?: string) {
  let state = {
    tasks,
    viewingAgentTaskId,
    viewSelectionMode: viewingAgentTaskId ? 'viewing-agent' : 'none',
  } as unknown as AppState
  const setAppState = (updater: (prev: AppState) => AppState) => {
    state = updater(state)
  }
  return { get: () => state, setAppState }
}

function visibleIds(state: AppState): string[] {
  return getVisibleAgentTasks(state.tasks, state.viewingAgentTaskId).map(
    t => t.id,
  )
}

describe('finished foreground agent', () => {
  test('stays listed during the grace period, then is evicted', () => {
    const store = createStore({ a: agent('a') })
    const before = Date.now()
    unregisterAgentForeground('a', store.setAppState)
    const task = store.get().tasks.a as LocalAgentTaskState
    expect(task.status).toBe('completed')
    expect(task.notified).toBe(true)
    expect(task.evictAfter).toBeGreaterThanOrEqual(before + PANEL_GRACE_MS)
    expect(visibleIds(store.get())).toEqual(['a'])

    evictTerminalTask('a', store.setAppState)
    expect(visibleIds(store.get())).toEqual(['a'])

    store.setAppState(prev => ({
      ...prev,
      tasks: { ...prev.tasks, a: { ...task, evictAfter: Date.now() - 1 } },
    }))
    evictTerminalTask('a', store.setAppState)
    expect(store.get().tasks.a).toBeUndefined()
    expect(visibleIds(store.get())).toEqual([])
  })

  test('nested child is listed on its own after its parent is evicted', () => {
    const expired = Date.now() - 1
    const finished = { status: 'completed', notified: true } as const
    const store = createStore({
      p: agent('p', { ...finished, evictAfter: expired }),
      c: agent('c', { ...finished, parentAgentId: 'p', evictAfter: expired }),
    })
    expect(visibleIds(store.get())).toEqual(['p'])
    evictTerminalTask('p', store.setAppState)
    expect(visibleIds(store.get())).toEqual(['c'])
    evictTerminalTask('c', store.setAppState)
    expect(visibleIds(store.get())).toEqual([])
  })
})

describe('finished background agent', () => {
  test('leaves the list as soon as it completes', () => {
    const tasks = {
      b: agent('b', {
        status: 'completed',
        isBackgrounded: true,
        notified: true,
        evictAfter: Date.now() + PANEL_GRACE_MS,
      }),
    }
    expect(getVisibleAgentTasks(tasks, undefined)).toEqual([])
  })

  test('failed background agent keeps its row for the grace period', () => {
    const tasks = {
      b: agent('b', {
        status: 'failed',
        isBackgrounded: true,
        notified: true,
        evictAfter: Date.now() + PANEL_GRACE_MS,
      }),
    }
    expect(getVisibleAgentTasks(tasks, undefined).map(t => t.id)).toEqual([
      'b',
    ])
  })
})

describe('viewed agent', () => {
  test('is kept while viewed and gets a grace period after leaving', () => {
    const store = createStore({ a: agent('a') })
    enterTeammateView('a', store.setAppState)
    unregisterAgentForeground('a', store.setAppState)
    const viewed = store.get().tasks.a as LocalAgentTaskState
    expect(viewed.status).toBe('completed')
    expect(viewed.evictAfter).toBeUndefined()
    evictTerminalTask('a', store.setAppState)
    expect(visibleIds(store.get())).toEqual(['a'])

    exitTeammateView(store.setAppState)
    const released = store.get().tasks.a as LocalAgentTaskState
    expect(store.get().viewingAgentTaskId).toBeUndefined()
    expect(released.retain).toBe(false)
    expect(released.evictAfter).toBeGreaterThan(Date.now())
    expect(visibleIds(store.get())).toEqual(['a'])
  })

  test('dismissed agent (evictAfter 0) is hidden unless viewed', () => {
    const tasks = {
      a: agent('a', { status: 'completed', notified: true, evictAfter: 0 }),
    }
    expect(getVisibleAgentTasks(tasks, undefined)).toEqual([])
    expect(getVisibleAgentTasks(tasks, 'a').map(t => t.id)).toEqual(['a'])
  })
})
