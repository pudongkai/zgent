/**
 * CoordinatorTaskPanel — the agent list rendered below the prompt footer.
 *
 * First row is always "main"; the remaining rows are sub-agents (foreground
 * and background) laid out as a tree around the agent being viewed (see
 * coordinatorPanelTree.ts). Rows are selectable from the footer (↓ from the
 * prompt) or with the mouse; Enter/click switches the view, x stops or clears.
 */

import figures from 'figures';
import * as React from 'react';
import { BLACK_CIRCLE } from '../constants/figures.js';
import { stringWidth } from '../ink/stringWidth.js';
import { Box, Text } from '../ink.js';
import { type AppState, useAppState, useSetAppState } from '../state/AppState.js';
import { enterTeammateView, exitTeammateView } from '../state/teammateViewHelpers.js';
import { isPanelAgentTask, type LocalAgentTaskState } from '../tasks/LocalAgentTask/LocalAgentTask.js';
import { evictTerminalTask, PANEL_GRACE_MS } from '../utils/task/framework.js';
import { type AgentStatusParts, countHiddenDescendants, formatStatusText, getAgentStatusParts, getCoordinatorRowCount, getPanelWindow, getTreeDepth, getViewingChain, getVisibleAgentTasks, getVisibleParentId, isCoordinatorPanelEnabled, isStoppableAgent, isViewingPanelAgent, PANEL_WINDOW_SIZE } from './coordinatorPanelTree.js';
export { getVisibleAgentTasks } from './coordinatorPanelTree.js';
const MAX_LABEL_WIDTH = 28;
const MIN_LABEL_WIDTH = 4;
const TREE_CONNECTOR = {
  branch: '├',
  last: '└'
};
// Viewing-chain ancestors get their grace period renewed this long before it
// runs out, so the agent being viewed never loses its parent rows.
const CHAIN_RENEW_MARGIN_MS = 5_000;

/** Width of "❯ " plus the widest bullet and a trailing space. */
function bulletColumnWidth(): number {
  return 2 + Math.max(stringWidth(figures.circle), stringWidth(BLACK_CIRCLE)) + 1;
}
function terminalBulletColor(task: LocalAgentTaskState): 'success' | 'error' | undefined {
  if (isStoppableAgent(task)) return undefined;
  return task.status === 'completed' ? 'success' : 'error';
}
function descendantSuffix(count: number): string {
  return count > 0 ? ` (+${count})` : '';
}

/** Moves the footer cursor to the clicked row when the footer already has focus. */
function selectRowIfFooterFocused(rowIndex: number) {
  return (prev: AppState): AppState => {
    if (prev.footerSelection !== 'tasks' || prev.coordinatorTaskIndex === rowIndex) return prev;
    return {
      ...prev,
      coordinatorTaskIndex: rowIndex
    };
  };
}

/**
 * 1s tick while any listed agent is running or waiting for eviction: refreshes
 * elapsed time, evicts finished agents whose grace period passed and renews
 * the grace period of finished agents on the viewing chain.
 */
function usePanelTick(tasks: AppState['tasks'], viewingAgentTaskId: string | undefined): number {
  const setAppState = useSetAppState();
  const [now, setNow] = React.useState(() => Date.now());
  const latest = React.useRef({
    tasks,
    viewingAgentTaskId
  });
  latest.current = {
    tasks,
    viewingAgentTaskId
  };
  const needsTick = Object.values(tasks).some(t => isPanelAgentTask(t) && (isStoppableAgent(t) || t.evictAfter !== undefined));
  React.useEffect(() => {
    if (!needsTick) return;
    const interval = setInterval(() => {
      const tickNow = Date.now();
      const current = latest.current;
      const chain = getViewingChain(current.tasks, current.viewingAgentTaskId);
      const renewIds: string[] = [];
      let hasRunning = false;
      for (const task of Object.values(current.tasks)) {
        if (!isPanelAgentTask(task)) continue;
        if (isStoppableAgent(task)) {
          hasRunning = true;
          continue;
        }
        const evictAfter = task.evictAfter;
        if (evictAfter === undefined) continue;
        if (chain.has(task.id) && evictAfter > 0 && evictAfter <= tickNow + PANEL_GRACE_MS - CHAIN_RENEW_MARGIN_MS) {
          renewIds.push(task.id);
        } else if (evictAfter <= tickNow) {
          evictTerminalTask(task.id, setAppState);
        }
      }
      if (renewIds.length > 0) renewGracePeriod(renewIds, tickNow, setAppState);
      if (hasRunning) setNow(tickNow);
    }, 1000);
    return () => clearInterval(interval);
  }, [needsTick, setAppState]);
  return now;
}
function renewGracePeriod(taskIds: string[], now: number, setAppState: (f: (prev: AppState) => AppState) => void): void {
  setAppState(prev => {
    let nextTasks: AppState['tasks'] | undefined;
    for (const id of taskIds) {
      const task = prev.tasks[id];
      if (!isPanelAgentTask(task) || isStoppableAgent(task) || !task.evictAfter) continue;
      nextTasks ??= {
        ...prev.tasks
      };
      nextTasks[id] = {
        ...task,
        evictAfter: now + PANEL_GRACE_MS
      };
    }
    return nextTasks ? {
      ...prev,
      tasks: nextTasks
    } : prev;
  });
}
type AgentRowLayout = {
  task: LocalAgentTaskState;
  name: string | undefined;
  depth: number;
  descendantSuffix: string;
  statusParts: AgentStatusParts;
};
function buildRowLayouts(tasks: AppState['tasks'], rows: LocalAgentTaskState[], viewingAgentTaskId: string | undefined, nameByAgentId: Map<string, string>, now: number): AgentRowLayout[] {
  const chain = getViewingChain(tasks, viewingAgentTaskId);
  return rows.map(task => {
    const name = nameByAgentId.get(task.id);
    const hiddenDescendants = chain.has(task.id) ? 0 : countHiddenDescendants(tasks, task.agentId, chain);
    return {
      task,
      name,
      depth: getTreeDepth(tasks, task, chain),
      descendantSuffix: descendantSuffix(hiddenDescendants),
      statusParts: getAgentStatusParts(task, now, name !== undefined)
    };
  });
}
function computeLabelWidth(layouts: AgentRowLayout[]): number {
  const widths = layouts.map(row => 2 * row.depth + stringWidth(row.name ?? row.task.agentType) + stringWidth(row.descendantSuffix));
  return Math.min(MAX_LABEL_WIDTH, Math.max(MIN_LABEL_WIDTH, ...widths));
}

