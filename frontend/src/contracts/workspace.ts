import type { PlanEvent, PlanGraph } from './api';
import { isReplayHighlight } from './replay';

export type WorkspaceMode = 'live_session' | 'demo_case';

export interface DemoCase {
  id: string;
  title: string;
  description: string;
  capture_status: string;
  repo_url?: string;
  commit_sha?: string;
  captured_at?: string;
  model?: string;
  default_selected_task_id?: string;
  review_notes?: Record<string, string>;
  plan?: PlanGraph;
  events?: PlanEvent[];
}

export const caseTitle = (item: DemoCase) => item.id === 'debug' ? '温度校准 · 论文代码调试' : item.title;

type EvalSlot = { count: number } & (
  | { status: 'pending_live_run' }
  | { status: 'verified'; date: string; code_sha: string; dataset: 'synthetic';
      models: string[]; highlights: string; cost: string }
);
export interface PublicDemo {
  demo_mode: 'public_readonly';
  live_llm_enabled: boolean;
  access_required: boolean;
  unlocked: boolean;
  cases: DemoCase[];
  eval_summary: {
    intent: {
      date: string; samples: number; classes: number; parse_failures: number;
      rule_accuracy: number; llm_accuracy: number; auto_accuracy: number;
    };
    repo_discovery: { rounds: number; notes: string[] };
    claim_evidence: EvalSlot;
    research_coding: EvalSlot;
  };
}

// Mirror api.DetectIntentType. The server resolves priority between overlapping intents.
export const isTaskIntent = (input: string) => [
  /复现|reproduce|reproduction|replicate|论文|paper|arxiv|实现算法|消融|ablation|全量训练|完整训练/i,
  /对比|比较|评估|选型|哪个好|哪个更|区别|异同|rag|langchain|llama_?index|haystack|dspy|autogen|crewai|langgraph|framework|框架|测试两|比一比|pk|vs|benchmark|评测/i,
  /调研|综述|梳理文献|查阅文献|计算|代码|运行|执行|画图|绘图|分析|写一个|跑一下|plot|matplotlib|numpy|python/i,
].some(pattern => pattern.test(input));

export function publicPlanMessage(plan: PlanGraph) {
  const input = plan.user_intent ?? '';
  let guide = '计划已生成。选择流程节点查看分工和依赖。';
  if (plan.planning_source === 'template_fallback') guide += '模型输出未通过结构校验，已自动回退至兜底模板。';
  if (plan.approval?.required) guide += '审批只记录你的选择。';
  if (/上传|pdf|本地文件|upload|local file/i.test(input)) guide += '公网不支持上传或读取本地文件，可提供论文标题或 arXiv 编号。';
  if (/直接(?:执行|运行|跑)|(?:运行|执行|跑)(?:一下)?代码|execute|run code/i.test(input)) guide += '公网只生成计划，不执行代码。';
  if (/(?:缺少|没有|缺失|缺乏|私有|私密|无权访问).{0,12}数据|数据(?:集)?.{0,6}(?:缺失|不可用|私有)|(?:private|missing) data/i.test(input)) {
    guide += '缺失或私有数据需自行准备，当前无法核验依赖这些数据的指标。';
  }
  return guide;
}

export const expiredPlanMessage = '计划已过期或因服务重启被清理，请重新生成。';

export function requestMessage(error: unknown, fallback: string, onLocked?: () => void) {
  const response = (error as { response?: { status?: number; data?: { code?: string } } })?.response;
  if (response?.status === 401 && response.data?.code === 'DEMO_LOCKED') onLocked?.();
  switch (response?.status) {
    case 401: return '请检查体验码并重新解锁。';
    case 403: return response.data?.code === 'DEMO_READONLY_BLOCKED'
      ? '只读演示不支持此操作。' : '请求被拒绝，请检查访问权限和来源。';
    case 429: return response.data?.code === 'DEMO_QUOTA'
      ? '模型并发或今日额度已达上限，请稍后再试。' : '请求过于频繁，请稍后再试。';
    case 503: return response.data?.code === 'DEMO_NO_MODEL'
      ? '模型未启用，可以继续浏览案例和评测。' : '当前模型服务不可用，请稍后再试。';
    default: return fallback;
  }
}

export const arxivUrl = (id?: unknown) =>
  typeof id === 'string' && /^\d{4}\.\d{4,5}(v\d+)?$/i.test(id) ? 'https://arxiv.org/abs/' + id : undefined;

export function asMarkdown(text: string) {
  if (!['[', '{'].includes(text.trimStart()[0])) return text;
  try {
    return '```json\n' + JSON.stringify(JSON.parse(text), null, 2) + '\n```';
  } catch {
    return text;
  }
}

export function replayDelay(previous: string, next: string) {
  const delta = Date.parse(next) - Date.parse(previous);
  return Number.isFinite(delta) ? Math.min(450, Math.max(170, delta / 3)) : 170;
}

// Long installation logs can dominate the recording. Scale only the presentation clock.
export function replaySteps(events: PlanEvent[]) {
  // Reserve reading time after the event, before advancing to the next one.
  const results = new Set<string>();
  const steps = events.slice(0, -1).map((event, i) => {
    const { task_id: id, event_type: type, payload } = event;
    const message = String(payload?.message ?? '');
    const highlight = isReplayHighlight(event);
    if (id && (highlight || message.includes('executing paper_code_execute'))) results.add(id);
    if (id && type === 'task_completed' && results.has(id)) return { hold: 1000, weight: 0 };
    if (highlight) return { hold: 760, weight: 0 };
    if (/pip std(out|err):/.test(message)) return { hold: 55, weight: 0 };
    const delay = replayDelay(event.timestamp, events[i + 1].timestamp);
    return { hold: 60, weight: type === 'task_ready' || type === 'artifact_created' ? 60 : delay };
  });
  const reserved = steps.reduce((sum, step) => sum + step.hold, 0);
  const weights = steps.reduce((sum, step) => sum + step.weight, 0);
  const scale = weights ? Math.max(0, 14000 - reserved) / weights : 0;
  return steps.map(({ hold, weight }) => Math.round(hold + weight * scale));
}
