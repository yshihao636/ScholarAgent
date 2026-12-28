import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { BarChart3, BookOpen, Github, GraduationCap, KeyRound, MessageSquareText, Play, X } from 'lucide-react';
import { requestMessage, type DemoCase, type PublicDemo } from '../../contracts/workspace';
import { unlockDemo } from '../../services/api/scholarApi';

const EvalAppendix = lazy(() => import('../../features/eval-appendix/EvalAppendix'));

interface TopBarProps {
  demo: PublicDemo;
  selected: DemoCase | null;
  onSelect: (id: string) => void;
  onReplay: () => void;
  replaying: boolean;
  onEval: () => void;
  onUnlock: () => void;
}

export function DemoTopBar({ demo, selected, onSelect, onReplay, replaying, onEval, onUnlock }: TopBarProps) {
  return (
    <header className="shrink-0 border-b border-slate-200 bg-white px-3 py-2 md:px-4 lg:py-2.5 xl:px-5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2 lg:flex-nowrap lg:gap-x-1.5 xl:gap-x-4">
        <div className="mr-auto flex shrink-0 items-center gap-2 whitespace-nowrap font-bold tracking-tight text-slate-900 lg:mr-2 lg:text-base xl:mr-5 xl:text-lg">
          <span className="rounded-xl bg-blue-700 p-1.5 text-white"><GraduationCap size={23} /></span>
          <div className="flex flex-col leading-tight md:flex-row md:items-center md:gap-2">
            <span className={replaying ? 'hidden md:inline' : ''}>ScholarAgent</span>
            <span className="text-[10px] font-medium tracking-normal text-slate-500 md:text-xs">公网只读 Demo</span>
          </div>
        </div>
        <nav aria-label="工作区" className="case-nav order-last flex w-full items-center gap-1 whitespace-nowrap text-xs md:text-sm lg:order-none lg:mr-auto lg:w-auto lg:shrink-0">
          {demo.cases.map(item => <button key={item.id} aria-pressed={item.id === selected?.id}
            className={`demo-tab whitespace-nowrap ${item.id === selected?.id ? 'active' : ''}`} onClick={() => onSelect(item.id)}>
            {{ attention: 'Attention', debug: <span><span className="hidden xl:inline">温度校准 · </span>Debug</span>, benchmark: 'Benchmark' }[item.id] ?? item.title}
            {item.capture_status === 'pending_capture' && ' · 待录制'}
          </button>)}
          <button className={`demo-tab whitespace-nowrap ${!selected ? 'active' : ''}`} aria-pressed={!selected} onClick={() => onSelect('')}>
            <MessageSquareText size={15} className="hidden sm:block" />问答与规划
          </button>
        </nav>
        {selected && (replaying ? <span className="shrink-0 whitespace-nowrap text-xs font-medium text-blue-700">真实运行记录</span> :
          <button className="demo-tab active shrink-0 whitespace-nowrap text-xs md:text-sm" onClick={onReplay} disabled={!selected.plan || !selected.events?.length}
            title={selected.events?.length ? '真实运行记录 · 跟随智能体执行过程' : '真实轨迹录制后可回放'}>
            <Play size={14} />回放执行
          </button>)}
        {demo.access_required && !demo.unlocked && (
          <button className="demo-tab shrink-0 whitespace-nowrap text-xs md:text-sm" onClick={onUnlock}><KeyRound size={14} />解锁</button>
        )}
        <a href="https://github.com/yshihao636/ScholarAgent" target="_blank" rel="noopener noreferrer"
          className="demo-link shrink-0" aria-label="项目源码" title="项目源码"><Github size={17} /></a>
        <a href="https://github.com/yshihao636/ScholarAgent/blob/main/docs/user_manual.md" target="_blank" rel="noopener noreferrer"
          className="demo-link shrink-0" aria-label="使用手册" title="使用手册"><BookOpen size={17} /></a>
        <button className="demo-tab shrink-0 whitespace-nowrap text-xs md:text-sm" onClick={onEval}><BarChart3 className="hidden sm:block" size={16} />产品与 Eval</button>
      </div>
    </header>
  );
}

