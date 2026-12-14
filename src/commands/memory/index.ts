import type { Command } from '../../commands.js'

const memory: Command = {
  type: 'local-jsx',
  immediate: true,
  name: 'memory',
  description: 'Edit Claude memory files',
  load: () => import('./memory.js'),
}

export default memory
