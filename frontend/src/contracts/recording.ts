import type { DemoCase } from './workspace';
import type { ExecutionDisplayMode } from '../app/hooks/useScholarRuntime';
import type { PlanGraph } from './api';

export function initialCase(cases: DemoCase[], search: string) {
  const params = new URLSearchParams(search);
  if (params.get('mode') === 'live') return null;
  return cases.find(c => c.id === params.get('case')) ??
    cases.find(c => c.id === 'attention' && c.capture_status === 'captured') ?? null;
}

export function linkedTask(item: DemoCase, search: string): { id?: string; mode?: ExecutionDisplayMode; explicit?: boolean } {
  const params = new URLSearchParams(search);
  const target = params.get('task');
  const task = target && item.plan?.nodes.find(n => n.id === target || n.type === target);
  if (!task) return { id: item.default_selected_task_id };
  const tab = params.get('tab');
  const valid = tab === 'logs' || (tab === 'code' && task.code)
    || (tab === 'plot' && (task.image_base64 || task.image_base_64))
    || (tab === 'evidence' && task.type === 'claim_evidence_build' && task.structured_data)
    || (tab === 'report' && task.result && ['librarian_agent','data_agent','research_coding_agent'].includes(task.assigned_to));
  return { id: task.id, explicit: true, mode: valid ? tab as ExecutionDisplayMode : undefined };
}

export const taskLabel = (name: string) => name.split(' / ')[0]
  .replace('Retrieve Paper Repositories', '检索论文代码仓库')
  .replace(' Paper ', '论文')
  .replace('生成可信评测报告', '生成评测报告');

export function producer(plan: Pick<PlanGraph, 'nodes' | 'artifacts'>, key: string) {
  const id = plan.artifacts?.[key]?.producer_task_id;
  return plan.nodes.find(task => task.id === id) ?? plan.nodes.find(task => task.output_artifacts?.includes(key));
}

export const conclusions: Record<string, { execution: string; result: string }> = {
  attention: { execution: 'CPU 消融', result: '1 已验证 · 1 缺少资产' },
  debug: { execution: '含 1 次补丁修复', result: '0 已验证 · 2 条件未核实 · 1 与证据矛盾 · 5 不可验证' },
  benchmark: { execution: '含 1 次调度重试', result: '独立重算 0.8667' },
};

export const debugNote = '展示状态已依人工复核修正：录制时自动判定 2/8 项通过，人工复核发现两项仅获数值支持，CIFAR-10、ResNet-110 和 15-bin 实验条件仍缺独立证明，已下调为条件未核实（未覆盖历史录制记录）。';

export function compactText(value: string, limit: number) {
  const text = String(value || '').trim();
  if (text.length <= limit) return text;
  const head = text.slice(0, limit);
  if (/[A-Za-z0-9]/.test(text[limit] ?? '') && /[A-Za-z0-9]/.test(head.at(-1) ?? '')) {
    const lastSpace = head.lastIndexOf(' ');
    if (lastSpace >= Math.floor(limit * 0.5)) {
      return `${head.slice(0, lastSpace).trimEnd()}...`;
    }
  }
  return `${head.trimEnd()}...`;
}

export function hallucinationNotice(caseId?: string, taskType?: string): string | undefined {
  if (caseId === 'debug' && taskType === 'paper_parse') {
    return '模型原文编造了作者名「Yishihao Shi」（源测试夹具仓库无此作者署名），并误称在 CIFAR-10 / ResNet-110 / 15-bin 上验证；请以源仓库与节点 11 证据图为准。';
  }
  if (caseId === 'debug' && taskType === 'paper_compare') {
    return '模型原文末尾编造了报告日期「2025-04-05」与虚构工具链版本「Scholar2B v1.3.0」（实际录制时间为 2026-12-25），并误称验证了 CIFAR-10 / ResNet-110 / 15-bin。';
  }
  if (caseId === 'attention' && taskType === 'paper_compare') {
    return '模型原文编造了报告日期「2025-04-05」（实际录制时间为 2026-12-25），且局部说明将 head_dim=16 混写为 d_k=64；请以节点 09 工件与元数据为准。';
  }
  if (caseId === 'benchmark' && taskType === 'framework_report') {
    return '模型原文编造了数据哈希「7a9c1d...f3e8b2」与报告日期「2025-04-05」（实际录制时间为 2026-12-25）；真实哈希与独立重算指标请以节点 10 为准。';
  }
  return undefined;
}

// During replay, correct only the open report. Its original note may cite later measurements.
export function replayCorrection(item: DemoCase, type: string) {
  if (item.id === 'debug' && type === 'claim_evidence_build') return debugNote;
  if (!item.review_notes?.[type]) return;
  if (item.id === 'debug') return '原文误称已验证 CIFAR-10、ResNet-110 和 15-bin ECE。报告本身没有提供这些实验条件的独立证明。';
  if (item.id === 'attention') return '原文误将 head_dim=16（DMODEL=64，4 heads）写为 d_k=64。';
  if (item.id === 'benchmark') return item.review_notes[type];
}
