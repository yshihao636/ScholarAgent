import { Suspense, lazy, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useEdgesState, useNodesState } from '@xyflow/react';
import type { Edge, Node, OnEdgesChange, OnNodesChange } from '@xyflow/react';
import { GitBranch, MessageSquareText } from 'lucide-react';
import '@xyflow/react/dist/style.css';
import { ScholarRuntimeProvider } from './context/ScholarRuntimeProvider';
import { useScholarChatFlow } from './hooks/useScholarChatFlow';
import { useScholarLayoutState } from './hooks/useScholarLayoutState';
import { useScholarRuntime } from './hooks/useScholarRuntime';
import { useGraphExecutionViewModel } from './viewModels/useGraphExecutionViewModel';
import { ExecutionSidebar } from '../features/execution/ExecutionSidebar';
import { GraphPanel } from '../features/plan-graph/GraphPanel';
import { buildGraphLayout } from '../features/plan-graph/buildGraphLayout';
import { DemoDialog, DemoTopBar, DemoTourBar } from './components/DemoTopBar';
import { CaseBrowser, CaseDetail } from './components/CaseBrowser';
import { DemoChat, type DemoChatPreset } from './components/DemoChat';
import { caseTitle, type DemoCase, type PublicDemo, type WorkspaceMode } from '../contracts/workspace';
import { ReplayBar } from './components/ReplayBar';
import { initialCase, linkedTask } from '../contracts/recording';
import { cachedDemoCase, getBootstrap, getDemoCase } from '../services/api/scholarApi';
import type { ExecutionDisplayMode } from './hooks/useScholarRuntime';

const LocalWorkspace = lazy(() => import('./components/LocalWorkspace'));

interface ScholarAppShellProps {
  layout: ReturnType<typeof useScholarLayoutState>;
  leftWorkspace: ReactNode;
  emptyBoard: ReactNode;
  recordedCase?: DemoCase;
  livePlan?: ChatFlow['planGraph'];
  mobileDetailOpen: boolean;
  onOpenTask: (id: string) => void;
  onCloseTask: () => void;
  graphExecutionViewModel: ReturnType<typeof useGraphExecutionViewModel>;
  mobilePane: 'chat' | 'graph';
  onMobilePaneChange: (pane: 'chat' | 'graph') => void;
}

