import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { Node } from '@xyflow/react';
import { expiredPlanMessage, replaySteps, requestMessage } from '../../contracts/workspace';
import type { PlanEvent, ChatMessage, ExecuteTaskResultEvent, NodeExecutionState, Task } from '../../contracts/api';
import { replaySnapshotAt, resultTasks, type ReplayView } from '../../contracts/replay';
import { recordedLogs, taskEventState, PLAN_EVENTS, isPlanTerminalEvent, pickImageBase64 } from '../../contracts/events';
import { approvePlan, cancelPlan, createPlanEventSource, executePlan, executeTaskStream, readDecision, restorePlan, retryTask } from '../../services/api/scholarApi';
import type { RequestIdentity } from '../../services/api/scholarApi';
import { getTaskStyleByStatus } from '../../features/shared/agentVisuals';
import { createTaskNodeLabel } from '../../features/plan-graph/nodeLabelFactory';
import { buildGraphLayout } from '../../features/plan-graph/buildGraphLayout';
import { uiText } from '../constants/uiText';

export type ExecutionDisplayMode =
  | 'logs'
  | 'report'
  | 'code'
  | 'plot'
  | 'evidence'
  | 'report-expanded'
  | 'plot-expanded'
  | 'evidence-expanded';

interface ExecutionState {
  selectedTask: Task | null;
  nodeStates: Record<string, NodeExecutionState>;
  displayMode: ExecutionDisplayMode;
  isExecuting: boolean;
  replay?: ReplayView;
  approvalResolved: boolean;
}

type ExecutionAction =
  | { type: 'select-task'; task: Task; state?: NodeExecutionState }
  | { type: 'close-task' }
  | { type: 'replay-frame'; replay: ReplayView; selectedTask: Task | null; nodeStates: ExecutionState['nodeStates'] }
  | { type: 'replay-end' }
  | { type: 'patch-task-state'; taskId: string; updater: (prev: NodeExecutionState) => NodeExecutionState }
  | { type: 'set-display-mode'; mode: ExecutionDisplayMode }
  | { type: 'set-executing'; value: boolean }
	| { type: 'set-approval-resolved'; value: boolean }
  | { type: 'reset' }
  | { type: 'hydrate'; tasks: Task[]; approved: boolean; replaying: boolean; selectedId?: string; recorded?: Record<string, string> };

const initialNodeExecutionState: NodeExecutionState = { logs: '', result: '', code: '', structuredData: '', imageBase64: '' };
const reportAgents = new Set(['librarian_agent', 'data_agent', 'research_coding_agent']);
const isReportAgent = (assignedTo: string) => reportAgents.has(assignedTo);

const updateNodeStatus = (node: Node, status: string): Node => {
	const task = node.data.task as Task;
	if (!task) return node;
	const updatedTask = { ...task, Status: status };
	return {
		...node,
		data: {
			...node.data,
			status,
			task: updatedTask,
			label: createTaskNodeLabel({
				assignedTo: updatedTask.AssignedTo,
				taskName: updatedTask.Name,
				status,
				step: typeof node.data.step === 'number' ? node.data.step : undefined,
			}),
		},
		style: {
			...(node.style || {}),
			...getTaskStyleByStatus(status),
		},
	};
};

const detectBestDisplayMode = (task: Task, state: NodeExecutionState): ExecutionDisplayMode => {
  if (task.Type === 'claim_evidence_build' && state.structuredData) return 'evidence';
  if (state.imageBase64) return 'plot';
  if (state.code && !state.result) return 'code';
  if (state.result && isReportAgent(task.AssignedTo)) return 'report';
  return 'logs';
};

const executionStateFromTask = (task: Task): NodeExecutionState => ({
  logs: '',
  result: task.Result || '',
  code: task.Code || '',
  structuredData: task.StructuredData || '',
  imageBase64: task.ImageBase64 || '',
});

const looksLikePythonCode = (value: string): boolean => {
  const text = value.trim();
  if (!text) return false;
  return /\b(import|from|def|class|print|if __name__)\b/.test(text);
};

const PARAM_PREVIEW_LIMIT = 1200;

