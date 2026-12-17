import { useEffect, useRef } from 'react'
import { useNotifications } from 'src/context/notifications.js'
import { waitForServerContextLength } from 'src/services/api/openai-compatible/serverModels.js'
import { getUnknownModelContextWindowNotice } from 'src/utils/context.js'
import { getIsRemoteMode } from '../../bootstrap/state.js'

/**
 * Warns once per model when zgent had to assume a context window because the
 * model is outside the known set.
 */
export function useUnknownModelContextWindowNotification(model: string): void {
  const { addNotification } = useNotifications()
  const shownNoticeRef = useRef<string | null>(null)

  useEffect(() => {
    if (getIsRemoteMode()) {
      return
    }
    let cancelled = false
    void waitForServerContextLength().then(() => {
      if (cancelled) return
      const notice = getUnknownModelContextWindowNotice(model)
      if (notice && notice !== shownNoticeRef.current) {
        shownNoticeRef.current = notice
        addNotification({
          key: 'model-context-window-unknown',
          text: notice,
          color: 'warning',
          priority: 'high',
          timeoutMs: 15_000,
        })
      }
      if (!notice) {
        shownNoticeRef.current = null
      }
    })
    return () => {
      cancelled = true
    }
  }, [model, addNotification])
}