function ScholarAppShell(props: ScholarAppShellProps) {
  const { layout, leftWorkspace, graphExecutionViewModel, mobilePane, onMobilePaneChange } = props;
  const { graphPanelProps: graph, executionSidebarProps: sidebar } = graphExecutionViewModel;
  const graphNodeCount = graph.nodes.length;
  const [mobile, setMobile] = useState(() => window.innerWidth < 768);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 767px)');
    const changed = () => setMobile(query.matches);
    query.addEventListener('change', changed);
    return () => query.removeEventListener('change', changed);
  }, []);
  const divider = !mobile && graphExecutionViewModel.showExecutionResizeHandle && (
    <div className="z-20 flex w-1 cursor-col-resize items-center justify-center bg-gray-200 hover:bg-blue-400"
      onMouseDown={layout.startResizingSidebar}>
      <div className="h-8 w-0.5 rounded-full bg-gray-400" />
    </div>
  );
  const overlay = mobile && graph.readOnly && props.mobileDetailOpen && Boolean(sidebar);
  const detail = sidebar && <ExecutionSidebar {...sidebar} recordedCase={props.recordedCase}
    onClose={overlay ? props.onCloseTask : sidebar.onClose} onJump={props.onOpenTask}
    reviewNote={sidebar.replay ? undefined : props.recordedCase?.review_notes?.[sidebar.selectedTask.Type ?? '']} />;

  return (
    <div
      className="scholar-app-shell relative flex min-h-0 flex-1 overflow-hidden bg-gray-100 font-sans"
      data-mobile-pane={mobilePane}
    >
      <div className="scholar-mobile-tabbar" inert={overlay}>
        <button
          type="button"
          onClick={() => onMobilePaneChange('chat')}
          className={mobilePane === 'chat' ? 'is-active' : ''}
        >
          <MessageSquareText className="h-4 w-4" />
          {props.recordedCase ? '案例概览' : '对话'}
        </button>
        <button
          type="button"
          onClick={() => onMobilePaneChange('graph')}
          className={mobilePane === 'graph' ? 'is-active' : ''}
        >
          <GitBranch className="h-4 w-4" />
          {props.emptyBoard ? '案例指南' : '流程'}{graphNodeCount > 0 ? ` ${graphNodeCount}` : ''}
        </button>
      </div>

      <div className="contents" inert={overlay}>{leftWorkspace}</div>

      <div
        className={`scholar-left-resize-handle flex w-1.5 cursor-col-resize items-center justify-center bg-gray-200 transition-colors hover:bg-blue-400 ${layout.isResizing ? 'bg-blue-500' : ''}`}
        onMouseDown={layout.startResizingLeftPanel}
      >
        <div className="h-8 w-1 bg-gray-400 rounded-full" />
      </div>

      <div className="scholar-graph-workspace relative flex min-w-0 flex-1 overflow-hidden" inert={overlay}>
        {(!mobile || mobilePane === 'graph') && (props.emptyBoard ??
          <GraphPanel {...graph} livePlan={props.livePlan} mobile={mobile} recordedCase={props.recordedCase}
            onNodeClick={(_,node) => props.onOpenTask(node.id)} />)}
        {!graph.readOnly && <>{divider}{detail}</>}
      </div>
      {graph.readOnly && divider}
      {graph.readOnly && (!mobile || overlay) && detail}
    </div>
  );
}

type ChatFlow = ReturnType<typeof useScholarChatFlow>;
type Layout = ReturnType<typeof useScholarLayoutState>;

type Drawer = { id: string; pane: 'chat' | 'graph' } | null;

interface WorkspaceProps {
  drawer: Drawer;
  setDrawer: (value: Drawer) => void;
  onReplay?: () => void;
  nodes: Node[];
  edges: Edge[];
  onNodesChange: OnNodesChange<Node>;
  onEdgesChange: OnEdgesChange<Edge>;
  logsEndRef: RefObject<HTMLDivElement | null>;
  layout: Layout;
  chatFlow: ChatFlow;
  mobilePane: 'chat' | 'graph';
  onMobilePaneChange: (pane: 'chat' | 'graph') => void;
  demo: PublicDemo | null;
  selected: DemoCase | null;
  caseError: string;
  onSelect: (id: string) => void;
  onUnlock: () => void;
  chatPreset: DemoChatPreset | null;
}

