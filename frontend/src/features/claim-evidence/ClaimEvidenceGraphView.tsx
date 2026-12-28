import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { Background, ControlButton, Controls, MarkerType, Position, ReactFlow, useReactFlow, useStore, type Edge, type Node } from '@xyflow/react';
import { AlertTriangle, CheckCircle2, CircleHelp, FileSearch, Link2, Scan, XCircle } from 'lucide-react';

import { compactText, producer, taskLabel } from '../../contracts/recording';
import { ReviewNote, type RecordingProps } from '../execution/RecordedArtifacts';

type ClaimStatus =
  | 'verified'
  | 'partially_reproduced'
  | 'contradicted'
  | 'unverifiable'
  | 'blocked_by_missing_asset';

type DisplayClaimStatus = ClaimStatus | 'condition_unverified';

interface ClaimEvidenceNode {
  id: string;
  artifact_key: string;
  evidence_type: string;
  sha256?: string;
  available: boolean;
  summary?: string;
}

interface CriterionVerdict {
  criterion_id: string;
  description: string;
  status: DisplayClaimStatus;
  recorded_status?: ClaimStatus;
  confidence: number;
  observed_value?: string;
  evidence_ids: string[];
  reason: string;
}

interface ClaimResult {
  claim_id: string;
  title: string;
  statement: string;
  source_locator: string;
  claim_type: string;
  status: DisplayClaimStatus;
  recorded_status?: ClaimStatus;
  confidence: number;
  criteria: CriterionVerdict[];
}

interface ClaimEvidenceGraph {
  version: string;
  status: string;
  status_reason?: string;
  rubric_sha256: string;
  evidence: ClaimEvidenceNode[];
  claims: ClaimResult[];
  summary: {
    total_claims: number;
    total_criteria: number;
    verified: number;
    partially_reproduced: number;
    contradicted: number;
    unverifiable: number;
    blocked_by_missing_asset: number;
    condition_unverified?: number;
    recorded_verified?: number;
    criterion_evidence_coverage: number;
  };
}

interface VisualNodeDetail {
  kind: 'claim' | 'criterion' | 'evidence' | 'gap';
  title: string;
  status?: DisplayClaimStatus;
  recordedStatus?: ClaimStatus;
  description?: string;
  reason?: string;
  metadata: string[];
}

interface VisualNodeData extends Record<string, unknown> {
  label: ReactNode;
  detail: VisualNodeDetail;
}

interface ClaimEvidenceGraphViewProps extends RecordingProps {
  rawGraph: string;
  reviewNote?: string;
  expanded?: boolean;
  compact?: boolean;
  replaying?: boolean;
}

const statusConfig: Record<DisplayClaimStatus, { label: string; shortLabel: string; color: string; background: string; border: string }> = {
  verified: { label: '已验证', shortLabel: '已验证', color: '#166534', background: '#f0fdf4', border: '#86efac' },
  partially_reproduced: { label: '部分复现', shortLabel: '部分复现', color: '#92400e', background: '#fffbeb', border: '#fbbf24' },
  contradicted: { label: '与证据矛盾', shortLabel: '与证据矛盾', color: '#991b1b', background: '#fef2f2', border: '#fca5a5' },
  unverifiable: { label: '不可验证', shortLabel: '不可验证', color: '#475569', background: '#f8fafc', border: '#cbd5e1' },
  blocked_by_missing_asset: { label: '缺少资产', shortLabel: '缺少资产', color: '#075985', background: '#f0f9ff', border: '#7dd3fc' },
  condition_unverified: { label: '条件未核实（人工复核修正）', shortLabel: '条件未核实', color: '#92400e', background: '#fffbeb', border: '#f59e0b' },
};

const nodeBaseStyle: CSSProperties = {
  borderRadius: 6,
  boxShadow: '0 3px 10px rgba(15, 23, 42, 0.08)',
  padding: 0,
  overflow: 'hidden',
  fontSize: 12,
};

const boundedPercent = (value: number) => `${Math.round(Math.max(0, Math.min(1, value || 0)) * 100)}%`;

