import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Code, Eye, GitBranch, Loader2, Maximize2, Play, TerminalSquare, X } from 'lucide-react';
import { Markdown } from '../shared/Markdown';
import { ArtifactList, HallucinationNote, RecordedFacts, ReviewNote, type RecordingProps } from './RecordedArtifacts';
import { Preflight, ReplayFacts } from './ReplayFacts';
import type { ReplayView } from '../../contracts/replay';
import type { DemoCase } from '../../contracts/workspace';
import type { ExecutionDisplayMode } from '../../app/hooks/useScholarRuntime';
import { hallucinationNotice, replayCorrection, taskLabel } from '../../contracts/recording';
import type { Task } from '../../contracts/api';
import { ClaimEvidenceGraphView } from '../claim-evidence/ClaimEvidenceGraphView';
import { getAgentIcon } from '../shared/agentVisuals';

interface ExecutionSidebarProps extends RecordingProps {
  recordedCase?: DemoCase;
  replay?: ReplayView;
  reviewNote?: string;
  readOnly?: boolean;
  selectedTask: Task;
  width: string;
  isExecuting: boolean;
  displayMode: ExecutionDisplayMode;
  executionLogs: string;
  executionResult: string;
  executionCode: string;
  executionStructuredData: string;
  executionImage: string;
  logsEndRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  onExecute: () => void;
  onChangeDisplayMode: (mode: ExecutionDisplayMode) => void;
}

const resolveCompactMode = (displayMode: ExecutionDisplayMode) => {
  if (displayMode === 'report-expanded') return 'report';
  if (displayMode === 'plot-expanded') return 'plot';
  if (displayMode === 'evidence-expanded') return 'evidence';
  return displayMode;
};

const reportAgents = new Set(['librarian_agent', 'data_agent', 'research_coding_agent']);

function ReportSource({ task }: { task: Task }) {
  // Match the special, structured report paths in DataAgent and LibrarianAgent.
  const modelText = (task.AssignedTo === 'data_agent' && !['ablation_design', 'claim_evidence_build'].includes(task.Type ?? ''))
    || (task.AssignedTo === 'librarian_agent' && task.Type !== 'claim_rubric_extract');
  return (
    <>
      {modelText && (
        <div className="mb-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs leading-5 text-blue-900">
          模型生成原文（未经逐句事实核验）· 结论与数值请以运行工件、Go 独立重算及证据图为准
        </div>
      )}
      {task.Type === 'claim_evidence_build' && <div className="mb-2 text-xs font-semibold text-blue-900">报告含模型裁决说明（未经逐句核验）</div>}
    </>
  );
}

function RecomputedScores({ raw }: { raw: string }) {
  let report;
  try {
    report = JSON.parse(raw);
  } catch {
    return null;
  }
  if (report?.status !== 'validated' || !report.recomputed) return null;
  const scores = Object.entries(report.recomputed).filter((entry): entry is [string, number] =>
    typeof entry[1] === 'number' && Number.isFinite(entry[1]));
  if (!scores.length) return null;
  return (
    <section className="my-3 rounded-xl bg-blue-50 p-3 text-blue-900">
      <h4 className="text-xs font-semibold">Go 独立重算 · 原始标签</h4>
      <dl className="mt-2 grid grid-cols-2 gap-2">
        {scores.map(([key, value]) => (
          <div key={key}><dt className="text-xs">{key}</dt><dd className="font-mono text-lg">{value.toFixed(4)}</dd></div>
        ))}
      </dl>
      <div className="mt-3 border-t border-blue-200 pt-2 text-xs leading-5">
        <b>适配器报告 · {report.sample_count} 条样本</b>
        {scores.map(([key]) => <div key={key}>{key} · {typeof report.metrics?.[key] === 'number'
          ? report.metrics[key].toFixed(4) : '未提供'}</div>)}
      </div>
    </section>
  );
}

const modes = {
  logs: { title: '记录', icon: TerminalSquare },
  code: { title: '沙箱代码', icon: Code },
  plot: { title: '生成图表', icon: Maximize2 },
  evidence: { title: '证据图', icon: GitBranch },
  report: { title: '分析报告', icon: Eye },
};