interface DemoTourBarProps {
  onBudget: () => void;
  onEvidence: () => void;
  onEval: () => void;
  onApproval: () => void;
  onCollapse: () => void;
}

export function DemoTourBar({ onBudget, onEvidence, onEval, onApproval, onCollapse }: DemoTourBarProps) {
  const items = [
    { label: '预算 5选2', title: '跳转 Attention ToT 5选2 预算消融设计', onClick: onBudget },
    { label: '证据溯源', title: '跳转三泳道证据图', onClick: onEvidence },
    { label: '模型 Eval', title: '打开 46 题 6 模型评测对比', onClick: onEval },
    { label: '审批体验', title: '进入问答与规划并预填全量复现审批示例（不自动调用模型）', onClick: onApproval },
  ];
  return (
    <nav
      aria-label="15秒导览"
      data-tour-bar
      className="flex h-9 max-h-[42px] shrink-0 items-center gap-1.5 overflow-x-auto whitespace-nowrap border-b border-blue-100 bg-blue-50/75 px-3 text-xs md:px-4 xl:px-5"
    >
      <span className="hidden shrink-0 font-semibold text-blue-900 sm:inline">15秒导览</span>
      {items.map(item => (
        <button
          key={item.label}
          type="button"
          title={item.title}
          onClick={item.onClick}
          className="shrink-0 whitespace-nowrap rounded-md border border-blue-200 bg-white px-2.5 py-1 font-medium text-blue-800 hover:bg-blue-100"
        >
          {item.label}
        </button>
      ))}
      <button
        type="button"
        aria-label="收起导览条"
        onClick={onCollapse}
        className="ml-auto shrink-0 whitespace-nowrap rounded px-2 py-1 text-slate-500 hover:bg-blue-100 hover:text-slate-800"
      >
        收起
      </button>
    </nav>
  );
}

interface DialogProps {
  demo: PublicDemo;
  kind: 'eval' | 'unlock';
  onClose: () => void;
  onUnlocked: (demo: PublicDemo) => void;
}

export function DemoDialog({ demo, kind, onClose, onUnlocked }: DialogProps) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const unlock = kind === 'unlock';
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} aria-labelledby="demo-dialog-title"
      className={`m-auto max-h-dvh max-w-full flex-col overflow-hidden bg-white p-5 open:flex text-slate-900 shadow-xl backdrop:bg-slate-950/35 md:p-7 ${unlock ? 'w-96 rounded-2xl' : 'mr-0 h-dvh w-[44rem]'}`}
      onClose={onClose}>
      <div className="mb-5 flex shrink-0 items-center justify-between">
        <h2 id="demo-dialog-title" className="text-lg font-semibold">{unlock ? '解锁规划与问答' : '产品与 Eval'}</h2>
        <button aria-label="关闭" className="rounded-lg p-2 hover:bg-slate-100" onClick={() => dialog.current?.close()}><X size={19} /></button>
      </div>
      {unlock ? (
        <form className="min-h-0 overflow-y-auto" onSubmit={async event => {
          event.preventDefault();
          if (pending) return;
          setPending(true);
          setError('');
          try {
            const code = new FormData(event.currentTarget).get('code');
            const next = await unlockDemo(String(code));
            if (!next?.unlocked) throw Error('Access unavailable');
            onUnlocked(next);
            onClose();
          } catch (err) {
            setError(requestMessage(err, '暂时无法解锁，请稍后重试。'));
          } finally {
            setPending(false);
          }
        }}>
          <label className="text-sm">体验码
            <input type="password" name="code" required autoComplete="off"
              className="mt-2 block w-full rounded-lg border border-slate-300 p-3 text-base" />
          </label>
          {error && <p role="alert" className="mt-2 text-sm text-rose-700">{error}</p>}
          <button disabled={pending} className="mt-5 w-full rounded-lg bg-blue-700 py-3 text-sm font-semibold text-white disabled:opacity-50">解锁</button>
        </form>
      ) : <EvalSummary summary={demo.eval_summary} />}
    </dialog>
  );
}

