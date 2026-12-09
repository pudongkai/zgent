import { useEffect, useRef } from 'react'
import { getCacheSharingParams } from '../commands/compact/compact.js'
import { autoCompactIfNeeded } from '../services/compact/autoCompact.js'
import { buildPostCompactMessages } from '../services/compact/compact.js'
import { resetMicrocompactState } from '../services/compact/microCompact.js'
import type { ToolUseContext } from '../Tool.js'
import type { Message } from '../types/message.js'

// Compact while the session sits idle so the next message starts from a
// smaller, cache-warm context instead of paying compaction mid-turn. The
// delay sits just under the 1h prompt-cache expiry: the compaction API call
// refreshes the cache, and the threshold check inside autoCompactIfNeeded
// keeps this a no-op when the context is already small.
const IDLE_DELAY_MS = 54 * 60_000

type SetMessages = (updater: (prev: Message[]) => Message[]) => void

export function useIdleCompaction({
  messages,
  setMessages,
  isLoading,
  getToolUseContext,
  mainLoopModel,
  addNotification,
}: {
  messages: readonly Message[]
  setMessages: SetMessages
  isLoading: boolean
  getToolUseContext: (
    messages: Message[],
    newMessages: Message[],
    abortController: AbortController,
    mainLoopModel: string,
  ) => ToolUseContext
  mainLoopModel: string
  addNotification?: (notif: {
    key: string
    text: string
    priority: 'immediate'
    color: 'warning'
  }) => void
}): void {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const inFlightRef = useRef(false)
  const pendingRef = useRef(false)
  const messagesRef = useRef(messages)
  const isLoadingRef = useRef(isLoading)
  const runRef = useRef<(() => Promise<void>) | null>(null)

  messagesRef.current = messages
  isLoadingRef.current = isLoading

  useEffect(() => {
    function clearTimer(): void {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }

    async function compact(): Promise<void> {
      if (inFlightRef.current) return
      inFlightRef.current = true
      try {
        const current = [...messagesRef.current]
        const toolUseContext = getToolUseContext(
          current,
          [],
          new AbortController(),
          mainLoopModel,
        )
        const cacheSafeParams = await getCacheSharingParams(
          toolUseContext,
          current,
        )
        const result = await autoCompactIfNeeded(
          current,
          toolUseContext,
          cacheSafeParams,
          'compact',
        )
        if (result.wasCompacted && result.compactionResult) {
          // Full compact replaces every message — old microcompact tool IDs
          // are no longer relevant.
          resetMicrocompactState()
          const compactionResult = result.compactionResult
          setMessages(() => buildPostCompactMessages(compactionResult))
          addNotification?.({
            key: 'idle-compaction',
            text: 'Context compacted while idle — your next message starts from a smaller, cache-warm context.',
            priority: 'immediate',
            color: 'warning',
          })
        }
      } catch {
        // autoCompactIfNeeded reports its own failures; a throw here means
        // setup failed (e.g. cache params). The query loop's autocompact
        // still covers the session, so stay quiet.
      } finally {
        inFlightRef.current = false
      }
    }

    function onTimerFire(): void {
      timerRef.current = null
      if (isLoadingRef.current) {
        pendingRef.current = true
        return
      }
      void compact()
    }

    // Any message activity (user input or assistant output) re-arms the
    // idle clock.
    clearTimer()
    timerRef.current = setTimeout(onTimerFire, IDLE_DELAY_MS)
    runRef.current = compact

    return () => {
      clearTimer()
      runRef.current = null
    }
  }, [
    messages.length,
    getToolUseContext,
    mainLoopModel,
    setMessages,
    addNotification,
  ])

  // Timer fired mid-turn → compact when the turn ends.
  useEffect(() => {
    if (isLoading) return
    if (!pendingRef.current) return
    pendingRef.current = false
    void runRef.current?.()
  }, [isLoading])
}