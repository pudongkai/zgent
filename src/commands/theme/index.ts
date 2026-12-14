import type { Command } from '../../commands.js'

const theme = {
  type: 'local-jsx',
  immediate: true,
  name: 'theme',
  description: 'Change the theme',
  load: () => import('./theme.js'),
} satisfies Command

export default theme
