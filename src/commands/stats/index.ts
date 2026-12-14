import type { Command } from '../../commands.js'

const stats = {
  type: 'local-jsx',
  immediate: true,
  name: 'stats',
  description: 'Show your zgent usage statistics and activity',
  load: () => import('./stats.js'),
} satisfies Command

export default stats
