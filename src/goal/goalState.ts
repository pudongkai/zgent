// Goal-loop state for the /goal feature. A module singleton because the
// goal belongs to the process-wide session: the ProposeGoal tool, the /goal
// command, and the Stop-hook evaluator all coordinate through it.

export type GoalStatus =
  | 'none'
  | 'proposed'
  | 'active'
  | 'achieved'
  | 'limit_reached'

export type GoalState = {
  goal: string
  verification: string | undefined
  status: GoalStatus
  iteration: number
  maxIterations: number
  startedAt: string | undefined
  lastReason: string | undefined
}

// Safety net against an unachievable goal burning tokens forever. The
// evaluator hook removes itself when the cap is hit.
const MAX_GOAL_ITERATIONS = 20

function initialState(): GoalState {
  return {
    goal: '',
    verification: undefined,
    status: 'none',
    iteration: 0,
    maxIterations: MAX_GOAL_ITERATIONS,
    startedAt: undefined,
    lastReason: undefined,
  }
}

let state: GoalState = initialState()

export function getGoalState(): GoalState {
  return state
}

export function proposeGoal(
  goal: string,
  verification: string | undefined,
): void {
  state = {
    ...initialState(),
    goal,
    verification,
    status: 'proposed',
  }
}

export function activateGoal(): void {
  state = {
    ...state,
    status: 'active',
    iteration: 0,
    startedAt: new Date().toISOString(),
    lastReason: undefined,
  }
}

export function incrementGoalIteration(): void {
  state = { ...state, iteration: state.iteration + 1 }
}

export function setGoalLastReason(reason: string | undefined): void {
  state = { ...state, lastReason: reason }
}

export function setGoalStatus(status: GoalStatus): void {
  state = { ...state, status }
}

export function resetGoalState(): void {
  state = initialState()
}