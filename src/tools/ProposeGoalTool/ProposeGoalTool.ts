import { z } from 'zod/v4'
import { getGoalState, proposeGoal } from '../../goal/goalState.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { PROPOSE_GOAL_TOOL_NAME } from './constants.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    goal: z
      .string()
      .describe(
        'The completion condition to work toward, stated as a verifiable outcome (e.g. "all tests in src/ pass").',
      ),
    verification: z
      .string()
      .optional()
      .describe(
        'Optional concrete checks an independent evaluator can run to confirm the goal (e.g. "run bun test and confirm exit code 0").',
      ),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    proposed: z.boolean(),
    message: z.string(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>

type Output = z.infer<OutputSchema>

export const ProposeGoalTool = buildTool({
  name: PROPOSE_GOAL_TOOL_NAME,
  maxResultSizeChars: 4_096,
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  isEnabled() {
    return true
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly() {
    return true
  },
  async description() {
    return 'Propose a completion condition for the session to work toward until an independent evaluator confirms it is met'
  },
  async prompt() {
    return `Propose a goal for this session when the user's task has a clear, verifiable completion condition and you expect it to take multiple turns of work.

After the user approves the goal (via /goal approve), the session keeps working until an independent evaluator agent confirms the goal is met — you do not need to keep re-checking; just keep making progress toward the goal.

Rules:
- State the goal as a concrete, verifiable outcome, not a vague aspiration.
- Provide verification criteria when the outcome can be checked mechanically (tests passing, a file existing, a command succeeding).
- Propose at most one goal per session. If a goal is already proposed or active, do not call this tool again.`
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseID: string) {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: output.message,
    }
  },
  renderToolUseMessage() {
    return null
  },
  renderToolResultMessage() {
    return null
  },
  async call(
    { goal, verification }: z.infer<InputSchema>,
    toolUseContext,
  ): Promise<{ data: Output }> {
    if (toolUseContext.agentId) {
      throw new Error(
        'Goals can only be proposed from the main session, not from a subagent.',
      )
    }
    const state = getGoalState()
    if (state.status === 'active' || state.status === 'proposed') {
      throw new Error(
        `A goal is already ${state.status}. Use /goal to review or stop it before proposing a new one.`,
      )
    }
    proposeGoal(goal, verification)
    return {
      data: {
        proposed: true,
        message: `Goal proposed: "${goal}". The user can approve it with /goal approve — once approved, the session will keep working until an independent evaluator confirms the goal is met.`,
      },
    }
  },
} satisfies ToolDef<InputSchema, Output>)