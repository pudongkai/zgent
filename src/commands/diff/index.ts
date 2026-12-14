import type { Command } from '../../commands.js'

export default {
  type: 'local-jsx',
  immediate: true,
  name: 'diff',
  description: 'View uncommitted changes and per-turn diffs',
  load: () => import('./diff.js'),
} satisfies Command
