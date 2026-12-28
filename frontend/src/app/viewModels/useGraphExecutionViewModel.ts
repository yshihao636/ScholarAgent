import { useMemo } from 'react';
import type { RefObject } from 'react';
import type { Edge, Node, OnEdgesChange, OnNodesChange } from '@xyflow/react';
import type { IntentContext } from '../../contracts/api';
import { useScholarRuntimeContext } from '../context/ScholarRuntimeContext';
import { uiText } from '../constants/uiText';
import type { useScholarLayoutState } from '../hooks/useScholarLayoutState';

interface UseGraphExecutionViewModelOptions {
  readOnly: boolean;
  nodes: Node[];
  edges: Edge[];
  onNodesChange: OnNodesChange<Node>;
  onEdgesChange: OnEdgesChange<Edge>;
  intentContext: IntentContext | null;
  activePlanId: string | null;
	activePlanStatus: string | null;
  layout: ReturnType<typeof useScholarLayoutState>;
  logsEndRef: RefObject<HTMLDivElement | null>;
}

export function useGraphExecutionViewModel(options: UseGraphExecutionViewModelOptions) {
	const { readOnly, nodes, edges, onNodesChange, onEdgesChange, intentContext, activePlanId, activePlanStatus, layout, logsEndRef } = options;
  const runtime = useScholarRuntimeContext();

  return useMemo(() => {
    const selectedId = readOnly ? runtime.state.executionState.selectedTask?.ID : undefined;
    const graphPanelProps = {
      readOnly,
      replaying: Boolean(runtime.state.executionState.replay),
      expired: activePlanStatus === 'expired',
      canceled: activePlanStatus === 'canceled',
      approved: runtime.state.executionState.approvalResolved,
      nodes: selectedId ? nodes.map(node => node.id === selectedId
        ? { ...node, style: { ...node.style, outline: '3px solid #2563eb', outlineOffset: 3 } }
        : node) : nodes,
      edges,
      onNodesChange,
      onEdgesChange,
      onNodeClick: runtime.actions.onNodeClick,
      intentContext,
      runAllText: uiText.runAll,
      graphTitle: readOnly ? '任务依赖图' : uiText.graphTitle,
      graphHint: uiText.graphHint,
      isExecuting: runtime.state.executionState.isExecuting,
	  requiresApproval: activePlanStatus === 'awaiting_approval' && !runtime.state.executionState.approvalResolved,
      onRunAll: () => void runtime.actions.handleRunAllTasks(activePlanId),
	  onApproveAndRun: () => void runtime.actions.handleApproveAndRun(activePlanId),
	  onCancel: () => void runtime.actions.handleCancelPlan(activePlanId),
	  onRetryFailed: () => void runtime.actions.handleRetryFailedPlan(activePlanId),
    };

    const isExpandedMode = runtime.state.executionState.displayMode.endsWith('-expanded');
    const showExecutionResizeHandle =
      Boolean(runtime.state.executionState.selectedTask) && !isExpandedMode;

    const executionSidebarProps = runtime.state.executionState.selectedTask
      ? {
          readOnly,
          replay: runtime.state.executionState.replay,
          selectedTask: runtime.state.executionState.selectedTask,
          width: isExpandedMode ? '100%' : `${layout.sidebarWidth}px`,
          isExecuting: runtime.state.executionState.isExecuting,
          displayMode: runtime.state.executionState.displayMode,
          executionLogs: runtime.state.selectedTaskState.logs,
          executionResult: runtime.state.selectedTaskState.result,
          executionCode: runtime.state.selectedTaskState.code,
          executionStructuredData: runtime.state.selectedTaskState.structuredData,
          executionImage: runtime.state.selectedTaskState.imageBase64 || '',
          logsEndRef,
          onClose: runtime.actions.closeTaskPanel,
          onExecute: () =>
            void runtime.actions.handleExecuteTask(
              runtime.state.executionState.selectedTask as NonNullable<typeof runtime.state.executionState.selectedTask>,
            ),
          onChangeDisplayMode: runtime.actions.setDisplayMode,
        }
      : null;

    return {
      graphPanelProps,
      showExecutionResizeHandle,
      executionSidebarProps,
    };
	}, [readOnly, activePlanId, activePlanStatus, edges, intentContext, layout.sidebarWidth, logsEndRef, nodes, onEdgesChange, onNodesChange, runtime]);
}
