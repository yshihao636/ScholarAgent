import { useEffect } from 'react';
import { Background, Controls, ReactFlow, useReactFlow, useStore } from '@xyflow/react';
import type { Edge, Node, OnEdgesChange, OnNodesChange } from '@xyflow/react';
import { CheckCircle2, GitBranch, LoaderCircle, Play, RotateCcw, ShieldCheck, Square } from 'lucide-react';
import type { IntentContext, PlanGraph } from '../../contracts/api';

import { expiredPlanMessage, type DemoCase } from '../../contracts/workspace';
import { conclusions } from '../../contracts/recording';

interface GraphPanelProps {
  recordedCase?: DemoCase;
  livePlan?: PlanGraph | null;
  replaying?: boolean;
  mobile?: boolean;
  readOnly?: boolean;
  approved?: boolean;
  canceled?: boolean;
  expired?: boolean;
  nodes: Node[];
  edges: Edge[];
  onNodesChange: OnNodesChange<Node>;
  onEdgesChange: OnEdgesChange<Edge>;
  onNodeClick: (_: unknown, node: Node) => void;
  intentContext: IntentContext | null;
  runAllText: string;
  graphTitle: string;
  graphHint: string;
  isExecuting: boolean;
	requiresApproval: boolean;
  onRunAll: () => void;
	onApproveAndRun: () => void;
	onCancel: () => void;
	onRetryFailed: () => void;
}

const intentLabels: Record<string, string> = {
  Paper_Reproduction: '论文复现',
  Framework_Evaluation: '框架评测',
  Custom_Benchmark: '自定义评测',
  Framework_Comparison: '框架对比',
  Code_Execution: '代码执行',
  General: '通用任务',
};

const sources: Record<string, string> = {
  template: '确定性流程模板', llm: 'LLM 动态编排', template_fallback: '模板兜底',
};

function planTargets(plan: PlanGraph, context: IntentContext | null) {
  const { paper_title: title, paper_arxiv_id: arxiv } = context?.entities ?? {};
  const mode = context?.constraints?.reproduction_mode;
  const budget = plan.nodes.find(node => node.type === 'ablation_design')?.inputs ?? context?.constraints;
  const parts = [
    typeof title === 'string' && title,
    typeof arxiv === 'string' && 'arXiv ' + arxiv,
    typeof mode === 'string' && '模式 ' + mode,
  ];
  if (budget) {
    const { ablation_max_experiments: groups, ablation_max_gpu_minutes: gpu, ablation_max_wall_minutes: wall } = budget;
    parts.push(typeof groups === 'number' && '消融上限（可能含默认值）' + groups + ' 组',
      typeof gpu === 'number' && 'GPU ' + gpu + ' 分钟', typeof wall === 'number' && '总时长 ' + wall + ' 分钟');
  }
  return parts.filter(Boolean).join(' · ');
}

// React Flow observes its container. Never refit for node status changes alone.
function FitOnResize({ padding }: { padding: number }) {
  const { fitView } = useReactFlow();
  const width = useStore(state => state.width);
  const height = useStore(state => state.height);
  useEffect(() => {
    if (width && height) void fitView({ padding, maxZoom: 1.08 });
  }, [fitView, width, height, padding]);
  return null;
}

