import type { Command } from '../../commands.js'

export default {
  type: 'local-jsx',
  immediate: true,
  name: 'usage',
  description: 'Show plan usage limits',
  availability: ['claude-ai'],
  load: () => import('./usage.js'),
} satisfies Command