const previewParameterValue = (key: string, value: unknown): string => {
  if (value === undefined || value === null) return '';
  const keyLower = key.toLowerCase();
  if (typeof value === 'string' && (keyLower.includes('image') || keyLower.includes('base64'))) {
    return `<base64 image, ${value.length} chars>`;
  }

  const raw = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  if (!raw) return '';
  return raw.length > PARAM_PREVIEW_LIMIT ? `${raw.slice(0, PARAM_PREVIEW_LIMIT)}...[truncated]` : raw;
};

const formatParameterObject = (title: string, values: Record<string, unknown>): string => {
  const entries = Object.entries(values).filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '');
  if (entries.length === 0) return `${title}: 无`;
  return [
    `${title}:`,
    ...entries.map(([key, value]) => `- ${key}: ${previewParameterValue(key, value)}`),
  ].join('\n');
};

const formatArtifactSummaries = (title: string, rawArtifacts: unknown): string => {
  if (!Array.isArray(rawArtifacts) || rawArtifacts.length === 0) return `${title}: 无`;
  const lines = rawArtifacts.map((item) => {
    const artifact = item as Record<string, unknown>;
    const key = String(artifact.key || 'unknown');
    const type = artifact.type ? ` (${String(artifact.type)})` : '';
    const producer = artifact.producer_task_id ? ` <- ${String(artifact.producer_task_id)}` : '';
    return `- ${key}${type}${producer}: ${previewParameterValue(key, artifact.value_preview || '')}`;
  });
  return [`${title}:`, ...lines].join('\n');
};

const buildDirectExecutionOutputs = (result: string, code: string, structuredData: string, imageBase64: string): Record<string, unknown> => {
  const outputs: Record<string, unknown> = {};
  if (code) outputs.generated_code = code;
  if (result) outputs.result = result;
  if (structuredData) outputs.structured_data = structuredData;
  if (imageBase64) outputs.image_base64 = imageBase64;
  return outputs;
};

export const executionReducer = (state: ExecutionState, action: ExecutionAction): ExecutionState => {
  switch (action.type) {
    case 'select-task': {
      const taskState = action.state ?? executionStateFromTask(action.task);
      return {
        ...state,
        selectedTask: action.task,
        displayMode: detectBestDisplayMode(action.task, taskState),
      };
    }
    case 'replay-frame': {
      const { replay, selectedTask, nodeStates } = action;
      const task = selectedTask && nodeStates[selectedTask.ID];
      let displayMode = state.displayMode;
      if (replay.follow) {
        displayMode = selectedTask?.Status === 'completed' && resultTasks.has(selectedTask.Type ?? '') && task?.structuredData
          ? selectedTask.Type === 'claim_evidence_build' ? 'evidence' : 'report'
          : 'logs';
      } else if ((displayMode.startsWith('report') && !task?.result) ||
        (displayMode.startsWith('evidence') && !task?.structuredData) ||
        (displayMode.startsWith('plot') && !task?.imageBase64) || (displayMode === 'code' && !task?.code)) {
        displayMode = 'logs';
      }
      return { replay, selectedTask, nodeStates, displayMode, isExecuting: true, approvalResolved: false };
    }
    case 'replay-end': {
      const next = { ...state, isExecuting: false };
      delete next.replay;
      return next;
    }
    case 'close-task':
      return {
        ...state,
        selectedTask: null,
        displayMode: 'logs',
      };
    case 'patch-task-state': {
      const prevTaskState = state.nodeStates[action.taskId] ?? initialNodeExecutionState;
      return {
        ...state,
        nodeStates: {
          ...state.nodeStates,
          [action.taskId]: action.updater(prevTaskState),
        },
      };
    }
    case 'set-display-mode':
      return { ...state, displayMode: action.mode };
    case 'set-executing':
      return { ...state, isExecuting: action.value };
	case 'set-approval-resolved':
	  return { ...state, approvalResolved: action.value };
    case 'hydrate': {
      const selectedTask = action.tasks.find(task => task.ID === action.selectedId) ?? null;
      return {
        selectedTask,
        nodeStates: Object.fromEntries(action.tasks.map(task => [task.ID, { ...executionStateFromTask(task), logs: action.recorded?.[task.ID] ?? '' }])),
        displayMode: selectedTask ? detectBestDisplayMode(selectedTask, executionStateFromTask(selectedTask)) : 'logs',
        isExecuting: action.replaying,
        approvalResolved: action.approved,
      };
    }
    case 'reset':
      return {
        selectedTask: null,
        nodeStates: {},
        displayMode: 'logs',
        isExecuting: false,
		approvalResolved: false,
      };
    default:
      return state;
  }
};

