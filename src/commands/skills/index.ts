import type { Command } from '../../commands.js'

const skills = {
  type: 'local-jsx',
  immediate: true,
  name: 'skills',
  description: 'List available skills',
  load: () => import('./skills.js'),
} satisfies Command

export default skills
