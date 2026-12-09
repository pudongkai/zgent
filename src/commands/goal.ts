import {
  activateGoalEvaluation,
  deactivateGoalEvaluation,
} from '../goal/goalEvaluator.js'
import {
  getGoalState,
  proposeGoal,
  resetGoalState,
} from '../goal/goalState.js'
import type { Command, LocalCommandCall } from '../types/command.js'

function statusText(): string {
  const state = getGoalState()
  switch (state.status) {
    case 'none':
      return 'No goal set. Ask the model to propose one (ProposeGoal tool), or set one directly: /goal <goal text>.'
    case 'proposed':
      return [
        `Proposed goal: "${state.goal}"`,
        state.verification
          ? `Verification criteria: ${state.verification}`
          : undefined,
        '/goal approve to activate the evaluation loop, /goal stop to discard.',
      ]
        .filter(Boolean)
        .join('\n')
    case 'active':
      return [
        `Active goal: "${state.goal}"`,
        `Evaluations: ${state.iteration}/${state.maxIterations}`,
        state.lastReason
          ? `Last evaluation: ${state.lastReason}`
          : undefined,
        'The session keeps working until an independent evaluator confirms the goal is met. /goal stop to cancel.',
      ]
        .filter(Boolean)
        .join('\n')
    case 'achieved':
      return `Goal achieved: "${state.goal}" (confirmed after ${state.iteration} evaluation(s)).`
    case 'limit_reached':
      return `Goal iteration limit reached (${state.maxIterations}): "${state.goal}". The evaluator stopped checking. /goal stop to clear, or set a new goal.`
  }
}

const call: LocalCommandCall = async (args, context) => {
  const state = getGoalState()
  const trimmed = args.trim()

  if (trimmed === 'stop') {
    if (state.status !== 'active' && state.status !== 'proposed') {
      return { type: 'text', value: 'No goal to stop.' }
    }
    if (state.status === 'active') {
      deactivateGoalEvaluation(context)
    }
    resetGoalState()
    return { type: 'text', value: 'Goal stopped and cleared.' }
  }

  if (trimmed === 'approve' || trimmed === 'yes') {
    if (state.status === 'active') {
      return { type: 'text', value: 'A goal is already active.' }
    }
    if (state.status !== 'proposed') {
      return {
        type: 'text',
        value:
          'No goal has been proposed. Ask the model to propose one, or set one directly: /goal <goal text>.',
      }
    }
    activateGoalEvaluation(context)
    return {
      type: 'text',
      value: `Goal approved: "${state.goal}". The session will keep working until an independent evaluator confirms it is met. /goal stop to cancel.`,
    }
  }

  if (trimmed.length > 0) {
    if (state.status === 'active') {
      return {
        type: 'text',
        value: 'A goal is already active. /goal stop first.',
      }
    }
    proposeGoal(trimmed, undefined)
    activateGoalEvaluation(context)
    return {
      type: 'text',
      value: `Goal set: "${trimmed}". The session will keep working until an independent evaluator confirms it is met. /goal stop to cancel.`,
    }
  }

  return { type: 'text', value: statusText() }
}

const goal = {
  type: 'local',
  name: 'goal',
  description: 'Show, approve, set, or stop the session goal loop',
  argumentHint: '[approve|stop|<goal text>]',
  supportsNonInteractive: true,
  load: () => Promise.resolve({ call }),
} satisfies Command

export default goal