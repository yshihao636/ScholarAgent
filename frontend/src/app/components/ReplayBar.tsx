import { useMemo, useRef } from 'react';
import { Pause, Play, Square } from 'lucide-react';
import type { PlanEvent, PlanGraph } from '../../contracts/api';
import { taskLabel } from '../../contracts/recording';
import { extractReplayMilestones, type ReplayView } from '../../contracts/replay';
import { agentLabels } from '../../features/plan-graph/nodeLabelFactory';
import { getAgentIcon } from '../../features/shared/agentVisuals';
import type { useScholarRuntime } from '../hooks/useScholarRuntime';

interface ReplayBarProps {
  plan: PlanGraph;
  events: PlanEvent[];
  running: number;
  view: ReplayView;
  controls: Pick<ReturnType<typeof useScholarRuntime>,
    'pauseReplay' | 'resumeReplay' | 'stopReplay' | 'seekReplay' | 'setReplaySpeed' | 'setReplayFollow'>;
}

export function ReplayBar({ plan, events, running, view, controls }: ReplayBarProps) {
  const chapters = useMemo(() => extractReplayMilestones(plan, events), [plan, events]);
  const chapter = chapters.findLast(c => c.index <= view.index);
  const task = plan.nodes.find(t => t.id === view.focusId);
  const { pauseReplay, resumeReplay, stopReplay, seekReplay, setReplaySpeed, setReplayFollow } = controls;
  const atEnd = view.paused && view.index === events.length - 1;
  const resumeAfterDrag = useRef(false);
  function release() {
    if (resumeAfterDrag.current) resumeReplay();
    resumeAfterDrag.current = false;
  }

  return <section aria-label="执行回放" className="replay-bar">
    <div className="flex h-6 min-w-0 items-center gap-2">
      {task ? <>
        <span className="flex shrink-0 items-center gap-1.5 font-semibold text-slate-900">
          {getAgentIcon(task.assigned_to)}{agentLabels[task.assigned_to] ?? task.assigned_to}
        </span>
        <span className="truncate">{taskLabel(task.name)}</span>
      </> : <span>启动计划</span>}
      {running >= 2 && <span className="shrink-0 rounded-md bg-amber-100 px-2 py-1 font-medium text-amber-900">
        并行中 · {running} 个智能体
      </span>}
    </div>
    <div className="flex items-center justify-between gap-1 md:justify-end md:gap-2">
      <div className="flex rounded-lg border border-blue-100 bg-white p-0.5" role="group" aria-label="回放速度">
        {([['慢看', 2], ['标准', 1], ['快览', 0.5]] as const).map(([label, speed]) =>
          <button key={label} aria-pressed={view.speed === speed} onClick={() => setReplaySpeed(speed)}>{label}</button>)}
      </div>
      <button aria-pressed={view.follow} onClick={() => setReplayFollow(!view.follow)}>跟随视角</button>
      <button className="playback" onClick={atEnd ? () => {
        setReplayFollow(true);
        seekReplay(0);
        resumeReplay();
      } : view.paused ? resumeReplay : pauseReplay}>
        {view.paused ? <Play size={14} /> : <Pause size={14} />}{atEnd ? '重播' : view.paused ? '继续' : '暂停'}
      </button>
      <button onClick={stopReplay} title="停止并恢复回放前选中的节点"><Square size={13} />停止</button>
    </div>
    <label className="flex min-w-0 items-center gap-3 tabular-nums">
      <input type="range" aria-label="事件回放进度" min={0} max={events.length - 1} value={view.index}
        className="h-6 min-w-0 flex-1 cursor-pointer touch-none accent-blue-700"
        onPointerDown={e => {
          resumeAfterDrag.current = !view.paused;
          e.currentTarget.setPointerCapture(e.pointerId);
          pauseReplay();
        }}
        onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
        onChange={e => seekReplay(e.currentTarget.valueAsNumber)} />
      <span className="w-[7ch] text-right whitespace-nowrap">{view.index + 1} / {events.length}</span>
    </label>
    <nav aria-label="回放章节" className="flex gap-1 overflow-x-auto">
      {chapters.map(({ label, index }) =>
        <button key={index} aria-current={chapter?.index === index ? 'step' : undefined}
          onClick={() => { pauseReplay(); setReplayFollow(true); seekReplay(index); }}>{label}</button>)}
    </nav>
  </section>;
}