export function GraphPanel(props: GraphPanelProps) {
  const {
    readOnly, approved, nodes,
    edges,
    onNodesChange,
    onEdgesChange,
    onNodeClick,
    intentContext,
    runAllText,
    graphTitle,
    graphHint,
    isExecuting,
	requiresApproval,
    onRunAll,
	onApproveAndRun,
	onCancel,
	onRetryFailed,
  } = props;
  const completedCount = nodes.filter((node) => node.data.status === 'completed').length;
  const runningCount = nodes.filter((node) => node.data.status === 'in_progress').length;
	const failedCount = nodes.filter((node) => node.data.status === 'failed').length;
  const pendingCount = nodes.filter((node) => node.data.task && node.data.status !== 'completed').length;
  const intentLabel = intentContext ? intentLabels[intentContext.intent_type] ?? intentContext.intent_type : null;
  const outcome = props.recordedCase && conclusions[props.recordedCase.id];
  const topControls = props.replaying && !props.mobile;
  const source = props.livePlan?.planning_source && sources[props.livePlan.planning_source];
  const targets = props.livePlan && planTargets(props.livePlan, intentContext);
  const full = intentContext?.constraints?.reproduction_mode === 'full';
  const subtitle = intentContext?.raw_intent || graphHint;

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-slate-50">
      <div className="shrink-0 border-b border-slate-200 bg-white px-5 py-4">
        {outcome ? <>
          <h2 className="flex items-center gap-2 text-sm font-semibold"><GitBranch size={16} className="text-blue-700" />任务依赖图
            <span className="ml-auto text-xs font-normal text-slate-600">{props.replaying ? '事件回放中' : '选择节点查看记录'}</span>
          </h2>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs font-medium leading-5">
            <span className="whitespace-nowrap rounded-md bg-emerald-50 px-2 py-1 text-emerald-800">
              {completedCount}/{nodes.length} 步骤完成{!props.replaying && '（' + outcome.execution + '）'}
            </span>
            <span className="rounded-md bg-indigo-50 px-2 py-1 text-indigo-900">{props.replaying ? '运行中 ' + runningCount : outcome.result}</span>
          </div>
        </> : <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
              <GitBranch className="h-4 w-4 text-blue-600" />
              {graphTitle}
              {source && <span className={props.livePlan?.planning_source === 'template_fallback'
                ? 'rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900'
                : 'text-xs font-medium text-indigo-800'}>规划来源 · {source}</span>}
            </h2>
            <p className="mt-1.5 max-w-3xl wrap-anywhere max-h-16 overflow-auto text-xs text-slate-500" title={subtitle}>
              {subtitle}
            </p>
            {targets && <p className="mt-2 max-h-16 overflow-y-auto text-xs leading-5 wrap-anywhere text-slate-700">
              <b>已识别目标与约束</b> · {targets}
            </p>}
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              {intentLabel && <span className="rounded-md bg-blue-50 px-2 py-1 font-medium text-blue-700">{intentLabel}</span>}
              <span className="rounded-md bg-slate-100 px-2 py-1 text-slate-600">{nodes.length} 个步骤</span>
              <span className="flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-1 text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {completedCount}/{nodes.length} 完成
              </span>
              {runningCount > 0 && (
                <span className="flex items-center gap-1 rounded-md bg-amber-50 px-2 py-1 text-amber-700">
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                  {runningCount} 运行中
                </span>
              )}
			  {failedCount > 0 && <span className="rounded-md bg-rose-50 px-2 py-1 font-medium text-rose-700">{failedCount} 失败</span>}
            </div>
          </div>
		  <div className="flex shrink-0 items-center gap-2">
			{readOnly ? props.expired ? <span role="alert" className="text-xs font-semibold text-amber-900">{expiredPlanMessage}</span>
            : props.canceled ?
              <span role="status" className="text-sm font-semibold text-slate-700">计划已取消</span>
              : requiresApproval || approved ? <>
                {approved ? <span className="text-xs font-semibold text-emerald-800">已审批 · 仅记录</span>
                  : <button disabled={isExecuting} onClick={onApproveAndRun}
                    className="rounded-lg bg-blue-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">审批计划</button>}
                <button disabled={isExecuting} onClick={onCancel}
                  className="rounded-lg border border-rose-200 px-3 py-2 text-sm font-semibold text-rose-700 disabled:opacity-50">取消计划</button>
              </> : <span className="text-xs font-semibold text-slate-600">只读</span>
            : isExecuting ? (
			  <button
				type="button"
				onClick={onCancel}
				title="取消计划"
				className="flex items-center gap-2 rounded-md border border-rose-200 bg-white px-3.5 py-2 text-sm font-semibold text-rose-700 transition-colors hover:bg-rose-50"
			  >
				<Square className="h-3.5 w-3.5 fill-current" />
				取消
			  </button>
			) : requiresApproval ? (
			  <button
				type="button"
				onClick={onApproveAndRun}
				className="flex items-center gap-2 rounded-md bg-emerald-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-emerald-700"
			  >
				<ShieldCheck className="h-4 w-4" />
				审批并运行
			  </button>
			) : failedCount > 0 ? (
			  <button
				type="button"
				onClick={onRetryFailed}
				className="flex items-center gap-2 rounded-md bg-amber-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-amber-700"
			  >
				<RotateCcw className="h-4 w-4" />
				重试失败节点
			  </button>
			) : (
			  <button
				type="button"
				onClick={onRunAll}
				disabled={pendingCount === 0}
				className="flex items-center gap-2 rounded-md bg-blue-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300"
			  >
				<Play className="h-4 w-4 fill-current" />
				{runAllText}
			  </button>
			)}
		  </div>
        </div>}
        {readOnly && requiresApproval && !approved && !props.canceled && !props.expired && <div className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-950">
          <b>{full ? '全量复现需人工审批' : '服务审批策略要求人工确认'}</b>。请核对数据访问权限和潜在训练成本。公网仅记录决定，不执行任务。
          {full && '如需降低成本，建议改用 smoke 模式重新规划。'}
        </div>}
      </div>

      <div className="relative min-h-0 flex-1">
        <ReactFlow
          key={props.livePlan?.id ?? intentContext?.raw_intent}
          nodes={nodes}
          deleteKeyCode={readOnly ? null : 'Backspace'}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeClick={onNodeClick}
          nodesConnectable={false}
          nodesDraggable={false}
          minZoom={0.1}
          fitView
          fitViewOptions={{ padding: outcome ? 0.08 : 0.16, maxZoom: 1.08 }}
          className="bg-slate-50"
        >
          <Background color="#cbd5e1" gap={20} size={1} />
          {readOnly && <FitOnResize padding={outcome ? 0.08 : 0.16} />}
          <Controls showInteractive={false} position={topControls ? 'top-left' : 'bottom-left'}
            orientation={topControls ? 'horizontal' : 'vertical'} />
        </ReactFlow>
      </div>
    </div>
  );
}
