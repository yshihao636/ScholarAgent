import type { DemoCase, PublicDemo } from '../../contracts/workspace';
import { API_BASE_URL } from '../../config/env';
import type {
  ChatResponse,
  ExecutePlanResponse,
  ExecuteTaskPayload,
  PlanEvent,
  PlanGraph,
  PlanResponse,
	UploadedFile,
} from '../../contracts/api';
import { DIRECT_EXECUTION_EVENTS, PLAN_STREAM_EVENT_NAME, isPlanTerminalEvent } from '../../contracts/events';
import { httpClient } from './httpClient';

export async function getBootstrap(signal?: AbortSignal) {
  const { data } = await httpClient.get<PublicDemo | { demo_mode: '' }>('/api/demo/bootstrap', { signal });
  if (data.demo_mode === '') return null;
  if (data.demo_mode !== 'public_readonly') throw new Error('Unknown workspace mode');
  return data;
}

// Only the public catalogue uses this cache. A subscriber can disappear while
// another view is waiting for the same snapshot, so cancellation is view-local.
const snapshots = new Map<string, DemoCase>();
const inFlight = new Map<string, Promise<DemoCase>>();

export const cachedDemoCase = (id: string) => snapshots.get(id);

export function getDemoCase(id: string): Promise<DemoCase> {
  const hit = snapshots.get(id);
  if (hit) return Promise.resolve(hit);
  const pending = inFlight.get(id);
  if (pending) return pending;
  const request = fetch(API_BASE_URL + '/api/demo/cases/' + encodeURIComponent(id), { credentials: 'omit' })
    .then(async response => {
      if (!response.ok) throw Error('Snapshot unavailable');
      const item: DemoCase = await response.json();
      if (item.id !== id || !Array.isArray(item.plan?.nodes) || !Array.isArray(item.events)) throw Error('Unexpected case');
      snapshots.set(id, item);
      return item;
    }).finally(() => inFlight.delete(id));
  inFlight.set(id, request);
  return request;
}

export async function unlockDemo(code: string) {
  await httpClient.post('/api/demo/unlock', { code });
  return getBootstrap();
}

export interface RequestIdentity {
  userId: string;
  sessionId: string;
}

const buildIdentityHeaders = (identity: RequestIdentity) => ({
  'X-User-Id': identity.userId,
  'X-Session-Id': identity.sessionId,
});

export const createPlan = async (intent: string, identity: RequestIdentity, attachments: string[] = []): Promise<PlanResponse> => {
  const response = await httpClient.post<PlanResponse>('/api/plan', { intent, attachments }, { headers: buildIdentityHeaders(identity) });
  return response.data;
};

export const uploadFile = async (file: File, identity: RequestIdentity): Promise<UploadedFile> => {
  const formData = new FormData();
  formData.append('file', file);
  const response = await httpClient.post<UploadedFile>('/api/uploads', formData, {
    headers: buildIdentityHeaders(identity),
    timeout: 120_000,
  });
  return response.data;
};

export const chat = async (message: string, identity: RequestIdentity): Promise<ChatResponse> => {
  const response = await httpClient.post<ChatResponse>('/api/chat', { message }, { headers: buildIdentityHeaders(identity) });
  return response.data;
};

export const executePlan = async (planId: string, identity: RequestIdentity): Promise<ExecutePlanResponse> => {
	const response = await httpClient.post<ExecutePlanResponse>(`/api/plans/${planId}/execute`, {}, { headers: buildIdentityHeaders(identity) });
	return response.data;
};

export async function readDecision(planId: string, identity: RequestIdentity) {
  const { data } = await httpClient.get<{ plan_graph: PlanGraph }>('/api/plans/' + encodeURIComponent(planId),
    { headers: buildIdentityHeaders(identity) });
  if (data.plan_graph.id !== planId) throw Error('Unexpected plan');
  return data.plan_graph;
}

export const approvePlan = async (planId: string, identity: RequestIdentity): Promise<ExecutePlanResponse> => {
	const response = await httpClient.post<ExecutePlanResponse>(`/api/plans/${planId}/approve`, {}, { headers: buildIdentityHeaders(identity) });
	return response.data;
};

export const cancelPlan = async (planId: string, identity: RequestIdentity): Promise<ExecutePlanResponse> => {
	const response = await httpClient.post<ExecutePlanResponse>(`/api/plans/${planId}/cancel`, {}, { headers: buildIdentityHeaders(identity) });
	return response.data;
};

export const retryTask = async (planId: string, taskId: string, identity: RequestIdentity): Promise<ExecutePlanResponse> => {
	const response = await httpClient.post<ExecutePlanResponse>(
		`/api/plans/${planId}/tasks/${taskId}/retry`,
		{},
		{ headers: buildIdentityHeaders(identity) },
	);
	return response.data;
};

export const getPdfProxyUrl = (url: string): string =>
  `${API_BASE_URL}/api/pdf-proxy?url=${encodeURIComponent(url)}`;

