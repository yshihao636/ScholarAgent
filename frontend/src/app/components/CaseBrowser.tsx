import { useState } from 'react';
import { ArrowRight, ArrowUpRight, BookOpenCheck, Braces, CalendarClock, Check, Copy, Files, GitBranch, Play, TableProperties } from 'lucide-react';
import { conclusions, taskLabel } from '../../contracts/recording';
import { arxivUrl, caseTitle, type DemoCase } from '../../contracts/workspace';

interface Props {
  cases: DemoCase[];
  selected: DemoCase | null;
  onSelect: (id: string) => void;
  onTask?: (id: string) => void;
  onGraph?: () => void;
  onReplay?: () => void;
}

const guides = {
  attention: {
    icon: BookOpenCheck, color: 'bg-blue-50 text-blue-700',
    questions: ['实验组数和 GPU 时长是否符合预算？', '候选实验为什么被剪枝？', '哪些论文主张有直接的运行指标支持？'],
  },
  debug: {
    icon: Braces, color: 'bg-violet-50 text-violet-700',
    questions: ['出错的位置和失败指纹是什么？', '补丁修改了哪些行？', '重跑是否解决问题，超出预算能否回滚？'],
  },
  benchmark: {
    icon: TableProperties, color: 'bg-teal-50 text-teal-700',
    questions: ['输入数据有哪些有效字段？', '预测是否逐行对应原始样本？', '独立重算的指标与报告是否一致？'],
  },
};

function description(item: DemoCase) {
  return item.id === 'benchmark' ? '核对 8 条预检与 30 条正式评测的范围、原始数据哈希及 Go 独立重算指标。快照仅保存预测文件路径。' : item.description;
}

function guideFor(item: DemoCase) {
  return guides[item.id as keyof typeof guides] ?? { icon: Files, color: 'bg-blue-50 text-blue-700', questions: [] };
}