/**
 * "├ "/"└ " for rows whose visible parent is also on screen; indentation
 * grows two columns per level below the first.
 */
function treeConnectorFor(tasks: AppState['tasks'], layouts: AgentRowLayout[], rowIndex: number, windowStart: number, chain: Set<string>): string | undefined {
  const row = layouts[rowIndex]!;
  if (row.depth === 0) return undefined;
  const parentId = getVisibleParentId(tasks, row.task, chain);
  if (parentId === undefined) return undefined;
  const parentIndex = layouts.findIndex(other => other.task.id === parentId);
  if (parentIndex < windowStart) return undefined;
  const hasLaterSibling = layouts.slice(rowIndex + 1).some(other => getVisibleParentId(tasks, other.task, chain) === parentId);
  return '  '.repeat(row.depth - 1) + (hasLaterSibling ? TREE_CONNECTOR.branch : TREE_CONNECTOR.last) + ' ';
}
function useNameByAgentId(): Map<string, string> {
  const agentNameRegistry = useAppState(s => s.agentNameRegistry);
  return React.useMemo(() => {
    const byId = new Map<string, string>();
    for (const [name, id] of agentNameRegistry) byId.set(id, name);
    return byId;
  }, [agentNameRegistry]);
}
export function CoordinatorTaskPanel(): React.ReactNode {
  const tasks = useAppState(s => s.tasks);
  const viewingAgentTaskId = useAppState(s => s.viewingAgentTaskId);
  const coordinatorTaskIndex = useAppState(s => s.coordinatorTaskIndex);
  const tasksSelected = useAppState(s => s.footerSelection === 'tasks');
  const setAppState = useSetAppState();
  const nameByAgentId = useNameByAgentId();
  const now = usePanelTick(tasks, viewingAgentTaskId);
  if (!isCoordinatorPanelEnabled()) return null;
  const rows = getVisibleAgentTasks(tasks, viewingAgentTaskId);
  const viewingPanelAgent = isViewingPanelAgent(tasks, viewingAgentTaskId);
  if (rows.length === 0 && !viewingPanelAgent) return null;
  const selectedIndex = tasksSelected ? coordinatorTaskIndex : undefined;
  const focusIndex = (selectedIndex ?? 0) >= 1 ? selectedIndex! - 1 : rows.findIndex(task => task.id === viewingAgentTaskId);
  const clampedFocus = Math.min(Math.max(focusIndex, 0), Math.max(0, rows.length - 1));
  const panelWindow = getPanelWindow(clampedFocus, rows.length, PANEL_WINDOW_SIZE);
  const layouts = buildRowLayouts(tasks, rows, viewingAgentTaskId, nameByAgentId, now);
  const chain = getViewingChain(tasks, viewingAgentTaskId);
  const labelWidth = computeLabelWidth(layouts);
  const statusWidth = Math.max(0, ...layouts.map(row => stringWidth(formatStatusText(row.statusParts))));
  return <Box flexDirection="column" marginTop={1} paddingRight={2}>
      <MainLine isSelected={selectedIndex === 0} isViewed={viewingAgentTaskId === undefined} labelWidth={labelWidth} moreAbove={panelWindow.moreAbove} onClick={() => {
      exitTeammateView(setAppState);
      setAppState(selectRowIfFooterFocused(0));
    }} />
      {layouts.slice(panelWindow.windowStart, panelWindow.windowEnd).map((row, offset) => {
      const rowIndex = panelWindow.windowStart + offset;
      return <React.Fragment key={row.task.id}>
          <AgentLine row={row} isSelected={selectedIndex === rowIndex + 1} isViewed={viewingAgentTaskId === row.task.id} treeConnector={treeConnectorFor(tasks, layouts, rowIndex, panelWindow.windowStart, chain)} labelWidth={labelWidth} statusWidth={statusWidth} onClick={() => {
        enterTeammateView(row.task.id, setAppState);
        setAppState(selectRowIfFooterFocused(rowIndex + 1));
      }} />
        </React.Fragment>;
    })}
      {rows.length > PANEL_WINDOW_SIZE && <Box justifyContent="flex-start">
          <Text dimColor>{panelWindow.moreBelow > 0 ? `  ${figures.arrowDown} ${panelWindow.moreBelow} more` : ' '}</Text>
        </Box>}
    </Box>;
}

