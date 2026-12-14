import type { Command } from '../../commands.js'

const agents = {
  type: 'local-jsx',
  immediate: true,
  name: 'agents',
  description: 'Manage agent configurations',
  load: () => import('./agents.js'),
} satisfies Command

export default agents