function Workspace(props: WorkspaceProps) {
  const { nodes, edges, onNodesChange, onEdgesChange, logsEndRef, layout, chatFlow, mobilePane,
    onMobilePaneChange, demo, selected, caseError, onSelect, onUnlock, chatPreset } = props;
  const graphExecutionViewModel = useGraphExecutionViewModel({
    nodes, edges, onNodesChange, onEdgesChange, layout, logsEndRef,
    readOnly: Boolean(demo),
    intentContext: selected ? selected.plan ? {
      intent_type: selected.plan.intent_type, raw_intent: caseTitle(selected) + ' · 选择节点查看记录，点击回放可重看执行过程。',
      entities: {}, constraints: {}, metadata: {},
    } : null : chatFlow.intentContext,
    activePlanId: selected ? null : chatFlow.activePlanId,
    activePlanStatus: selected ? null : chatFlow.activePlanStatus,
  });
  const { drawer, setDrawer } = props;
  const viewId = selected?.id ?? chatFlow.activePlanId ?? '';
  const openTask = (id: string) => {
    const target = nodes.find(n => n.id === id);
    if (!target) return;
    const mobileDetail = demo && window.innerWidth < 768;
    // The mobile overview can already have a task and tab selected by a deep link.
    if (!mobileDetail || graphExecutionViewModel.graphPanelProps.replaying ||
      graphExecutionViewModel.executionSidebarProps?.selectedTask.ID !== id) {
      graphExecutionViewModel.graphPanelProps.onNodeClick(null, target);
    }
    if (mobileDetail) setDrawer({ id: viewId, pane: mobilePane });
  };
  const leftWorkspace = demo ? (
    <div className="scholar-left-workspace flex min-h-0 shrink-0 flex-col bg-white" style={{ width: selected && layout.leftPanelWidth === 35 ? 'clamp(255px, 24vw, 360px)' : layout.leftPanelWidth + '%' }}>
      {selected
        ? <CaseDetail key={selected.id} onReplay={props.onReplay} onTask={openTask} onGraph={() => onMobilePaneChange('graph')} selected={selected} cases={demo.cases} onSelect={onSelect} error={caseError} />
        : <DemoChat chat={chatFlow} demo={demo} onUnlock={onUnlock} preset={chatPreset} />}
    </div>
  ) : (
    <Suspense fallback={<div className="p-5 text-sm text-slate-500">正在加载会话…</div>}>
      <LocalWorkspace chatFlow={chatFlow} layout={layout} />
    </Suspense>
  );

  return (
    <ScholarAppShell
      layout={layout}
      leftWorkspace={leftWorkspace}
      mobileDetailOpen={drawer?.id === viewId}
      onOpenTask={openTask}
      onCloseTask={() => { if (drawer) onMobilePaneChange(drawer.pane); setDrawer(null); }}
      recordedCase={selected ?? undefined}
      livePlan={demo && !selected ? chatFlow.planGraph : null}
      emptyBoard={demo && !nodes.length ? <CaseBrowser cases={demo.cases} selected={selected} onSelect={onSelect} /> : null}
      graphExecutionViewModel={graphExecutionViewModel}
      mobilePane={mobilePane}
      onMobilePaneChange={onMobilePaneChange}
    />
  );
}

