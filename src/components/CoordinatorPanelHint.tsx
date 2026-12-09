/**
 * Footer hint shown in place of the left footer while a CoordinatorTaskPanel
 * row is selected: what Enter / x / ↑↓ do for that row.
 */

import * as React from 'react';
import { useTerminalSize } from '../hooks/useTerminalSize.js';
import { Text } from '../ink.js';
import { useShortcutDisplay } from '../keybindings/useShortcutDisplay.js';
import { useAppState } from '../state/AppState.js';
import type { LocalAgentTaskState } from '../tasks/LocalAgentTask/LocalAgentTask.js';
import { count } from '../utils/array.js';
import { isStoppableAgent, isStoppablePanelAgent, getVisibleAgentTasks } from './coordinatorPanelTree.js';
import { Byline } from './design-system/Byline.js';
import { KeyboardShortcutHint } from './design-system/KeyboardShortcutHint.js';

// Below this width the "stop all agents" hint is dropped to keep the row on one line.
const STOP_ALL_MIN_COLUMNS = 90;
const SELECT_SHORTCUT = '↑/↓';
type HintEntry = {
  shortcut: string;
  action: string;
};
type HintKeys = {
  open: string;
  close: string;
  stopAll: string;
};
type HintContext = {
  selectedTask: LocalAgentTaskState | undefined;
  mainIsCurrentView: boolean;
  selectedIsViewed: boolean;
  stoppableCount: number;
  columns: number;
};
function buildHintEntries(keys: HintKeys, context: HintContext): HintEntry[] {
  const select = {
    shortcut: SELECT_SHORTCUT,
    action: 'select'
  };
  const {
    selectedTask
  } = context;
  if (selectedTask === undefined) {
    return context.mainIsCurrentView ? [select] : [select, {
      shortcut: keys.open,
      action: 'view'
    }];
  }
  if (context.selectedIsViewed) return [select];
  const entries = [{
    shortcut: keys.open,
    action: 'view'
  }, {
    shortcut: keys.close,
    action: isStoppableAgent(selectedTask) ? 'stop' : 'clear'
  }];
  if (context.stoppableCount > 1 && context.columns >= STOP_ALL_MIN_COLUMNS) {
    entries.push({
      shortcut: keys.stopAll,
      action: 'stop all agents'
    });
  }
  return entries;
}
export function CoordinatorPanelHint(): React.ReactNode {
  const tasks = useAppState(s => s.tasks);
  const viewingAgentTaskId = useAppState(s => s.viewingAgentTaskId);
  const viewSelectionMode = useAppState(s => s.viewSelectionMode);
  const coordinatorTaskIndex = useAppState(s => s.coordinatorTaskIndex);
  const keys = {
    open: useShortcutDisplay('footer:openSelected', 'Footer', 'enter').toLowerCase(),
    close: useShortcutDisplay('footer:close', 'Footer', 'x').toLowerCase(),
    stopAll: useShortcutDisplay('chat:killAgents', 'Chat', 'ctrl+x ctrl+k').toLowerCase()
  };
  const {
    columns
  } = useTerminalSize();
  const rows = getVisibleAgentTasks(tasks, viewingAgentTaskId);
  const selectedTask = coordinatorTaskIndex >= 1 ? rows[coordinatorTaskIndex - 1] : undefined;
  const entries = buildHintEntries(keys, {
    selectedTask,
    mainIsCurrentView: coordinatorTaskIndex === 0 && viewSelectionMode !== 'viewing-agent',
    selectedIsViewed: viewSelectionMode === 'viewing-agent' && selectedTask?.id === viewingAgentTaskId,
    stoppableCount: count(Object.values(tasks), isStoppablePanelAgent),
    columns
  });
  return <Text dimColor wrap="truncate">
      <Byline>
        {entries.map(entry => <KeyboardShortcutHint key={entry.action} shortcut={entry.shortcut} action={entry.action} />)}
      </Byline>
    </Text>;
}