const percent = (value: number) => (value * 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + '%';

function EvalSummary({ summary }: { summary: PublicDemo['eval_summary'] }) {
  const { intent, repo_discovery: repo } = summary;
  return (
    <article className="demo-eval min-h-0 overflow-y-auto text-sm leading-6 text-slate-600">
      <h3>从研究目标到可审查的计划</h3>
      <p>规划器将任务拆成有依赖关系的节点。高成本训练需先审批。公网只提供模型规划、问答和只读案例，审批只记录决定。上传、代码执行与重试仅在本地完整模式开放。</p>
      <h3>实模型评测</h3>
      {summary.claim_evidence.status === 'verified' && summary.research_coding.status === 'verified' && (
        <p className="text-xs leading-5 text-slate-500">
          {summary.claim_evidence.count + summary.research_coding.count} 题合成评测集 · {summary.claim_evidence.date} · {summary.claim_evidence.code_sha}
          <br />公开原价参考估算，非实际账单。单次配对结果仅适用于本题集。
        </p>
      )}
      {([['主张与证据', summary.claim_evidence], ['科研编程', summary.research_coding]] as const).map(([title, slot]) =>
        <section className="border-b border-slate-200 py-3" key={title}>
          <h4 className="font-semibold text-slate-900">{title} · {slot.count} 题 · {slot.status === 'verified' ? slot.models.length + ' 个模型' : '待实跑'}</h4>
          {slot.status === 'verified' && <>
            <p className="mt-1">{slot.highlights}</p>
            <p className="mt-1 text-blue-800">{slot.cost}</p>
          </>}
        </section>)}
      {summary.claim_evidence.status === 'verified' && summary.research_coding.status === 'verified' &&
        typeof window !== 'undefined' && <Suspense fallback={<p>正在加载评测明细…</p>}><EvalAppendix /></Suspense>}
      <h3>成本与误判口径</h3>
      <table className="w-full text-left text-[13px]">
        <thead><tr><th>指标</th><th>统计口径</th></tr></thead>
        <tbody>
          <tr><td>调用成本</td><td>按实际模型调用计次。预置回放不调用模型，单次费用取决于模型和用量。</td></tr>
          <tr><td>误放行</td><td>统计对抗题中缺少有效证据却判定通过的比例。离线故障注入单独报告。</td></tr>
          <tr><td>分类质量</td><td>五类科学裁决的 F1 等权平均，不与路由准确率混用。</td></tr>
          <tr><td>有效完成</td><td>评测结果需匹配原始真值重算。生成一份报告不能证明指标正确。</td></tr>
        </tbody>
      </table>
      <h3>历史离线意图分类 · 归档于 {intent.date}</h3>
      <p>历史独立分类器评测，当前规划入口已调整。</p>
      <p>{intent.samples} 条样本，{intent.classes} 分类。下列为路由准确率，LLM 有 {intent.parse_failures} 次解析失败。</p>
      <dl className="mt-3 grid grid-cols-3 divide-x divide-blue-100 rounded-xl bg-blue-50 py-3 text-center">
        {([['规则', intent.rule_accuracy], ['LLM', intent.llm_accuracy], ['自动回退', intent.auto_accuracy]] as const).map(([label, value]) =>
          <div key={label}><dt className="text-xs">{label}</dt><dd className="mt-1 text-lg font-bold text-blue-800">{percent(value)}</dd></div>)}
      </dl>
      <h3>仓库发现 · {repo.rounds} 轮排错</h3>
      <ol className="list-decimal space-y-1 pl-5">{repo.notes.map(note => <li key={note}>{note}</li>)}</ol>
    </article>
  );
}