// Read history first. A later graph snapshot cannot predate the cursor;
// events appended in between are picked up on the next subscription.
export async function restorePlan(planId: string, identity: RequestIdentity, signal: AbortSignal) {
  const config = { headers: buildIdentityHeaders(identity), signal };
  const path = '/api/plans/' + encodeURIComponent(planId);
  const { data } = await httpClient.get<{ events: PlanEvent[] | null }>(path + '/events', config);
  const events = data.events ?? [];
  const { data: { plan_graph: graph } } = await httpClient.get<{ plan_graph: PlanGraph }>(path, config);
  if (graph.id !== planId || events.some(e => e.plan_id !== planId)) throw Error('Unexpected plan');
  const start = events.findLastIndex(e =>
    ['plan_started', 'task_retry_requested', 'task_reassigned'].includes(e.event_type));
  return { graph, cursor: events.length, recent: events.slice(Math.max(0, start)) };
}

// Native EventSource cannot send the per-plan identity headers. Every
// connection, including retries, must use the same owner as the command.
export function createPlanEventSource(
  planId: string,
  handlers: { onPlanEvent: (event: PlanEvent) => void; onError: () => void },
  identity: RequestIdentity,
  after = 0,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let reconnect: ReturnType<typeof setTimeout> | undefined;
  let cursor = after;
  let failures = 0;
  function close() {
    clearTimeout(reconnect);
    controller.abort();
  }

  async function connect() {
    const path = '/api/plans/' + encodeURIComponent(planId) + '/stream?after=' + cursor;
    try {
      const response = await fetch(API_BASE_URL + path, {
        signal, credentials: 'include', headers: buildIdentityHeaders(identity),
      });
      if (signal.aborted) return;
      if (response.status === 403 || response.status === 404) {
        handlers.onError();
        return;
      }
      if (!response.ok || !response.body) throw Error('Unable to open event stream');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      while (!signal.aborted) {
        const { done, value } = await reader.read();
        if (signal.aborted) return;
        if (done) break;
        buffer += value;
        const boundary = buffer.lastIndexOf('\n\n');
        if (boundary < 0) continue;
        const frames = parseSseChunk(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + 2);
        for (const frame of frames) {
          if (frame.type === 'error') throw Error('Event log unavailable');
          if (frame.type !== PLAN_STREAM_EVENT_NAME) continue;
          const id = Number(frame.id);
          if (!Number.isSafeInteger(id) || id < 1) throw Error('Invalid event cursor');
          if (id <= cursor) continue;
          const event = JSON.parse(frame.data) as PlanEvent;
          if (event.plan_id !== planId) throw Error('Unexpected plan');
          handlers.onPlanEvent(event);
          cursor = id;
          failures = 0;
          if (signal.aborted || isPlanTerminalEvent(event)) return;
        }
      }
    } catch {
      if (signal.aborted) return;
    }
    if (++failures > 3) handlers.onError();
    else reconnect = setTimeout(connect, 350 * failures);
  }
  void connect();
  return { close };
}
const parseSseChunk = (chunk: string): { type: string; data: string; id: string }[] => {
  const events = chunk.split('\n\n').filter(Boolean);
  return events.map((event) => {
    const lines = event.split('\n');
    let type = 'message';
    let id = '';
    let data = '';
    for (const line of lines) {
      if (line.startsWith('id:')) id = line.slice(3).trim();
      if (line.startsWith('event:')) type = line.substring(6).trim();
      if (line.startsWith('data:')) data += line.substring(5).trim();
    }
    return { type, data, id };
  });
};

export const executeTaskStream = async (
  payload: ExecuteTaskPayload,
  handlers: {
    onLog: (line: string) => void;
    onResult: (rawData: string) => void;
    onError: (errorMessage: string) => void;
  },
  signal?: AbortSignal,
): Promise<void> => {
  const response = await fetch(`${API_BASE_URL}/api/execute`, {
    method: 'POST',
    credentials: 'include',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new Error(`[HTTP ${response.status}] 哎呀，服务器好像开小差了，请稍后再试一次吧～`);
  }

  if (!response.body) {
    throw new Error('您的浏览器版本可能有点老，不支持流式传输呢 😅');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  while (true) {
    let readResult: ReadableStreamReadResult<Uint8Array>;
    try {
      readResult = await reader.read();
    } catch {
      throw new Error('网络连接突然断开了 🔌... 可能是大模型正在深度思考，导致连接超时了，建议刷新页面重试～');
    }

    const { value, done } = readResult;
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const splitIndex = buffer.lastIndexOf('\n\n');
    if (splitIndex < 0) continue;

    const completeChunk = buffer.slice(0, splitIndex);
    buffer = buffer.slice(splitIndex + 2);
    const parsedEvents = parseSseChunk(completeChunk);

    for (const event of parsedEvents) {
      if (event.type === DIRECT_EXECUTION_EVENTS.LOG) {
        handlers.onLog(event.data);
      } else if (event.type === DIRECT_EXECUTION_EVENTS.RESULT) {
        handlers.onResult(event.data);
      } else if (event.type === DIRECT_EXECUTION_EVENTS.ERROR) {
        handlers.onError(event.data);
      }
    }
  }
};