export function ExecutionSidebar(props: ExecutionSidebarProps) {
  const {
    selectedTask: task, width, isExecuting, readOnly, displayMode, executionLogs, executionResult,
    executionCode, executionStructuredData, executionImage, logsEndRef, onClose, onExecute,
    onChangeDisplayMode: change, recordedCase, onJump, replay,
  } = props;
  const active = resolveCompactMode(displayMode);
  const expanded = active !== displayMode;
  const [rawReportKey, setRawReportKey] = useState<string | null>(null);
  const reportKey = `${task.ID}:${active}`;
  const showRawReport = rawReportKey === reportKey;
  useEffect(() => {
    if (!expanded) return;
    const exit = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) change(active);
    };
    window.addEventListener('keydown', exit);
    return () => window.removeEventListener('keydown', exit);
  }, [expanded, change, active]);
  const followLogs = replay?.follow && active === 'logs';
  const scroll = useRef({ top: 0, reading: false });
  useLayoutEffect(() => { scroll.current = { top: 0, reading: false }; }, [task.ID, followLogs]);
  useLayoutEffect(() => {
    if (followLogs && !scroll.current.reading) logsEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'nearest' });
  }, [followLogs, executionLogs, logsEndRef, task.ID]);
  // An uncached case initially has only catalogue metadata. Never import a stale report.
  if (recordedCase && !recordedCase.plan?.nodes.some(node => node.id === task.ID)) return null;
  // During playback links may use the topology, never the final artifact values or annotations.
  const sources = replay ? { plan: { nodes: recordedCase?.plan?.nodes ?? [] } } : recordedCase;
  const note = readOnly && !replay ? props.reviewNote : undefined;
  const correction = readOnly && recordedCase && replay && displayMode === 'report-expanded' && executionResult
    ? replayCorrection(recordedCase, task.Type ?? '') : undefined;
  const structuredReport = recordedCase?.default_selected_task_id === task.ID &&
    (task.Type === 'paper_code_execute' || task.Type === 'benchmark_validate');
  const budget = task.Type === 'ablation_design' ? task.Inputs : undefined;
  const tabs = {
    logs: true,
    code: Boolean(executionCode),
    plot: Boolean(executionImage),
    evidence: task.Type === 'claim_evidence_build' && Boolean(executionStructuredData),
    report: reportAgents.has(task.AssignedTo) && Boolean(executionResult),
  };
  const full = active === 'evidence' || active === 'plot' || active === 'report';
  const label = active === 'plot' ? '图表' : active === 'report' ? '报告' : '证据图';
  const closeLabel = expanded ? '退出全屏' + label : '关闭节点执行面板';

  return <aside style={{ width }} aria-label="节点详情"
    className={`scholar-execution-sidebar z-20 flex min-h-0 flex-col border-l border-slate-200 bg-white ${expanded ? 'absolute inset-0' : 'relative'}`}>
    <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
        {getAgentIcon(task.AssignedTo)}{taskLabel(task.Name)}
      </h3>
      <button className="rounded-lg p-2 text-slate-600 hover:bg-slate-100" title={closeLabel} aria-label={closeLabel}
        onClick={() => expanded ? change(active) : onClose()}><X size={18} /></button>
    </div>
    {!expanded && <div className="shrink-0 px-3">
      {readOnly ? <ArtifactList task={task} recordedCase={sources} arrived={replay?.artifacts} onJump={onJump} /> :
        <button onClick={onExecute} disabled={isExecuting}
          className="my-2 flex w-full items-center justify-center gap-2 rounded-lg bg-blue-700 py-3 text-sm font-semibold text-white disabled:opacity-50">
          {isExecuting ? <><Loader2 className="animate-spin" size={16} />运行中</> : <><Play size={16} />启动 Agent 任务</>}
        </button>}
      {readOnly && !recordedCase && task.Description && <p className="my-3 max-h-[30dvh] overflow-auto text-sm leading-6 text-slate-600">{task.Description}</p>}
      {(recordedCase || executionCode || executionStructuredData || executionResult || executionImage) &&
        <nav aria-label="节点内容" className="flex items-center border-b border-slate-200">
          {(Object.keys(tabs) as Array<keyof typeof tabs>).filter(key => tabs[key]).map(key => {
            const { title, icon: Icon } = modes[key];
            return <button key={key} onClick={() => change(key)} aria-current={active === key}
              className={`flex flex-1 items-center justify-center gap-1 border-b-2 py-3 text-xs font-semibold ${key === active ? 'border-blue-600 text-blue-700' : 'border-transparent text-slate-600 hover:text-blue-700'}`}>
              <Icon size={14} />{key === 'logs' && !readOnly ? '实时日志' : title}
            </button>;
          })}
          {full && !(replay && active === 'report') && <button className="flex shrink-0 items-center gap-1 rounded-lg p-2 text-xs font-medium text-blue-700 hover:bg-blue-50"
            aria-label={active === 'evidence' ? '全屏查看三泳道证据图' : '全屏查看' + label}
            onClick={() => change(`${active}-expanded`)} title={active === 'report' ? '全屏阅读报告' : '全屏查看' + label}>
            <Maximize2 size={16} />{active === 'evidence' && '三泳道证据图'}
          </button>}
        </nav>}
      {replay && task.Type === 'benchmark_adapter_preflight' &&
        <Preflight replay={replay} id={task.ID} raw={executionStructuredData} />}
      {replay && task.Type === 'benchmark_execute' && executionStructuredData &&
        <p className="case-fact">#09 执行评测，Go 按原始标签独立重算指标。</p>}
    </div>}
    <div key={task.ID + displayMode} className="min-h-0 flex-1 overflow-y-auto"
      onScroll={followLogs ? ({ currentTarget: el }) => {
        // An appended line also increases the distance to the bottom. Only an
        // upward movement means the reader has taken control of the scroll.
        if (el.scrollHeight - el.scrollTop - el.clientHeight <= 12) scroll.current.reading = false;
        else if (el.scrollTop < scroll.current.top) scroll.current.reading = true;
        scroll.current.top = el.scrollTop;
      } : undefined}>
      {active === 'evidence' ?
        <ClaimEvidenceGraphView rawGraph={executionStructuredData} reviewNote={note} expanded={expanded} compact={readOnly && !expanded}
          replaying={Boolean(replay)} recordedCase={sources} onJump={onJump} />
        : <div className={`mx-auto flex min-h-full flex-col p-4 ${expanded && active === 'report' ? 'max-w-4xl md:p-8' : ''}`}>
          {budget && <section className="mb-2 rounded-xl border border-blue-200 p-3 text-center">
            <b className="block text-left text-sm text-blue-900">预算上限</b>
            <div className="mt-2 grid grid-cols-3 divide-x divide-slate-200">
              <BudgetValue label="实验" value={budget.ablation_max_experiments} suffix="组" />
              <BudgetValue label="总耗时" value={budget.ablation_max_wall_minutes} suffix="分钟" />
              <BudgetValue label="GPU" value={budget.ablation_max_gpu_minutes} suffix="分钟" />
            </div>
          </section>}
          {active === 'logs' ? <>
            {(!readOnly || executionLogs || recordedCase) &&
              <pre className="flex-1 whitespace-pre-wrap wrap-anywhere rounded-xl bg-slate-900 p-4 font-mono text-xs leading-6 text-emerald-200">
                {executionLogs || (readOnly ? '等待回放到此节点…' : '准备就绪，等待响应…')}
                {executionResult && !tabs.report && <span className="mt-4 block border-t border-slate-600 pt-4 text-blue-200">{executionResult}</span>}
                <span className={replay ? 'block scroll-mb-8' : undefined} ref={logsEndRef} />
              </pre>}
          </> : active === 'code' ?
            <div className="prose"><pre><code className="language-python">{executionCode}</code></pre></div>
            : active === 'plot' ?
              <img className="m-auto max-h-[80dvh] max-w-full object-contain" src={'data:image/png;base64,' + executionImage} alt="执行图表" />
              : <div className="prose text-sm leading-6 text-slate-800">
                <ReportSource task={task} />
                <ReviewNote note={correction ?? note}
                  debug={!replay && recordedCase?.id === 'debug' && (Boolean(note) || task.Type === 'claim_evidence_build')} />
                {!replay && <HallucinationNote note={hallucinationNotice(recordedCase?.id, task.Type)} />}
                {task.Type === 'benchmark_validate' && <RecomputedScores raw={executionStructuredData} />}
                {replay && task.Type === 'benchmark_validate' &&
                  <p className="case-fact">#09 执行时按原始标签重算。#10 校验数据哈希、样本数和指标有限性。</p>}
                {replay ? <ReplayFacts type={task.Type} raw={executionStructuredData} report={executionResult}
                  manifest={replay.artifacts.paper_patch_manifest} />
                  : recordedCase && <RecordedFacts item={recordedCase} task={task} onJump={onJump} />}
                {(replay || structuredReport) && !expanded ?
                  <button className="mt-3 rounded-lg border border-blue-200 px-3 py-2 font-medium text-blue-700 hover:bg-blue-50"
                    onClick={() => change('report-expanded')}>{replay ? '展开报告原文' : '展开录制报告原文'}</button>
                  : <>
                    <div className="mb-2 flex justify-end">
                      <button
                        type="button"
                        onClick={() => setRawReportKey(showRawReport ? null : reportKey)}
                        className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                      >
                        {showRawReport ? '查看渲染版' : '查看原文'}
                      </button>
                    </div>
                    {showRawReport ? (
                      <pre className="whitespace-pre-wrap wrap-anywhere">{executionResult}</pre>
                    ) : (
                      <Markdown text={executionResult} readOnly={readOnly} />
                    )}
                  </>}
              </div>}
        </div>}
    </div>
  </aside>;
}

function BudgetValue({ label, value, suffix }: { label: string; value: unknown; suffix: string }) {
  const displayValue = typeof value === 'number' || typeof value === 'string' ? String(value) : '-';
  return (
    <div>
      <div className="text-xs font-semibold text-slate-600">{label}</div>
      <div className="mt-1 whitespace-nowrap text-sm font-bold text-gray-800">{displayValue}{'\u00A0'}{suffix}</div>
    </div>
  );
}
