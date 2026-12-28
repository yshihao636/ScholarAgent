import type { ExecuteTaskResultEvent, NodeExecutionState, PlanEvent } from './api';

export const PLAN_EVENTS = {
  TASK_READY: 'task_ready',
  TASK_STARTED: 'task_started',
  TASK_LOG: 'task_log',
  ARTIFACT_CREATED: 'artifact_created',
  TASK_BLOCKED: 'task_blocked',
  TASK_COMPLETED: 'task_completed',
  TASK_FAILED: 'task_failed',
  PLAN_COMPLETED: 'plan_completed',
  PLAN_FAILED: 'plan_failed',
	PLAN_CANCELED: 'plan_canceled',
} as const;

export const DIRECT_EXECUTION_EVENTS = {
  LOG: 'log',
  HEARTBEAT: 'heartbeat',
  RESULT: 'result',
  ERROR: 'error',
} as const;

export const PLAN_STREAM_EVENT_NAME = 'plan_event';

export const isPlanTerminalEvent = (event: PlanEvent): boolean =>
	event.event_type === PLAN_EVENTS.PLAN_COMPLETED ||
	event.event_type === PLAN_EVENTS.PLAN_FAILED ||
	event.event_type === PLAN_EVENTS.PLAN_CANCELED;

export const pickImageBase64 = (payload: ExecuteTaskResultEvent | Record<string, unknown> | undefined): string => {
  if (!payload) return '';
  const snake = payload.image_base64;
  const legacy = payload.image_base_64;
  return String(snake || legacy || '');
};

// Live execution keeps the parameter inspector. Playback only needs the keys.
export function taskEventState(prev: NodeExecutionState, { event_type: type, payload }: PlanEvent,
  describe?: (title: string, artifacts: unknown) => string): NodeExecutionState {
  let line: string;
  switch (type) {
    case 'task_ready': {
      const inputs = Array.isArray(payload?.inputs) ? payload.inputs : [];
      line = describe ? '[Plan] ready\n' + describe('[Plan Params] 本次上游传入参数', inputs)
        : '就绪' + (inputs.length ? ' · 输入 ' + inputs.map(item => item.key).join(', ') : '');
      break;
    }
    case 'artifact_created': {
      const keys = Array.isArray(payload?.artifact_keys) ? payload.artifact_keys.join(', ') : '';
      line = describe ? '[Plan] artifacts created' + (keys ? ': ' + keys : '') + '\n' +
        describe('[Plan Params] 将传递给下游的参数', payload?.artifacts) : '创建产物 · ' + keys;
      break;
    }
    case 'task_started': line = describe ? '[Plan] started' : '开始执行'; break;
    case 'task_retrying': line = '调度自动重试 · ' + payload?.error; break;
    case 'task_log': line = String(payload?.message || ''); break;
    case 'task_blocked': line = '[Plan] blocked' + (payload?.upstream_task_id ? ' by ' + payload.upstream_task_id : ''); break;
    case 'task_failed': line = '[Plan Error] ' + (payload?.error || 'Task failed'); break;
    case 'task_completed': line = describe ? '[Plan] task_completed' : '执行完成'; break;
    default: return prev;
  }
  const logs = prev.logs ? prev.logs + '\n' + line : line;
  return type !== 'task_completed' ? { ...prev, logs } : {
    logs,
    result: String(payload?.result || payload?.result_summary || prev.result || ''),
    code: String(payload?.code || prev.code || ''),
    structuredData: String(payload?.structured_data || prev.structuredData || ''),
    imageBase64: pickImageBase64(payload) || prev.imageBase64 || '',
  };
}

// Frozen captures preserve array order, including events with identical timestamps.
// Lifecycle summaries are only a fallback for nodes without task_log messages.
export function recordedLogs(events: PlanEvent[]): Record<string, string> {
  const logged = new Set(events.filter(e => e.event_type === 'task_log').map(e => e.task_id));
  const lines = new Map<string, string[]>();
  for (const { task_id: id, event_type: type, payload } of events) {
    if (!id) continue;
    let line = '';
    if (type === 'task_log') line = String(payload?.message ?? '');
    if (type === 'task_retrying') line = '调度自动重试 · ' + payload?.error;
    if (!logged.has(id)) {
      if (type === 'task_started') line = '开始执行';
      if (type === 'artifact_created') line = '创建产物 · ' + (Array.isArray(payload?.artifact_keys) ? payload.artifact_keys.join(', ') : '');
      if (type === 'task_completed') line = '执行完成';
    }
    if (!line) continue;
    const list = lines.get(id) ?? [];
    list.push(line);
    lines.set(id, list);
  }
  return Object.fromEntries(Array.from(lines, ([id, records]) => [id, records.join('\n')]));
}
