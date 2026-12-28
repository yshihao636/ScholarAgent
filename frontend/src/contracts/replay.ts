import type { Node } from '@xyflow/react';
import type { NodeExecutionState, PlanEvent, PlanGraph, Task } from './api';
import { taskEventState } from './events';

export const resultTasks = new Set(['ablation_design', 'paper_code_execute', 'benchmark_validate', 'claim_evidence_build']);

export function isReplayHighlight(event: PlanEvent) {
  return event.event_type === 'task_retrying' || event.event_type === 'task_failed' ||
    (event.event_type === 'task_log' && /KeyError|applied 1 bounded|bounded ToT explored|built claim evidence graph|benchmark validated/.test(String(event.payload?.message)));
}

export interface ReplayView {
  index: number;
  paused: boolean;
  follow: boolean;
  speed: number;
  focusId?: string;
  artifacts: Record<string, string>;
  retries: Record<string, string[]>;
}

// Prefix projection is intentionally independent of the last painted frame.
// In particular the recorded timestamps can run backwards during a fork.
export function replaySnapshotAt(initialNodes: Node[], events: PlanEvent[], targetIndex: number) {
  const tasks = new Map(initialNodes.map(node => [node.id, node.data.task as Task]));
  const statuses: Record<string, string> = {};
  const nodeStates: Record<string, NodeExecutionState> = {};
  const artifacts: ReplayView['artifacts'] = {};
  const retries: ReplayView['retries'] = {};
  let focusId: string | undefined;
  for (const id of tasks.keys()) {
    statuses[id] = 'pending';
    nodeStates[id] = { logs: '', result: '', code: '', imageBase64: '', structuredData: '' };
  }
  for (const event of events.slice(0, targetIndex + 1)) {
    const { task_id: id, task_status, event_type: type, payload } = event;
    if (!id || !tasks.has(id)) continue;
    nodeStates[id] = taskEventState(nodeStates[id], event);
    if (task_status) statuses[id] = task_status;
    if (type === 'artifact_created') {
      if (Array.isArray(payload?.artifacts)) {
        for (const entry of payload.artifacts) artifacts[entry.key] = entry.value_preview ?? '';
      }
      continue;
    }
    if (type === 'task_retrying') (retries[id] ??= []).push(String(payload?.error ?? ''));
    if (type === 'task_ready' || type === 'plan_started') continue;
    if (!focusId || statuses[focusId] !== 'in_progress' || isReplayHighlight(event) ||
      (type === 'task_completed' && resultTasks.has(tasks.get(id)?.Type ?? ''))) focusId = id;
  }
  return { statuses, nodeStates, focusId, artifacts, retries };
}

export function extractReplayMilestones(plan: PlanGraph, events: PlanEvent[]) {
  const chapters: { index: number; label: string }[] = [];
  function add(label: string, type: string, match: string | RegExp = 'task_completed') {
    const task = plan.nodes.find(node => node.type === type);
    if (!task) return;
    const index = events.findIndex(e => e.task_id === task.id && (typeof match === 'string'
      ? e.event_type === match : e.event_type === 'task_log' && match.test(String(e.payload?.message))));
    if (index >= 0) chapters.push({ index, label });
  }
  if (plan.nodes.some(t => t.type === 'benchmark_validate')) {
    add('数据画像与找仓', 'dataset_profile', /dataset profile:/);
    add('生成适配器', 'benchmark_adapter_generate', /generated adapter/);
    add('调度自动重试', 'benchmark_adapter_preflight', 'task_retrying');
    add('Go 独立重算', 'benchmark_validate');
  } else {
    const ablation = plan.nodes.some(t => t.type === 'ablation_design');
    add(ablation ? '冻结标准' : '冻结8项标准', 'claim_rubric_extract', /froze \d+ paper claim/);
    if (ablation) add('ToT 5选2剪枝', 'ablation_design');
    else add('捕获 KeyError', 'paper_code_execute', /KeyError/);
    add(ablation ? 'CPU 消融运行' : '自动补丁重跑', 'paper_code_execute');
    add(ablation ? '门禁判缺资产' : '门禁裁决', 'claim_evidence_build');
  }
  return chapters;
}
