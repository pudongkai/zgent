import type { Command } from '../../commands.js'

const permissions = {
  type: 'local-jsx',
  immediate: true,
  name: 'permissions',
  aliases: ['allowed-tools'],
  description: 'Manage allow & deny tool permission rules',
  load: () => import('./permissions.js'),
} satisfies Command

export default permissions