interface ReplaySession {
  seek: (index: number) => void;
  pause: (paused: boolean) => void;
  follow: (enabled: boolean, selection?: string | null) => void;
  speed: (factor: number) => void;
  stop: () => void;
  dispose: () => void;
}

interface UseScholarRuntimeOptions {
  readOnly: boolean;
  onLocked?: () => void;
  onCanceled: (planId: string) => void;
  onExpired: (planId: string) => void;
  onApproved: (planId: string) => void;
  nodes: Node[];
  setNodes: Dispatch<SetStateAction<Node[]>>;
  appendChatMessage: (message: ChatMessage) => void;
	identity: RequestIdentity;
}

export function useScholarRuntime(options: UseScholarRuntimeOptions) {
	const { readOnly, onLocked, onApproved, onCanceled, onExpired, nodes, setNodes, appendChatMessage, identity } = options;
  const generation = useRef(0);
  const deciding = useRef(false);
  const session = useRef<ReplaySession | null>(null);
  const directStream = useRef<AbortController | null>(null);
  const planEventSourceRef = useRef<ReturnType<typeof createPlanEventSource> | null>(null);
  const restoring = useRef<AbortController | null>(null);
  const [executionState, dispatchExecution] = useReducer(executionReducer, {
    selectedTask: null,
    nodeStates: {},
    displayMode: 'logs',
    isExecuting: false,
	approvalResolved: false,
  });

  const selectedTaskState = useMemo(() => {
    if (!executionState.selectedTask) return initialNodeExecutionState;
    return executionState.nodeStates[executionState.selectedTask.ID] ?? executionStateFromTask(executionState.selectedTask);
  }, [executionState.selectedTask, executionState.nodeStates]);

  const patchNodeState = useCallback((taskId: string, updater: (prev: NodeExecutionState) => NodeExecutionState) => {
    dispatchExecution({ type: 'patch-task-state', taskId, updater });
  }, []);

  const buildDirectExecutionInputs = useCallback(
    (task: Task): Record<string, unknown> => {
      const inputs: Record<string, unknown> = { ...(task.Inputs ?? {}) };
      for (const dependencyId of task.Dependencies || []) {
        const upstream = executionState.nodeStates[dependencyId];
        if (!upstream) continue;

        if (upstream.code && !inputs.generated_code) inputs.generated_code = upstream.code;
        if (upstream.result) {
          inputs[`dependency_${dependencyId}_result`] = upstream.result;
          if (!inputs.generated_code && looksLikePythonCode(upstream.result)) inputs.generated_code = upstream.result;
        }
        if (upstream.imageBase64) inputs[`dependency_${dependencyId}_image_base64`] = upstream.imageBase64;
        if (upstream.structuredData) {
          inputs[`dependency_${dependencyId}_structured_data`] = upstream.structuredData;
          const upstreamTask = nodes.find((node) => node.id === dependencyId)?.data.task as Task | undefined;
          for (const artifactKey of upstreamTask?.OutputArtifacts || []) {
            if (artifactKey === 'claim_rubric' || artifactKey === 'claim_evidence_graph') {
              inputs[artifactKey] = upstream.structuredData;
            }
          }
        }
      }
      return inputs;
    },
    [executionState.nodeStates, nodes],
  );

  const appendNodeLog = useCallback(
    (taskId: string, line: string) => {
      patchNodeState(taskId, (prev) => ({
        ...prev,
        logs: prev.logs ? `${prev.logs}\n${line}` : line,
      }));
    },
    [patchNodeState],
  );

  const updateNodeVisualState = useCallback(
    (taskId: string, status: string) => {
      setNodes((nds) =>
		nds.map((node) => (node.id === taskId ? updateNodeStatus(node, status) : node)),
      );
    },
    [setNodes],
  );

  const stopActivity = useCallback(() => {
    generation.current++;
    deciding.current = false;
    session.current?.dispose();
    session.current = null;
    restoring.current?.abort();
    restoring.current = null;
    planEventSourceRef.current?.close();
    planEventSourceRef.current = null;
    directStream.current?.abort();
    directStream.current = null;
  }, []);

  const cancelUnfinished = useCallback(() => {
    setNodes(current => current.map(node => node.data.status === 'completed' ? node : updateNodeStatus(node, 'canceled')));
  }, [setNodes]);

  // Replay and live SSE consume exactly the same event payloads.
  const applyPlanEvent = useCallback((event: PlanEvent, historical = false) => {
    if (!historical && event.task_id && event.task_status) {
      updateNodeVisualState(event.task_id, event.task_status);
    }

    if (event.task_id) {
      patchNodeState(event.task_id, prev => taskEventState(prev, event, formatArtifactSummaries));
    }

    if (!historical && isPlanTerminalEvent(event)) {
      if (event.event_type === PLAN_EVENTS.PLAN_CANCELED) cancelUnfinished();
      dispatchExecution({ type: 'set-executing', value: false });
      if (!readOnly) appendChatMessage({
        role: 'system',
        text: event.event_type === PLAN_EVENTS.PLAN_COMPLETED ? '整张拓扑图已经执行完成。'
          : event.event_type === PLAN_EVENTS.PLAN_CANCELED ? '计划已取消。'
          : '计划执行失败：' + String(event.payload?.error || event.payload?.reason || '未知错误'),
      });
    }
  }, [readOnly, appendChatMessage, cancelUnfinished, patchNodeState, updateNodeVisualState]);

  const connectPlanStream = useCallback((planId: string, after = 0) => {
    planEventSourceRef.current?.close();
    const source = createPlanEventSource(planId, {
      onPlanEvent: event => {
        if (source !== planEventSourceRef.current || event.plan_id !== planId) return;
        applyPlanEvent(event);
        if (isPlanTerminalEvent(event)) {
          stopActivity();
        }
      },
      onError: () => {
        if (source !== planEventSourceRef.current) return;
        source.close();
        planEventSourceRef.current = null;
        dispatchExecution({ type: 'set-executing', value: false });
        appendChatMessage({ role: 'system', text: '事件流已断开，请核实计划状态后再操作。' });
      },
    }, identity, after);
    planEventSourceRef.current = source;
  }, [applyPlanEvent, appendChatMessage, identity, stopActivity]);

  const hydrate = useCallback((snapshot: Node[], approved: boolean, replaying = false, selectedId?: string, recording?: PlanEvent[]) => {
    stopActivity();
    setNodes(snapshot);
    dispatchExecution({ type: 'hydrate', tasks: snapshot.map(node => node.data.task as Task), approved, replaying, selectedId,
      recorded: recording ? recordedLogs(recording) : undefined });
  }, [setNodes, stopActivity]);

  // Rehydrate from the server on entering a live session. The cached graph
  // only supplies the initial layout. Reading state never starts a new run.
  const restore = useCallback((planId: string) => {
    if (readOnly) return;
    const controller = new AbortController();
    restoring.current = controller;
    const current = generation.current;
    void restorePlan(planId, identity, controller.signal).then(({ graph, recent, cursor }) => {
      if (controller.signal.aborted || current !== generation.current) return;
      const active = graph.status === 'in_progress';
      const { nodes: snapshot } = buildGraphLayout(graph);
      hydrate(snapshot, graph.approval?.status === 'approved', active);
      // Historical logs must never overwrite newer graph status, replay a
      // previous terminal notification, or trigger another execution.
      for (const event of recent) applyPlanEvent(event, true);
      if (active) connectPlanStream(planId, cursor);
    }).catch(() => {
      if (controller.signal.aborted || current !== generation.current) return;
      appendChatMessage({ role: 'system', text: '计划状态同步失败，请重新打开会话后确认。' });
    });
  }, [readOnly, identity, hydrate, applyPlanEvent, connectPlanStream, appendChatMessage]);

  const replay = useCallback((snapshot: Node[], events: PlanEvent[], initialSelectedId?: string, finish?: (id?: string) => void) => {
    if (!readOnly || !events.length) return;
    stopActivity();
    // Keep positions and measurements. Clear captured outputs even for manual clicks on future tasks.
    const initialNodes = snapshot.map(node => {
      const task = node.data.task as Task;
      return updateNodeStatus({ ...node, data: { ...node.data, task: {
        ...task, Result: '', Code: '', StructuredData: '', ImageBase64: '',
      } } }, 'pending');
    });
    setNodes(initialNodes);
    // Layout order groups parallel lanes by role. Keep the panel on step 01 until the first start.
    const firstId = initialNodes.find(node => node.data.step === 1)?.id ?? initialNodes[0]?.id;
    const delays = replaySteps(events);
    let timer: number | undefined;
    let index = 0, speed = 1, paused = false, follow = true;
    let selection = initialSelectedId;
    let frame: ReturnType<typeof replaySnapshotAt>;

    function dispose() {
      generation.current++;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
    }
    function stop(restoreId = initialSelectedId) {
      dispose();
      session.current = null;
      dispatchExecution({ type: 'replay-end' });
      finish?.(restoreId);
    }
    function publish() {
      const { focusId, statuses, nodeStates, artifacts, retries } = frame;
      if (follow) selection = focusId ?? firstId;
      const task = initialNodes.find(n => n.id === selection)?.data.task as Task | undefined;
      dispatchExecution({ type: 'replay-frame', nodeStates,
        selectedTask: task ? { ...task, Status: statuses[task.ID] } : null,
        replay: { index, paused, follow, speed, focusId, artifacts, retries } });
    }
    function schedule() {
      dispose();
      if (paused) return;
      const current = generation.current;
      timer = window.setTimeout(() => {
        if (generation.current === current) seek(index + 1);
      }, Math.max(40, Math.round(delays[index] * speed)));
    }
    function seek(target: number) {
      index = Math.max(0, Math.min(events.length - 1, target));
      frame = replaySnapshotAt(initialNodes, events, index);
      const { statuses } = frame;
      setNodes(current => current.map(node => statuses[node.id] === node.data.status
        ? node : updateNodeStatus(node, statuses[node.id])));
      const atEnd = index === events.length - 1 || isPlanTerminalEvent(events[index]);
      // Manual selection and fullscreen reading release follow. Hold their last frame.
      if (atEnd && !follow) paused = true;
      publish();
      if (atEnd && !paused) stop(selection);
      else schedule();
    }
    session.current = {
      dispose, stop, seek,
      pause(value) {
        if (paused === value) return;
        paused = value;
        if (!paused && index === events.length - 1) {
          if (follow) stop(selection);
          else paused = true;
          return;
        }
        publish();
        schedule();
      },
      speed(factor) {
        speed = factor;
        publish();
        schedule();
      },
      follow(enabled, id) {
        if (id !== undefined) selection = id ?? undefined;
        if (follow === enabled) return;
        follow = enabled;
        publish();
      },
    };
    seek(0);
  }, [readOnly, setNodes, stopActivity]);

  const handleExecuteTask = useCallback(
    async (task: Task) => {
      if (readOnly || executionState.isExecuting) return;
      stopActivity();
      const controller = new AbortController();
      directStream.current = controller;
      dispatchExecution({ type: 'set-executing', value: true });
      dispatchExecution({
        type: 'select-task',
        task,
        state: executionState.nodeStates[task.ID],
      });
      dispatchExecution({ type: 'set-display-mode', mode: 'logs' });

      const directInputs = buildDirectExecutionInputs(task);
      const initLog = `[System] 正在唤醒 ${task.AssignedTo}...\n[System] 正在通过 Eino 框架调用 DeepSeek 模型${
        isReportAgent(task.AssignedTo) ? '生成结构化结果' : '生成代码'
      }...\n\n${formatParameterObject('[Params] 本次传入参数', directInputs)}\n`;
      patchNodeState(task.ID, () => ({ logs: initLog, result: '', code: '', structuredData: '', imageBase64: '' }));

      try {
        await executeTaskStream(
          {
            task_id: task.ID,
            task_name: task.Name,
            task_type: task.Type,
            assigned_to: task.AssignedTo,
            inputs: directInputs,
            task_description:
              task.Description +
              (task.AssignedTo === 'coder_agent' || task.AssignedTo === 'sandbox_agent'
                ? '\n\n(提示: 请务必输出一段可执行的完整 Python 代码，完成上述任务目标)'
                : ''),
          },
          {
            onLog: (line) => {
              if (controller.signal.aborted) return;
              patchNodeState(task.ID, (prev) => ({
                ...prev,
                logs: prev.logs ? `${prev.logs}\n${line}` : line,
              }));
            },
            onResult: (rawData) => {
              if (controller.signal.aborted) return;
              let finalResult = rawData;
              let generatedCode = '';
              let structuredData = '';
              let imageBase64 = '';

              try {
                const parsed = JSON.parse(rawData) as ExecuteTaskResultEvent;
                if (parsed?.result) finalResult = parsed.result;
                if (parsed?.code) generatedCode = parsed.code;
                if (parsed?.structured_data) structuredData = parsed.structured_data;
                imageBase64 = pickImageBase64(parsed);
              } catch {
                // keep raw fallback
              }

              const directOutputs = buildDirectExecutionOutputs(finalResult, generatedCode, structuredData, imageBase64);

              patchNodeState(task.ID, (prev) => ({
                logs: `${prev.logs || ''}\n\n${formatParameterObject('[Params] 将传递给下游的参数', directOutputs)}\n\n[🎉 Agent 思考与执行完毕]`,
                result: finalResult,
                code: generatedCode,
                structuredData,
                imageBase64,
              }));

              const taskActions: ('view_plot' | 'view_report')[] = [];
              if (imageBase64) taskActions.push('view_plot');
              if (finalResult && isReportAgent(task.AssignedTo)) {
                taskActions.push('view_report');
              }

              appendChatMessage({
                role: 'system',
                taskId: task.ID,
                text:
                  `✅ 节点 **[${task.Name}]** 执行完成！\n\n您可以点击下方的快捷按钮或右侧节点查看完整结果。` +
                  (generatedCode
                    ? `\n\n**生成的代码片段:**\n\`\`\`python\n${generatedCode.substring(0, 300)}${
                        generatedCode.length > 300 ? '\n... (代码较长，请在右侧面板查看完整代码)' : ''
                      }\n\`\`\``
                    : ''),
                actions: taskActions.length > 0 ? taskActions : undefined,
              });

              if (task.Type === 'claim_evidence_build' && structuredData) {
                dispatchExecution({ type: 'set-display-mode', mode: 'evidence' });
              } else if (imageBase64) dispatchExecution({ type: 'set-display-mode', mode: 'plot' });
              else if (isReportAgent(task.AssignedTo)) {
                dispatchExecution({ type: 'set-display-mode', mode: 'report' });
              }

              updateNodeVisualState(task.ID, 'completed');
            },
            onError: (errorMessage) => {
              throw new Error(errorMessage);
            },
          },
          controller.signal,
        );
      } catch (error: unknown) {
        if (controller.signal.aborted) return;
        console.error(error);
        const message = error instanceof Error ? error.message : String(error);
        const errorMsg =
          message === 'Failed to fetch'
            ? '哎呀，与后端失联了 📡！可能是大模型思考太久导致连接超时，或者您的本地端口被占用了，请重试一下～'
            : message;

        patchNodeState(task.ID, (prev) => ({
          ...prev,
          logs: `${prev.logs}\n\n[❌ 执行中断] ${errorMsg}`,
        }));
        appendChatMessage({
          role: 'system',
          text: `❌ 节点 **[${task.Name}]** 执行失败。\n\n**错误信息:**\n${errorMsg}`,
        });
        updateNodeVisualState(task.ID, 'failed');
        throw error;
      } finally {
        if (directStream.current === controller) {
          directStream.current = null;
          dispatchExecution({ type: 'set-executing', value: false });
        }
      }
    },
    [stopActivity, readOnly, executionState.isExecuting, appendChatMessage, buildDirectExecutionInputs, executionState.nodeStates, patchNodeState, updateNodeVisualState],
  );

  const handleRunAllTasks = useCallback(
    async (activePlanId: string | null) => {
      if (readOnly || executionState.isExecuting) return;
      stopActivity();
      const current = generation.current;
      if (!activePlanId) {
        appendChatMessage({ role: 'system', text: uiText.noPlanMessage });
        return;
      }

      dispatchExecution({ type: 'set-executing', value: true });
      appendChatMessage({ role: 'system', text: uiText.planStartMessage });

      try {
        await executePlan(activePlanId, identity);
        if (current !== generation.current) return;
        connectPlanStream(activePlanId);
      } catch (error) {
        if (current !== generation.current) return;
        console.error(error);
        dispatchExecution({ type: 'set-executing', value: false });
        appendChatMessage({ role: 'system', text: uiText.planStartFailedMessage });
      }
    },
    [stopActivity, readOnly, appendChatMessage, connectPlanStream, executionState.isExecuting, identity],
  );

  // A public decision never starts a run or a subscription. Only a conflict needs a read.
  const recordPublicDecision = useCallback(async (id: string, cancel: boolean) => {
    if (deciding.current || executionState.isExecuting) return;
    stopActivity();
    const current = generation.current;
    deciding.current = true;
    dispatchExecution({ type: 'set-executing', value: true });
    try {
      let canceled = cancel;
      let refreshed = false;
      try {
        const result = await (cancel ? cancelPlan : approvePlan)(id, identity);
        if (result.plan_id && result.plan_id !== id) throw Error('Unexpected plan');
      } catch (error) {
        if (current !== generation.current || (error as { response?: { status?: number } }).response?.status !== 409) throw error;
        const graph = await readDecision(id, identity);
        canceled = graph.status === 'canceled';
        if (!canceled && graph.approval?.status !== 'approved') throw error;
        refreshed = true;
      }
      if (current !== generation.current) return;
      if (canceled) onCanceled(id);
      else onApproved(id);
      appendChatMessage({ role: 'system', planId: id, text: (refreshed ? '已同步最新状态。' : '') +
        (canceled ? '计划已取消。' : '审批已记录，演示环境不执行计划。') });
    } catch (error) {
      if (current !== generation.current) return;
      const expired = (error as { response?: { status?: number } }).response?.status === 404;
      if (expired) onExpired(id);
      appendChatMessage({ role: 'system', planId: id,
        text: expired ? expiredPlanMessage : requestMessage(error, '未能记录决定，请检查计划状态。', onLocked) });
    } finally {
      if (current === generation.current) {
        deciding.current = false;
        dispatchExecution({ type: 'set-executing', value: false });
      }
    }
  }, [appendChatMessage, executionState.isExecuting, identity, onApproved, onCanceled, onExpired, onLocked, stopActivity]);

  const handleApproveAndRun = useCallback(
    async (activePlanId: string | null) => {
      if (!activePlanId || executionState.isExecuting) return;
      if (readOnly) return recordPublicDecision(activePlanId, false);
      stopActivity();
      const current = generation.current;
      dispatchExecution({ type: 'set-executing', value: true });
      try {
        await approvePlan(activePlanId, identity);
        if (current !== generation.current) return;
        dispatchExecution({ type: 'set-approval-resolved', value: true });
        await executePlan(activePlanId, identity);
        if (current !== generation.current) return;
        appendChatMessage({ role: 'system', text: '计划已审批，开始执行。' });
        connectPlanStream(activePlanId);
      } catch (error) {
        if (current !== generation.current) return;
        console.error(error);
        dispatchExecution({ type: 'set-executing', value: false });
        appendChatMessage({ role: 'system', text: '计划审批或启动失败，请检查运行状态。' });
      }
    },
    [stopActivity, recordPublicDecision, readOnly, appendChatMessage, connectPlanStream, executionState.isExecuting, identity],
  );

  const handleCancelPlan = useCallback(
    async (activePlanId: string | null) => {
      if (!activePlanId) return;
      if (readOnly) return recordPublicDecision(activePlanId, true);
      const current = generation.current;
      try {
        await cancelPlan(activePlanId, identity);
        if (current !== generation.current) return;
        stopActivity();
        cancelUnfinished();
        dispatchExecution({ type: 'set-executing', value: false });
        appendChatMessage({ role: 'system', text: '计划已取消，未完成任务已停止。' });
      } catch (error) {
        if (current !== generation.current) return;
        console.error(error);
        appendChatMessage({ role: 'system', text: '取消计划失败，请刷新计划状态后重试。' });
      }
    },
    [readOnly, recordPublicDecision, appendChatMessage, identity, stopActivity, cancelUnfinished],
  );

  const handleRetryFailedPlan = useCallback(
    async (activePlanId: string | null) => {
      if (!activePlanId || executionState.isExecuting) return;
      stopActivity();
      const current = generation.current;
      if (readOnly) return;
      const failedNode = nodes.find((node) => node.data.status === 'failed');
      if (!failedNode) return;
      dispatchExecution({ type: 'set-executing', value: true });
      try {
        await retryTask(activePlanId, failedNode.id, identity);
        if (current !== generation.current) return;
        setNodes((current) =>
          current.map((node) =>
            ['failed', 'blocked', 'canceled'].includes(String(node.data.status))
              ? updateNodeStatus(node, 'pending')
              : node,
          ),
        );
        await executePlan(activePlanId, identity);
        if (current !== generation.current) return;
        appendChatMessage({ role: 'system', text: '失败节点已重置，计划开始重试。' });
        connectPlanStream(activePlanId);
      } catch (error) {
        if (current !== generation.current) return;
        console.error(error);
        dispatchExecution({ type: 'set-executing', value: false });
        appendChatMessage({ role: 'system', text: '重试计划失败，请检查节点状态。' });
      }
    },
    [stopActivity, readOnly, appendChatMessage, connectPlanStream, executionState.isExecuting, identity, nodes, setNodes],
  );

  const onNodeClick = useCallback(
    (_: unknown, node: Node) => {
      const taskData = node.data.task as Task;
      if (!taskData) return;
      session.current?.follow(false, taskData.ID);
      dispatchExecution({
        type: 'select-task',
        task: taskData,
        state: executionState.nodeStates[taskData.ID],
      });
    },
    [executionState.nodeStates],
  );

  const handleOpenTaskView = useCallback(
    (taskId: string, mode: 'plot' | 'report') => {
      const targetNode = nodes.find((n) => n.id === taskId);
      if (!targetNode) return;
      onNodeClick(null, targetNode);
      dispatchExecution({ type: 'set-display-mode', mode });
    },
    [nodes, onNodeClick],
  );

  const appendSelectedTaskLog = useCallback(
    (line: string) => {
      if (!executionState.selectedTask) return;
      appendNodeLog(executionState.selectedTask.ID, line);
    },
    [appendNodeLog, executionState.selectedTask],
  );

  useEffect(() => stopActivity, [stopActivity]);

  const setDisplayMode = useCallback(
    (mode: ExecutionDisplayMode) => {
      session.current?.follow(false);
      dispatchExecution({ type: 'set-display-mode', mode });
    },
    [],
  );

  const closeTaskPanel = useCallback(() => {
    session.current?.follow(false, null);
    dispatchExecution({ type: 'close-task' });
  }, []);

  const resetRuntimeState = useCallback(() => {
    stopActivity();
    dispatchExecution({ type: 'reset' });
  }, [stopActivity]);

  return {
    executionState,
    hydrate,
    restore,
    replay,
    pauseReplay: () => session.current?.pause(true),
    resumeReplay: () => session.current?.pause(false),
    seekReplay: (index: number) => session.current?.seek(index),
    setReplaySpeed: (factor: number) => session.current?.speed(factor),
    setReplayFollow: (enabled: boolean) => session.current?.follow(enabled),
    stopReplay: () => session.current?.stop(),
    selectedTaskState,
    onNodeClick,
    handleOpenTaskView,
    handleExecuteTask,
    handleRunAllTasks,
    handleApproveAndRun,
    handleCancelPlan,
    handleRetryFailedPlan,
    appendSelectedTaskLog,
    setDisplayMode,
    closeTaskPanel,
    resetRuntimeState,
  };
}
