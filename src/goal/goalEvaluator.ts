// The goal evaluation loop. On /goal approval a session Stop hook is
// registered; every time the main agent tries to stop, the hook runs an
// independent evaluator agent (via execAgentHook) that checks whether the
// goal is met. Not met → the hook blocks the stop and the query loop
// continues with the goal as the blocking message. Met or iteration cap →
// the hook removes itself and the agent stops normally.

import { getSessionId } from '../bootstrap/state.js'
import type { ToolUseContext } from '../Tool.js'
import type { Message } from '../types/message.js'
import { execAgentHook } from '../utils/hooks/execAgentHook.js'
import {
  addFunctionHook,
  removeFunctionHook,
} from '../utils/hooks/sessionHooks.js'
import {
  activateGoal,
  getGoalState,
  incrementGoalIteration,
  setGoalLastReason,
  setGoalStatus,
} from './goalState.js'

const GOAL_HOOK_ID = 'goal-evaluator'

// The evaluator agent gets up to EVALUATOR_TIMEOUT_S; the wrapping function
// hook needs a larger budget so it never aborts the evaluation mid-run.
const EVALUATOR_TIMEOUT_S = 300
const GOAL_HOOK_TIMEOUT_MS = 330_000

function buildEvaluatorPrompt(
  goal: string,
  verification: string | undefined,
): string {
  const lines = [
    'Verify whether the following goal has been achieved by the work in this session so far:',
    '',
    `Goal: ${goal}`,
  ]
  if (verification) {
    lines.push(`Verification criteria: ${verification}`)
  }
  lines.push(
    '',
    'Inspect the codebase and the conversation to decide. If the goal is achieved, return ok: true. If it is not achieved, return ok: false with a reason describing exactly what is still missing.',
  )
  return lines.join('\n')
}

function goalSessionId(context: ToolUseContext): string {
  return context.agentId ?? getSessionId()
}

export function activateGoalEvaluation(context: ToolUseContext): void {
  const { goal } = getGoalState()
  activateGoal()
  addFunctionHook(
    context.setAppState,
    goalSessionId(context),
    'Stop',
    '', // No matcher - applies to all Stop events
    async (messages: Message[], signal?: AbortSignal) =>
      runGoalEvaluation(context, messages, signal),
    `Goal not yet met — keep working toward it: ${goal}`,
    { timeout: GOAL_HOOK_TIMEOUT_MS, id: GOAL_HOOK_ID },
  )
}

export function deactivateGoalEvaluation(context: ToolUseContext): void {
  removeFunctionHook(
    context.setAppState,
    goalSessionId(context),
    'Stop',
    GOAL_HOOK_ID,
  )
}

async function runGoalEvaluation(
  context: ToolUseContext,
  messages: Message[],
  signal: AbortSignal | undefined,
): Promise<boolean> {
  const state = getGoalState()
  if (state.status !== 'active') {
    return true
  }

  if (state.iteration >= state.maxIterations) {
    setGoalStatus('limit_reached')
    deactivateGoalEvaluation(context)
    context.addNotification?.({
      key: 'goal-limit',
      text: `Goal iteration limit (${state.maxIterations}) reached — evaluation stopped. Review with /goal.`,
      priority: 'immediate',
      color: 'warning',
    })
    return true
  }

  incrementGoalIteration()

  const result = await execAgentHook(
    {
      type: 'agent',
      prompt: buildEvaluatorPrompt(state.goal, state.verification),
      timeout: EVALUATOR_TIMEOUT_S,
      // The default small/fast model may be unavailable or gated in some
      // deployments; the main loop model is proven to work for this session.
      model: context.options.mainLoopModel,
    },
    'goal-evaluator',
    'Stop',
    '{}',
    signal ?? new AbortController().signal,
    context,
    undefined,
    messages,
  )

  if (result.outcome === 'blocking') {
    setGoalLastReason(result.blockingError?.blockingError)
    return false
  }

  if (result.outcome === 'success') {
    setGoalStatus('achieved')
    deactivateGoalEvaluation(context)
    context.addNotification?.({
      key: 'goal-achieved',
      text: 'Goal achieved — the evaluator confirmed it. The goal loop stopped.',
      priority: 'immediate',
      color: 'success',
    })
    return true
  }

  // cancelled / non_blocking_error: fail open — never block a stop on an
  // evaluator malfunction.
  return true
}