/**
 * Selectable panel row count (main row + agent rows) for footer navigation.
 * The selector returns a number, so consumers re-render only when it changes.
 */
export function useCoordinatorTaskCount(): number {
  return useAppState(s => isCoordinatorPanelEnabled() ? getCoordinatorRowCount(s) : 0);
}
type MainLineProps = {
  isSelected: boolean;
  isViewed: boolean;
  labelWidth: number;
  moreAbove: number;
  onClick: () => void;
};
function MainLine({
  isSelected,
  isViewed,
  labelWidth,
  moreAbove,
  onClick
}: MainLineProps): React.ReactNode {
  const [hover, setHover] = React.useState(false);
  const prefix = isSelected || hover ? figures.pointer + ' ' : '  ';
  const bullet = isViewed ? BLACK_CIRCLE : figures.circle;
  return <Box justifyContent="space-between" onClick={onClick} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <Box width={labelWidth + bulletColumnWidth()} flexShrink={0}>
        <Text dimColor={!isSelected && !isViewed && !hover} bold={isViewed}>
          {prefix}
          {bullet}
          {' main'}
        </Text>
      </Box>
      {moreAbove > 0 && <Text dimColor>{`${figures.arrowUp} ${moreAbove} more`}</Text>}
    </Box>;
}
type AgentLineProps = {
  row: AgentRowLayout;
  isSelected: boolean;
  isViewed: boolean;
  treeConnector: string | undefined;
  labelWidth: number;
  statusWidth: number;
  onClick: () => void;
};

/** Four columns: bullet (with tree connector), name, description, status. */
function AgentLine({
  row,
  isSelected,
  isViewed,
  treeConnector,
  labelWidth,
  statusWidth,
  onClick
}: AgentLineProps): React.ReactNode {
  const [hover, setHover] = React.useState(false);
  const {
    task,
    name,
    statusParts
  } = row;
  const highlighted = isSelected || hover;
  const dim = !highlighted && !isViewed;
  const bulletColor = terminalBulletColor(task);
  const connectorWidth = treeConnector ? stringWidth(treeConnector) : 0;
  const description = task.progress?.summary || task.description;
  const statusText = [statusParts.elapsed, statusParts.tokenText].filter(Boolean).join(' · ');
  return <Box onClick={onClick} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <Box width={bulletColumnWidth() + connectorWidth} flexShrink={0}>
        <Text dimColor={dim} bold={isViewed}>
          {highlighted ? figures.pointer + ' ' : '  '}
        </Text>
        {treeConnector !== undefined && <Text dimColor={dim}>{treeConnector}</Text>}
        <Text color={bulletColor} dimColor={!bulletColor && dim} bold={isViewed}>
          {isViewed ? BLACK_CIRCLE : figures.circle}{' '}
        </Text>
      </Box>
      <Box width={Math.max(0, labelWidth - connectorWidth)} flexShrink={0}>
        <Text bold={isViewed} dimColor={!name && dim} wrap="truncate">
          {name ?? task.agentType}
          {row.descendantSuffix && <Text dimColor>{row.descendantSuffix}</Text>}
        </Text>
      </Box>
      <Box flexGrow={1} width={0} paddingLeft={2}>
        <Text dimColor={dim} bold={isViewed} wrap="truncate">
          {description}
        </Text>
      </Box>
      <Box minWidth={statusWidth} flexShrink={0} marginLeft={1} justifyContent="flex-end">
        <Text dimColor={dim} bold={isViewed}>
          {statusText}
          {statusParts.queuedCount > 0 && <Text color="warning">
              {statusText ? ' · ' : ''}
              {statusParts.queuedText}
            </Text>}
        </Text>
      </Box>
    </Box>;
}