const isClaimEvidenceGraph = (value: unknown): value is ClaimEvidenceGraph => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ClaimEvidenceGraph>;
  return (
    candidate.version === 'claim.evidence/v1' &&
    Array.isArray(candidate.claims) &&
    candidate.claims.every((claim) => Boolean(claim?.claim_id) && Array.isArray(claim?.criteria)) &&
    Array.isArray(candidate.evidence) &&
    candidate.evidence.every((evidence) => Boolean(evidence?.id) && Boolean(evidence?.artifact_key)) &&
    Boolean(candidate.summary) &&
    typeof candidate.summary?.total_claims === 'number' &&
    typeof candidate.summary?.total_criteria === 'number'
  );
};

const parseGraph = (rawGraph: string): ClaimEvidenceGraph | null => {
  try {
    const parsed = JSON.parse(rawGraph) as unknown;
    return isClaimEvidenceGraph(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const statusNodeLabel = (eyebrow: string, title: string, status: DisplayClaimStatus, detail?: string) => {
  const config = statusConfig[status] ?? statusConfig.unverifiable;
  return (
    <div className="w-full text-left" style={{ color: config.color }}>
      <div className="flex items-center justify-between gap-2 border-b px-3 py-2" style={{ borderColor: config.border }}>
        <span className="font-mono text-[10px] font-semibold">{eyebrow}</span>
        <span className="text-[10px] font-semibold">{config.shortLabel}</span>
      </div>
      <div className="px-3 py-2">
        <div className="line-clamp-3 wrap-anywhere font-semibold leading-4">{compactText(plainMath(title), 76)}</div>
        {detail && <div className="mt-1 text-[10px] leading-4 opacity-75">{detail}</div>}
      </div>
    </div>
  );
};

const evidenceNodeLabel = (evidence: ClaimEvidenceNode) => (
  <div className="w-full text-left text-cyan-950">
    <div className="flex items-center gap-2 border-b border-cyan-200 bg-cyan-50 px-3 py-2">
      <FileSearch className="h-3.5 w-3.5" />
      <span className="font-mono text-[10px] font-semibold">{evidence.evidence_type}</span>
    </div>
    <div className="px-3 py-2">
      <div className="break-all font-semibold leading-4">{evidence.artifact_key}</div>
      <div className="mt-1 font-mono text-[9px] text-cyan-700">{evidence.sha256 ? evidence.sha256.slice(0, 12) : '未记录摘要'}</div>
    </div>
  </div>
);

const gapNodeLabel = () => (
  <div className="w-full text-left text-slate-700">
    <div className="flex items-center gap-2 border-b border-dashed border-slate-300 bg-slate-50 px-3 py-2">
      <CircleHelp className="h-3.5 w-3.5" />
      <span className="text-[10px] font-semibold">证据缺口</span>
    </div>
    <div className="px-3 py-2 font-semibold">未引用可用证据</div>
  </div>
);

const evidenceNames: Record<string, string> = {
  run_metrics: '运行指标', comparison_report: '对比报告', repo_manifest: '仓库清单',
  reproduction_mode_report: '复现模式', dependency_install_report: '依赖安装',
  paper_debug_report: '调试报告', paper_patch_manifest: '补丁记录', rerun_metrics: '重跑指标',
  parsed_paper: '论文解析', rerun_report: '重跑报告',
};

const buildVisualGraph = (graph: ClaimEvidenceGraph): { nodes: Node<VisualNodeData>[]; edges: Edge[] } => {
  const nodes: Node<VisualNodeData>[] = [];
  const edges: Edge[] = [];
  const referencedEvidence = new Map<string, { evidence: ClaimEvidenceNode; positions: number[] }>();
  const evidenceByID = new Map(graph.evidence.map((item) => [item.id, item]));
  let criterionRow = 0;

  for (const claim of graph.claims) {
    const claimCriterionPositions: number[] = [];
    for (const criterion of claim.criteria) {
      const y = 50 + criterionRow * 156;
      criterionRow += 1;
      claimCriterionPositions.push(y);
      const config = statusConfig[criterion.status] || statusConfig.unverifiable;
      nodes.push({
        id: criterion.criterion_id,
        position: { x: 360, y },
        sourcePosition: Position.Right,
        targetPosition: Position.Left,
        style: { ...nodeBaseStyle, width: 310, border: `1px solid ${config.border}`, background: config.background },
        data: {
          label: statusNodeLabel(criterion.criterion_id, criterion.description, criterion.status, `模型自评置信度 ${boundedPercent(criterion.confidence)}（非校准概率）`),
          detail: {
            kind: 'criterion',
            title: criterion.criterion_id,
            status: criterion.status,
            recordedStatus: criterion.recorded_status,
            reason: criterion.reason,
            metadata: [
              `准则：${criterion.description}`,
              `模型自评置信度：${boundedPercent(criterion.confidence)}（非校准概率）`,
              criterion.observed_value ? `观测值：${criterion.observed_value}` : '观测值：未提供',
            ],
          },
        },
      });
      edges.push({
        id: `${claim.claim_id}-${criterion.criterion_id}`,
        source: claim.claim_id,
        target: criterion.criterion_id,
        markerEnd: { type: MarkerType.ArrowClosed, color: '#94a3b8' },
        style: { stroke: '#94a3b8', strokeWidth: 1.5 },
      });

      if ((criterion.evidence_ids ?? []).length === 0) {
        const gapID = `gap-${criterion.criterion_id}`;
        referencedEvidence.set(gapID, {
          evidence: { id: gapID, artifact_key: 'missing_evidence', evidence_type: 'gap', available: false },
          positions: [y],
        });
        edges.push({
          id: `${criterion.criterion_id}-${gapID}`,
          source: criterion.criterion_id,
          target: gapID,
          animated: true,
          markerEnd: { type: MarkerType.ArrowClosed, color: config.color },
          style: { stroke: config.color, strokeDasharray: '5 4', strokeWidth: 1.5 },
        });
      } else {
        for (const evidenceID of criterion.evidence_ids) {
          const evidence = evidenceByID.get(evidenceID);
          if (!evidence) continue;
          const existing = referencedEvidence.get(evidenceID);
          if (existing) existing.positions.push(y);
          else referencedEvidence.set(evidenceID, { evidence, positions: [y] });
          edges.push({
            id: `${criterion.criterion_id}-${evidenceID}`,
            source: criterion.criterion_id,
            target: evidenceID,
            markerEnd: { type: MarkerType.ArrowClosed, color: config.color },
            style: { stroke: config.color, strokeWidth: 1.8 },
          });
        }
      }
    }

    const claimY = claimCriterionPositions.length > 0
      ? claimCriterionPositions.reduce((sum, position) => sum + position, 0) / claimCriterionPositions.length
      : 50;
    const claimConfig = statusConfig[claim.status] || statusConfig.unverifiable;
    nodes.push({
      id: claim.claim_id,
      type: 'input',
      position: { x: 20, y: claimY },
      sourcePosition: Position.Right,
      style: { ...nodeBaseStyle, width: 230, border: `1px solid ${claimConfig.border}`, background: claimConfig.background },
      data: {
        label: statusNodeLabel(claim.claim_id, claim.title, claim.status, claim.claim_type),
        detail: {
          kind: 'claim',
          title: claim.title,
          status: claim.status,
          recordedStatus: claim.recorded_status,
          description: claim.statement,
          metadata: [
            `来源：${claim.source_locator || '未标注'}`,
            `类型：${claim.claim_type}`,
            `模型自评置信度：${boundedPercent(claim.confidence)}（非校准概率）`,
          ],
        },
      },
    });
  }

  const evidencePlacements = [...referencedEvidence.entries()]
    .map(([id, value]) => ({
      id,
      ...value,
      // Keep shared evidence visible beside its first reference in tall overviews.
      desiredY: graph.claims.length > 2 ? value.positions[0]
        : value.positions.reduce((sum, position) => sum + position, 0) / value.positions.length,
    }))
    .sort((left, right) => left.desiredY - right.desiredY);
  let previousY = -90;
  for (const placement of evidencePlacements) {
    const y = Math.max(placement.desiredY, previousY + 120);
    previousY = y;
    const isGap = placement.evidence.evidence_type === 'gap';
    nodes.push({
      id: placement.id,
      type: 'output',
      position: { x: 800, y },
      targetPosition: Position.Left,
      style: {
        ...nodeBaseStyle,
        width: 225,
        border: isGap ? '1px dashed #94a3b8' : '1px solid #67e8f9',
        background: isGap ? '#f8fafc' : '#ecfeff',
      },
      data: {
        label: isGap ? gapNodeLabel() : evidenceNodeLabel(placement.evidence),
        detail: isGap
          ? {
              kind: 'gap',
              title: '未引用可用证据',
              description: '该准则没有引用可用的运行、指标、对照或图表证据，因此不能被判定为已验证。',
              metadata: [],
            }
          : {
              kind: 'evidence',
              title: placement.evidence.artifact_key,
              description: placement.evidence.summary || '已记录产物，但没有摘要。',
              metadata: [
                `类型：${placement.evidence.evidence_type}`,
                `SHA-256：${placement.evidence.sha256 || '未记录'}`,
              ],
            },
      },
    });
  }

  return { nodes, edges };
};

const DetailIcon = ({ detail }: { detail: VisualNodeDetail }) => {
  if (detail.kind === 'evidence') return <Link2 className="h-4 w-4 text-cyan-700" />;
  if (detail.kind === 'gap') return <CircleHelp className="h-4 w-4 text-slate-500" />;
  if (detail.status === 'verified') return <CheckCircle2 className="h-4 w-4 text-green-700" />;
  if (detail.status === 'contradicted') return <XCircle className="h-4 w-4 text-red-700" />;
  return <AlertTriangle className="h-4 w-4 text-amber-700" />;
};

const risk: DisplayClaimStatus[] = [
  'contradicted',
  'condition_unverified',
  'unverifiable',
  'blocked_by_missing_asset',
  'partially_reproduced',
  'verified',
];
const plainMath = (s: string) => s.replaceAll('$1/\\sqrt{d_k}$', '1/√dₖ').replaceAll('$ T = 1.5 $', 'T = 1.5');

function projectDisplayGraph(graph: ClaimEvidenceGraph, applyDebugReview: boolean): ClaimEvidenceGraph {
  if (!applyDebugReview) return graph;
  let adjustedCount = 0;
  const claims = graph.claims.map((claim) => {
    if (claim.status !== 'verified') return claim;
    adjustedCount += 1;
    return {
      ...claim,
      recorded_status: 'verified' as ClaimStatus,
      status: 'condition_unverified' as DisplayClaimStatus,
      criteria: claim.criteria.map((criterion) =>
        criterion.status === 'verified'
          ? { ...criterion, recorded_status: 'verified' as ClaimStatus, status: 'condition_unverified' as DisplayClaimStatus }
          : criterion,
      ),
    };
  });
  return {
    ...graph,
    claims,
    summary: {
      ...graph.summary,
      verified: Math.max(0, graph.summary.verified - adjustedCount),
      condition_unverified: adjustedCount,
      recorded_verified: graph.summary.verified,
    },
  };
}

function SourceLink({ name, recordedCase, onJump }: RecordingProps & { name: string }) {
  const source = recordedCase?.plan && producer(recordedCase.plan, name);
  const label = evidenceNames[name] ?? name;
  return source ? <button data-task-id={source.id} title={'查看' + taskLabel(source.name)}
    onClick={() => onJump?.(source.id)} className="rounded-md bg-blue-50 px-2 py-1 text-xs font-medium text-blue-800 hover:underline">
    {label} ↗
  </button> : <span>{label}</span>;
}

const focusOptions = { padding: 0.07, minZoom: 0.85, maxZoom: 1.1 };

function OverviewControls() {
  const { setViewport } = useReactFlow();
  const width = useStore(s => s.width);
  const reset = useCallback(() => {
    if (!width) return;
    // Lane bounds are x=20..1025, with the first criterion at y=50.
    const zoom = Math.max(0.9, Math.min(1.1, width / 1045));
    void setViewport({ x: Math.max(0, (width - 1045 * zoom) / 2), y: 12 - 50 * zoom, zoom });
  }, [setViewport, width]);
  useEffect(reset, [reset]);
  return <Controls position="bottom-right" showInteractive={false} showFitView={false} orientation="horizontal">
    <ControlButton onClick={reset} title="回到总览顶部" aria-label="回到总览顶部"><Scan /></ControlButton>
  </Controls>;
}

export function ClaimEvidenceGraphView({ rawGraph, reviewNote, compact, expanded, replaying, recordedCase, onJump }: ClaimEvidenceGraphViewProps) {
  const parsedGraph = useMemo(() => parseGraph(rawGraph), [rawGraph]);
  const hasHumanOverride = Boolean(parsedGraph && recordedCase?.id === 'debug' && !replaying);
  const graph = useMemo(() => parsedGraph ? projectDisplayGraph(parsedGraph, hasHumanOverride) : null, [parsedGraph, hasHumanOverride]);
  const [filter, setFilter] = useState<DisplayClaimStatus>();
  const [claimId, setClaimId] = useState(() => expanded && graph
    ? [...graph.claims].sort((a,b) => risk.indexOf(a.status) - risk.indexOf(b.status))[0]?.claim_id ?? '' : '');
  const [selectedNodeID, select] = useState('');
  const claims = useMemo(() => (graph?.claims ?? [])
    .filter(c => (!filter || c.status === filter) && (!claimId || claimId === c.claim_id))
    .sort((a,b) => risk.indexOf(a.status) - risk.indexOf(b.status)), [graph, filter, claimId]);
  const visual = useMemo(() => graph && !compact ? buildVisualGraph({ ...graph, claims }) : null, [graph, claims, compact]);
  if (!graph) return <p className="p-4 text-sm text-red-700">证据图数据无法解析，请查看分析报告。</p>;

  const overview = claims.length > 2;
  const criteria = graph.claims.flatMap(c => c.criteria);
  const links = new Map(graph.evidence.map(e => [e.id, e]));
  const covered = criteria.filter(c => c.evidence_ids?.some(id => links.has(id))).length;
  const observed = criteria.filter(c => c.observed_value?.trim()).length;
  const detail = visual?.nodes.find(n => n.id === selectedNodeID)?.data.detail
    ?? visual?.nodes.find(n => n.data.detail.kind === 'criterion')?.data.detail;
  const filters: [DisplayClaimStatus, string][] = (
    hasHumanOverride
      ? ['contradicted', 'condition_unverified', 'unverifiable', 'blocked_by_missing_asset', 'partially_reproduced', 'verified']
      : ['contradicted', 'blocked_by_missing_asset', 'unverifiable', 'partially_reproduced', 'verified']
  ).map(status => [status as DisplayClaimStatus, statusConfig[status as DisplayClaimStatus].shortLabel]);

  return <div className={compact ? 'p-3' : 'flex h-full min-h-[32rem] flex-col'}>
    <div className={`rounded-lg bg-slate-50 px-3 text-xs leading-5 text-slate-700 ${compact ? 'py-2' : 'py-1 md:flex md:flex-wrap md:gap-x-4'}`}>
      <p><b>准则证据引用覆盖率 {covered}/{criteria.length}</b>（其中 {observed} 条含观测值，仅计引用关联）</p>
      {hasHumanOverride ? (
        <div className="w-full">
          <p className="font-semibold text-amber-900">
            展示状态已依人工复核修正 · 当前已验证 {graph.summary.verified}/{graph.claims.length}（{graph.summary.condition_unverified ?? 0} 项下调为条件未核实）
          </p>
          <details className="mt-1 text-slate-600">
            <summary className="cursor-pointer font-medium">
              录制时自动判定对照：{graph.summary.recorded_verified ?? 0}/{graph.claims.length} 已通过（点击展开，未覆盖历史记录）
            </summary>
            <p className="mt-1 leading-5">录制时自动门禁将 2 项数值匹配主张判定为已通过；本次未改写历史快照亦未宣称升级自动门禁，仅在前端展示态按人工复核修正。</p>
          </details>
        </div>
      ) : (
        <p className="font-semibold text-blue-900">{recordedCase && '录制时'}主张验证通过率 {graph.summary.verified}/{graph.claims.length}</p>
      )}
      {graph.status !== 'assessed' && <p>判定降级 · {graph.status_reason || '部分准则缺少完整判定'}</p>}
    </div>
    <ReviewNote note={reviewNote} debug={recordedCase?.id === 'debug'} dense={!compact} />
    <p className="mt-1 text-[11px] text-slate-500">异常与未核实项优先置顶显示，点击状态卡按类别筛选。</p>
    <div className={`grid gap-1 ${compact ? 'my-2 grid-cols-3' : hasHumanOverride ? 'my-1 grid-cols-3 md:grid-cols-6' : 'my-1 grid-cols-3 md:grid-cols-5'}`}>
      {filters.map(([status, label]) => {
        const config = statusConfig[status];
        const count = status === 'condition_unverified'
          ? (graph.summary.condition_unverified ?? 0)
          : (graph.summary[status] ?? 0);
        return <button key={status} aria-pressed={filter === status}
          className={`rounded-lg border text-xs hover:underline ${compact ? 'px-1 py-1.5' : 'px-1.5 py-1 md:flex md:items-center md:justify-center md:gap-1'}`}
          style={{ color: config.color, background: config.background, borderColor: filter === status ? config.color : config.border }}
          onClick={() => { select(''); setClaimId(''); setFilter(filter === status ? undefined : status); }}>
          <b className="block text-base">{count}</b>{label}
        </button>;
      })}
    </div>
    {!claims.length && <p className="p-3 text-sm">此状态下没有主张。再次点击筛选项查看全部。</p>}
    {compact ? claims.map(c => {
      const claimStatusCfg = statusConfig[c.status] ?? statusConfig.unverifiable;
      return <article key={c.claim_id} className="mb-3 rounded-xl border border-slate-200 p-3 text-sm leading-5 text-slate-700">
      <div className="mb-1 flex items-start justify-between gap-2 text-xs font-semibold" style={{ color: claimStatusCfg.color }}>
        <code>{c.claim_id}</code>
        <span className="rounded px-1.5 py-0.5 text-right" style={{ background: claimStatusCfg.background, border: `1px solid ${claimStatusCfg.border}` }}>
          {claimStatusCfg.label}
        </span>
      </div>
      <h4 className="font-semibold text-slate-900">{plainMath(c.title)}</h4>
      {c.recorded_status === 'verified' && c.status === 'condition_unverified' && (
        <details className="mt-2 rounded bg-amber-50/70 px-2 py-1 text-xs text-amber-950">
          <summary className="cursor-pointer font-medium">录制时自动判定：已通过（历史对照）</summary>
          <p className="mt-1 leading-5">录制时自动门禁仅核对数值匹配即放行；人工复核指出 CIFAR-10 / ResNet-110 / 15-bin 实验条件缺乏独立证明，展示状态已依人工复核修正。</p>
        </details>
      )}
      {c.criteria.map(criterion => <div key={criterion.criterion_id} className="mt-3 border-t border-slate-200 pt-2">
        <p className="text-xs font-semibold" style={{ color: statusConfig[criterion.status]?.color }}>
          准则 {criterion.criterion_id.split('-').at(-1)} · {statusConfig[criterion.status]?.label}
        </p>
        <p className="my-1">{plainMath(criterion.description)}</p>
        <p>观测值 <b className="font-mono text-blue-900">{criterion.observed_value || '未提供'}</b></p>
        <p className="text-xs text-slate-600">模型自评置信度 {boundedPercent(criterion.confidence)}（非校准概率）</p>
        <div className="my-2 flex flex-wrap items-center gap-1 text-xs">证据
          {criterion.evidence_ids?.length ? criterion.evidence_ids.map(id => <SourceLink key={id}
            name={links.get(id)?.artifact_key ?? id} recordedCase={recordedCase} onJump={onJump} />) : '未引用'}
        </div>
        <details className="text-xs leading-5">
          <summary className="cursor-pointer text-slate-600">模型裁决说明（未经逐句核验）</summary>
          {plainMath(criterion.reason || '')}
        </details>
      </div>)}
    </article>;
    }) : visual && <>
      <select name="claim" aria-label="聚焦论文主张" className="mx-3 mb-1 rounded-md border border-slate-200 p-2 text-sm md:py-1"
        value={claimId} onChange={event => { setFilter(undefined); setClaimId(event.target.value); select(''); }}>
        <option value="">{filter ? '按状态筛选 · 选择单条主张' : '完整拓扑总览 · 选择单条主张聚焦'}</option>
        {graph.claims.map(c => <option key={c.claim_id} value={c.claim_id}>{c.claim_id} · {plainMath(c.title)}</option>)}
      </select>
      {claims.length > 0 && <div className="grid shrink-0 grid-cols-3 bg-slate-50 py-1 text-center text-sm font-semibold text-slate-700">
        {['论文主张', '独立判定准则', '运行证据'].map(title => <span key={title} data-column={title}>{title}</span>)}
        <span className="col-span-3 text-xs font-normal text-slate-500 md:hidden">拖动画布查看其他泳道，双指缩放</span>
      </div>}
      {claims.length > 0 && <div className="min-h-48 flex-1">
        <ReactFlow key={graph.rubric_sha256 + claimId + filter + String(hasHumanOverride)} nodes={visual.nodes} edges={visual.edges}
          fitView={!overview} fitViewOptions={focusOptions} panOnScroll={overview} zoomOnScroll={!overview}
          minZoom={overview ? 0.75 : 0.3} maxZoom={2} nodesDraggable={false} nodesConnectable={false}
          onNodeClick={(_, node) => select(node.id)} proOptions={{ hideAttribution: true }}>
          <Background color="#cbd5e1" gap={20} size={1} />
          {overview ? <OverviewControls /> :
            <Controls position="bottom-right" showInteractive={false} orientation="horizontal" fitViewOptions={focusOptions} />}
        </ReactFlow>
      </div>}
      {detail && <div className="max-h-[20dvh] shrink-0 overflow-y-auto border-t border-slate-200 p-3 text-xs leading-5">
        <b className="flex flex-wrap items-center gap-2"><DetailIcon detail={detail} /><span>{plainMath(detail.title)}</span>
          {detail.status && <span className="rounded px-2 py-0.5" style={{ color: statusConfig[detail.status]?.color,
            background: statusConfig[detail.status]?.background }}>{statusConfig[detail.status]?.label}</span>}
          {detail.kind === 'evidence' && <SourceLink name={detail.title} recordedCase={recordedCase} onJump={onJump} />}
        </b>
        {detail.recordedStatus === 'verified' && detail.status === 'condition_unverified' && (
          <details className="my-1 rounded bg-amber-50/70 px-2 py-1 text-amber-950">
            <summary className="cursor-pointer font-medium">录制时自动判定：已通过（历史对照）</summary>
            <p className="mt-1">展示状态已依人工复核修正：数值匹配但 CIFAR-10 / ResNet-110 / 15-bin 实验条件缺乏独立证明。</p>
          </details>
        )}
        {detail.metadata.map(item => <p key={item}>{plainMath(item)}</p>)}
        {detail.reason && <p><b>模型裁决说明（未经逐句核验）</b> {plainMath(detail.reason)}</p>}
        {detail.description && <p>{plainMath(detail.description)}</p>}
      </div>}
    </>}
  </div>;
}