function ScholarWorkspace({ bootstrap }: { bootstrap: PublicDemo | null }) {
  const [demo, setDemo] = useState(bootstrap);
  const [dialog, setDialog] = useState<'eval' | 'unlock' | null>(null);
  const [selected, setSelected] = useState(() => initialCase(bootstrap?.cases ?? [], window.location.search));
  const [drawer, setDrawer] = useState<Drawer>(null);
  const [caseError, setCaseError] = useState('');
  const [tourOpen, setTourOpen] = useState(true);
  const [chatPreset, setChatPreset] = useState<DemoChatPreset | null>(null);
  const workspaceMode: WorkspaceMode = selected ? 'demo_case' : 'live_session';
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [pane, setPane] = useState<{ key: string; value: 'chat' | 'graph' } | null>(null);
  const logsEndRef = useRef<HTMLDivElement>(null);
  const layout = useScholarLayoutState();
  const readOnly = Boolean(demo);
  function onLocked() {
    setDemo(prev => prev && { ...prev, access_required: true, unlocked: false });
    setDialog('unlock');
  }
  const chatFlow = useScholarChatFlow({ readOnly, onLocked });
  const runtime = useScholarRuntime({
    nodes, setNodes, readOnly, onLocked, onApproved: chatFlow.onApproved, onCanceled: chatFlow.onCanceled, onExpired: chatFlow.onExpired,
    appendChatMessage: chatFlow.appendChatMessage,
    identity: chatFlow.requestIdentity,
  });

  const { hydrate, restore, setDisplayMode } = runtime;
  const plan = workspaceMode === 'demo_case' ? selected?.plan : chatFlow.planGraph;
  const paneKey = (selected?.id ?? chatFlow.activeSessionId) + '/' + (plan?.id ?? '');
  const mobilePane = pane?.key === paneKey ? pane.value : plan && !selected ? 'graph' : 'chat';
  const setMobilePane = (value: 'chat' | 'graph') => setPane({ key: paneKey, value });

  // Consume the entry URL once, before replaceState can write a default node.
  const entrySearch = useRef(window.location.search);
  const openRecording = useCallback((item: DemoCase) => {
    setSelected(item);
    if (!item.plan) return;
    const next = buildGraphLayout(item.plan);
    const target = linkedTask(item, entrySearch.current);
    entrySearch.current = '';
    if (target.explicit && window.innerWidth < 768) setDrawer({ id: item.id, pane: 'chat' });
    hydrate(next.nodes, item.plan.approval?.status === 'approved', false, target.id, item.events);
    if (target.mode) setDisplayMode(target.mode);
    setEdges(next.edges);
  }, [hydrate, setDisplayMode, setEdges]);

  useLayoutEffect(() => {
    if (selected?.plan) return;
    const next = plan ? buildGraphLayout(plan) : { nodes: [], edges: [] };
    hydrate(next.nodes, plan?.approval?.status === 'approved');
    setEdges(next.edges);
    if (!readOnly && plan) restore(plan.id);
  }, [readOnly, restore, plan, chatFlow.activeSessionId, selected, hydrate, setEdges]);

  useEffect(() => {
    if (!selected) logsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [runtime.selectedTaskState.logs, selected]);

  useEffect(() => {
    if (!selected || selected.plan || selected.capture_status !== 'captured') return;
    let active = true;
    getDemoCase(selected.id).then(data => {
      if (active) openRecording(data);
    }).catch(() => {
      if (active) setCaseError('案例加载失败。');
    });
    return () => { active = false; };
  }, [selected, openRecording]);

  useEffect(() => {
    if (!demo || !selected?.plan) return;
    const prefetch = () => {
      for (const item of demo.cases) {
        if (item.id !== selected.id && item.capture_status === 'captured' && !cachedDemoCase(item.id)) {
          void getDemoCase(item.id).catch(() => { /* Retry on selection. */ });
        }
      }
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(prefetch, { timeout: 2000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = window.setTimeout(prefetch, 400);
    return () => window.clearTimeout(timer);
  }, [demo, selected]);

  const { selectedTask, displayMode, replay } = runtime.executionState;
  useEffect(() => {
    if (!demo) return;
    document.title = (selected ? caseTitle(selected) : '问答与规划') + ' · ScholarAgent';
    if (selected && (!selected.plan || replay)) return;
    const params = new URLSearchParams(selected ? { case: selected.id } : { mode: 'live' });
    if (selected && selectedTask && selected.plan?.nodes.some(n => n.id === selectedTask.ID)) {
      params.set('task', selectedTask.ID);
      params.set('tab', displayMode.replace('-expanded', ''));
    }
    window.history.replaceState(null, '', '?' + params);
  }, [demo, selected, selectedTask, displayMode, replay]);

  function selectCase(id: string, preserveEntrySearch = false) {
    if (!preserveEntrySearch) entrySearch.current = '';
    const item = demo?.cases.find(entry => entry.id === id);
    window.history.replaceState(null, '', item ? '?case=' + item.id : '?mode=live');
    setCaseError('');
    setPane(null);
    setDrawer(null);
    if (item) openRecording(cachedDemoCase(item.id) ?? { ...item });
    else setSelected(null);
  }

  function navigateToCaseTask(caseId: string, taskType: string, tab: ExecutionDisplayMode) {
    if (selected?.id === caseId && selected.plan) {
      const targetNode = nodes.find(n => (n.data.task as { Type?: string } | undefined)?.Type === taskType);
      if (targetNode) {
        runtime.onNodeClick(null, targetNode);
        runtime.setDisplayMode(tab);
        if (window.innerWidth < 768) setDrawer({ id: caseId, pane: mobilePane });
        return;
      }
    }
    entrySearch.current = `?case=${caseId}&task=${taskType}&tab=${tab}`;
    selectCase(caseId, true);
  }

  function startApprovalTour() {
    selectCase('');
    setMobilePane('chat');
    chatFlow.setPrompt('完整复现 Attention Is All You Need（arXiv:1706.03762），使用 full 模式，列出需要审批的高成本步骤。');
    setChatPreset(prev => ({ key: (prev?.key ?? 0) + 1, route: 'plan', openApprovalGuide: true }));
  }

  const events = useMemo(() => selected?.events?.filter(event => event.plan_id === selected.plan?.id) ?? [], [selected]);
  function startReplay() {
    if (replay || !selected?.plan || !events.length) return;
    const snapshot = selected.plan;
    setDrawer(null);
    runtime.replay(nodes, events, selectedTask?.ID, finalId => {
      hydrate(nodes, snapshot.approval?.status === 'approved', false, finalId, events);
      // Keep non-default reports opt-in when restoring the complete recording.
      if (finalId !== selected.default_selected_task_id && !snapshot.nodes.some(n => n.id === finalId && n.type === 'claim_evidence_build')) {
        setDisplayMode('logs');
      }
    });
    setMobilePane('graph');
  }

  return (
    <ScholarRuntimeProvider value={{
      state: { executionState: runtime.executionState, selectedTaskState: runtime.selectedTaskState },
      actions: runtime,
      meta: { appendSelectedTaskLog: runtime.appendSelectedTaskLog },
    }}>
      <main className="flex h-dvh flex-col overflow-hidden text-slate-900" data-workspace={workspaceMode}>
        {demo && <DemoTopBar demo={demo} selected={selected} onSelect={selectCase}
          onReplay={startReplay} replaying={Boolean(replay)}
          onEval={() => setDialog('eval')} onUnlock={() => setDialog('unlock')} />}
        {demo && !replay && tourOpen && (
          <DemoTourBar
            onBudget={() => navigateToCaseTask('attention', 'ablation_design', 'report')}
            onEvidence={() => navigateToCaseTask(selected?.id === 'debug' ? 'debug' : 'attention', 'claim_evidence_build', 'evidence')}
            onEval={() => setDialog('eval')}
            onApproval={startApprovalTour}
            onCollapse={() => setTourOpen(false)}
          />
        )}
        {replay && selected?.plan && <ReplayBar plan={selected.plan} events={events} view={replay}
          running={nodes.filter(node => node.data.status === 'in_progress').length} controls={runtime} />}
        <Workspace key={selected?.id ?? 'live'}
          drawer={drawer}
          setDrawer={setDrawer}
          onReplay={replay ? undefined : startReplay}
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          logsEndRef={logsEndRef}
          layout={layout}
          chatFlow={chatFlow}
          mobilePane={mobilePane}
          onMobilePaneChange={setMobilePane}
          demo={demo}
          selected={selected}
          caseError={caseError}
          onSelect={selectCase}
          onUnlock={() => setDialog('unlock')}
          chatPreset={chatPreset}
        />
        {demo && dialog && <DemoDialog demo={demo} kind={dialog} onClose={() => setDialog(null)} onUnlocked={setDemo} />}
      </main>
    </ScholarRuntimeProvider>
  );
}

// Resolve mode before mounting either chat storage or the PDF reader.
export default function ScholarApp() {
  const [bootstrap, setBootstrap] = useState<PublicDemo | null | undefined>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    getBootstrap(request.signal).then(result => {
      if (!request.signal.aborted) setBootstrap(result);
    }).catch(() => {
      if (!request.signal.aborted) setFailed(true);
    });
    return () => request.abort();
  }, []);

  if (bootstrap === undefined) {
    return <main className="grid h-dvh place-content-center gap-4 text-center text-sm text-slate-600">
      {failed ? <>
        工作区加载失败，请检查网络连接。
        <button onClick={() => window.location.reload()} className="text-blue-700 underline">重新加载</button>
      </> : '正在加载科研工作台…'}
    </main>;
  }
  return <ScholarWorkspace bootstrap={bootstrap} />;
}