export function CaseBrowser({ cases, selected, onSelect }: Props) {
  return (
    <div className="demo-board flex min-h-0 flex-1 flex-col overflow-y-auto p-5 sm:p-8">
      <div className="mx-auto my-auto w-full max-w-2xl">
        <div className="mb-3 flex items-center gap-2 text-xs font-semibold text-blue-700">
          <GitBranch size={16} />科研工作流
        </div>
        <h2 className="text-2xl font-semibold tracking-tight text-slate-900">
          {selected ? '案例阅读指南' : '探索三种科研任务'}
        </h2>
        <p className="mt-2 text-sm leading-6 text-slate-600">
          {selected ? '以下是审查时可以关注的问题。' : '选择案例查看真实运行记录。生成自己的计划后，这里会展示任务依赖图。'}
        </p>
        <div className="mt-6 grid gap-3">
          {selected ? guideFor(selected).questions.map((question, index) => (
            <div key={question} className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-5 text-sm leading-6">
              <span className="font-mono text-blue-700">0{index + 1}</span>{question}
            </div>
          )) : cases.map(item => {
            const { icon: Icon, color } = guideFor(item);
            return (
              <button key={item.id} onClick={() => onSelect(item.id)}
                className="group flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:border-blue-400 hover:shadow-md sm:gap-5 sm:p-5">
                <span className={`rounded-xl p-3 ${color}`}><Icon size={23} /></span>
                <span className="flex-1">
                  <span className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">
                    {caseTitle(item)}
                    <span className="rounded-md bg-slate-100 px-2 py-1 text-xs font-normal text-slate-600">
                      {item.capture_status === 'pending_capture' ? '待录制' : '查看案例'}
                    </span>
                  </span>
                  <span className="mt-1 block text-sm leading-6 text-slate-600">{description(item)}</span>
                </span>
                <ArrowUpRight className="shrink-0 text-slate-400 group-hover:text-blue-700" size={18} />
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function CaseDetail({ selected, cases, onSelect, onTask, onGraph, onReplay, error }: Props & { error: string }) {
  const [copiedSha, setCopiedSha] = useState(false);
  if (!selected) return null;
  const { icon: Icon, color } = guideFor(selected);
  const plan = selected.plan;
  const result = conclusions[selected.id];
  const url = arxivUrl(plan?.nodes.find(task => task.inputs?.paper_arxiv_id)?.inputs?.paper_arxiv_id);
  const isFixture = selected.id === 'debug' || selected.id === 'benchmark';
  const copySha = () => {
    if (!selected.commit_sha || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(selected.commit_sha).then(() => {
      setCopiedSha(true);
      window.setTimeout(() => setCopiedSha(false), 1800);
    }).catch(() => {});
  };
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-5">
      <span className={`inline-flex rounded-2xl p-3 ${color}`}><Icon size={26} /></span>
      <h1 className={`mt-5 text-2xl font-semibold ${selected.id === 'debug' ? 'md:max-xl:text-xl md:max-xl:tracking-tight' : ''}`}>
        {caseTitle(selected)}
      </h1>
      <p className="mt-3 text-sm leading-6 text-slate-600">{description(selected)}</p>
      {error ? (
        <div role="alert" className="mt-4 text-sm text-rose-700">{error}
          <button className="ml-2 underline" onClick={() => onSelect(selected.id)}>重新加载</button>
        </div>
      ) : plan ? (
        <>
          {Boolean(selected.events?.length) && <button disabled={!onReplay} onClick={onReplay}
            className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-blue-50 px-3 py-2 text-sm font-medium text-blue-700 enabled:hover:bg-blue-100">
            <Play size={14} />{onReplay ? '从头回放智能体过程' : '正在回放智能体过程'}
          </button>}
          {result && <div className="mt-4 text-sm md:hidden">
            <div className="rounded-xl bg-slate-50 p-3 leading-6">
              <p className="text-xs font-medium text-slate-600">录制终态</p>
              <p className="font-semibold text-emerald-800">{plan.nodes.filter(n => n.status === 'completed').length}/{plan.nodes.length} 步骤完成（{result.execution}）</p>
              <p className="font-semibold text-blue-900">{result.result}</p>
            </div>
            <details className="mt-3 rounded-xl border border-slate-200 px-3">
              <summary className="cursor-pointer py-3 font-medium">按步骤查看记录（{plan.nodes.length}）</summary>
              {plan.nodes.map((task, i) => <button key={task.id} data-task-id={task.id}
                className="block w-full border-t border-slate-100 py-3 text-left" onClick={() => onTask?.(task.id)}>
                <span className="mr-2 font-mono text-blue-700">{String(i+1).padStart(2,'0')}</span>{taskLabel(task.name)}
              </button>)}
            </details>
            <button className="mt-3 w-full rounded-lg bg-blue-700 py-3 font-medium text-white" onClick={onGraph}>查看流程拓扑</button>
          </div>}
          {selected.repo_url && selected.commit_sha && (
            <div className="mt-5 wrap-anywhere rounded-xl bg-slate-50 p-3 text-xs leading-5">
              <div className="flex flex-wrap items-center gap-1.5">
                <a className="font-semibold text-blue-700 underline" href={selected.repo_url} target="_blank" rel="noopener noreferrer">
                  GitHub · {selected.repo_url.split('/').at(-1)}&nbsp;↗
                </a>
                {isFixture && (
                  <span className="whitespace-nowrap rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-900">
                    可控测试夹具
                  </span>
                )}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <a
                  className="font-mono text-[11px] text-slate-700 hover:underline"
                  title={selected.commit_sha}
                  href={selected.repo_url + '/commit/' + selected.commit_sha}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {selected.commit_sha.slice(0, 10)}
                </a>
                <button
                  type="button"
                  onClick={copySha}
                  aria-label="复制完整 SHA"
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-slate-100"
                >
                  {copiedSha ? <><Check size={11} />已复制</> : <><Copy size={11} />复制 SHA</>}
                </button>
              </div>
              <p className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-slate-500">
                <span className="whitespace-nowrap">{selected.captured_at?.slice(0, 10)}</span>
                <span>·</span>
                <span className="whitespace-nowrap">{selected.model}</span>
                <span>·</span>
                <span className="whitespace-nowrap">{selected.events?.length}{'\u00A0'}条事件</span>
              </p>
            </div>
          )}
          <details className="my-4 text-sm leading-6">
            <summary className="cursor-pointer font-medium text-slate-700">录制时的完整请求</summary>
            <p className="mt-2 wrap-anywhere">{plan.user_intent}</p>
          </details>
          {url && <a href={url} target="_blank" rel="noopener noreferrer" className="text-sm text-blue-700 underline">在 arXiv 查看论文 ↗</a>}
        </>
      ) : (
        <div className="mt-6 flex items-start gap-3 rounded-xl bg-slate-50 p-4 text-sm leading-6 text-slate-600">
          <CalendarClock className="mt-0.5 shrink-0" size={18} />
          {selected.capture_status === 'pending_capture' ? '待录制。当前仅提供阅读指南，暂无执行结果或事件回放。' : '正在载入快照…'}
        </div>
      )}
      <h2 className="mt-7 mb-2 text-xs font-semibold text-slate-500">其他案例</h2>
      {cases.filter(item => item.id !== selected.id).map(item => (
        <button key={item.id} className="flex w-full items-center justify-between border-b border-slate-100 py-4 text-left text-sm hover:text-blue-700"
          onClick={() => onSelect(item.id)}>{caseTitle(item)}<ArrowRight size={15} /></button>
      ))}
      <button onClick={() => onSelect('')} className="mt-6 rounded-lg bg-blue-50 px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-100">进入问答与规划</button>
    </div>
  );
}
