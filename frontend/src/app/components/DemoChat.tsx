import { useEffect, useRef, useState } from 'react';
import { ArrowUp, ArrowUpRight, Boxes, FlaskConical, GitFork, KeyRound, LoaderCircle, MessageSquareText } from 'lucide-react';
import { ChatMessageList } from '../../features/chat/ChatMessageList';
import type { useScholarChatFlow } from '../hooks/useScholarChatFlow';
import type { PublicDemo } from '../../contracts/workspace';

const prompts = [
  {
    icon: FlaskConical, title: '全量复现与审批',
    text: '完整复现 Attention Is All You Need（arXiv:1706.03762），使用 full 模式，列出需要审批的高成本步骤。',
  },
  {
    icon: GitFork, title: 'ToT 预算消融',
    text: '复现 Attention Is All You Need，使用 ToT 规划最多 3 组消融实验，GPU 不超过 20 分钟，总耗时不超过 45 分钟。',
  },
  {
    icon: Boxes, title: '框架评测 DAG',
    text: '为 LangChain 和 LlamaIndex 设计 RAG 框架评测 DAG，对比检索准确率、延迟和成本。',
  },
];

function ApprovalGuide({ defaultOpen = false }: { defaultOpen?: boolean }) {
  return <details open={defaultOpen} className="my-2 text-xs leading-5 text-slate-700">
    <summary className="cursor-pointer font-medium text-blue-700">查看审批说明</summary>
    <p>全量复现需要审批。公网只记录审批或取消，执行返回 403。审批后仍可取消，取消后不能再批。本地完整模式未审批时执行返回 409，审批并运行将启动真实任务。</p>
  </details>;
}

export interface DemoChatPreset {
  key: number;
  route: 'plan' | 'chat';
  openApprovalGuide?: boolean;
}

interface Props {
  chat: ReturnType<typeof useScholarChatFlow>;
  demo: PublicDemo;
  onUnlock: () => void;
  preset?: DemoChatPreset | null;
}

export function DemoChat({ chat, demo, onUnlock, preset }: Props) {
  const [routeState, setRouteState] = useState<{ presetKey?: number; mode: 'plan' | 'chat' }>({ mode: 'chat' });
  const route = preset && routeState.presetKey !== preset.key ? preset.route : routeState.mode;
  const setRoute = (mode: 'plan' | 'chat') => setRouteState({ presetKey: preset?.key, mode });
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (preset?.key) input.current?.focus();
  }, [preset?.key]);
  const locked = demo.access_required && !demo.unlocked;
  const offline = !demo.live_llm_enabled;
  const count = Array.from(chat.prompt).length;
  const tooLong = count > 2000;
  const disabled = chat.loading || tooLong || !chat.prompt.trim() || offline;
  const send = () => {
    if (disabled) return;
    if (locked) onUnlock();
    else void chat.handleSendMessage(route);
  };

  return (
    <>
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-5 py-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><MessageSquareText size={17} />规划与问答</h2>
        <span className="flex items-center gap-2 text-xs text-slate-600">
          <span className={`size-2 rounded-full ${offline ? 'bg-slate-400' : locked ? 'bg-amber-500' : 'bg-emerald-500'}`} />
          {offline ? '模型未启用' : locked ? '需要体验码' : '模型已启用'}
        </span>
      </header>
      {chat.chatHistory.length ? (
        <ChatMessageList chatHistory={chat.chatHistory} loading={chat.loading} readOnly />
      ) : (
        <section className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-7 sm:py-9">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">你想研究什么？</h1>
          <p className="mt-2 text-sm leading-6 text-slate-600">默认使用单轮问答。选择规划示例可填入指令，调整目标和预算后发送。</p>
          <div className="mt-5 grid gap-3">
            {prompts.map(({ icon: Icon, title, text }) => (
              <div key={title}><button type="button" onClick={() => { setRoute('plan'); chat.setPrompt(text); input.current?.focus(); }}
                className="group flex w-full items-center gap-3 rounded-xl border border-slate-200 p-3 text-left text-sm font-medium text-slate-800 transition hover:border-blue-400 hover:bg-blue-50">
                <span className="rounded-lg bg-blue-50 p-2 text-blue-700"><Icon size={17} /></span>
                {title}
                <ArrowUpRight className="ml-auto text-slate-400 group-hover:text-blue-600" size={16} />
              </button>
              {title === '全量复现与审批' && <ApprovalGuide key={preset?.key ?? 0} defaultOpen={Boolean(preset?.openApprovalGuide)} />}
              </div>
            ))}
          </div>
          {preset?.openApprovalGuide && (
            <p className="mt-3 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs leading-5 text-blue-900">
              已预填全量复现审批示例（规划模式），点击发送即可体验审批流程，不会自动调用付费模型。
            </p>
          )}
        </section>
      )}
      <div className="shrink-0 p-4 pt-2 sm:p-5">
        {offline && <p className="mb-3 text-xs leading-5 text-slate-600">当前可预览指令、浏览案例和评测。启用模型后可发送问题。</p>}
        {(offline || locked || chat.chatHistory.length > 0) && <ApprovalGuide key={'footer-' + (preset?.key ?? 0)} defaultOpen={Boolean(preset?.openApprovalGuide)} />}
        <div className="mb-2 flex items-center gap-1 text-sm" role="group" aria-label="发送方式">
          {(['chat','plan'] as const).map(mode => <button key={mode} aria-pressed={route === mode} onClick={() => setRoute(mode)}
            className={`rounded-md px-4 py-2 font-semibold ${route === mode ? 'bg-blue-700 text-white' : 'bg-slate-100 text-slate-700'}`}>{mode === 'chat' ? '问答' : '规划'}</button>)}
          <span className="ml-2 text-xs text-slate-600">{route === 'chat' ? '仅回答本次问题' : '生成任务依赖图'}</span>
        </div>
        <div className="rounded-2xl border border-slate-300 bg-white p-3 shadow-sm focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-100">
          <textarea name="research-question" ref={input} rows={3} value={chat.prompt} onChange={event => chat.setPrompt(event.target.value)}
            className="w-full resize-none text-sm leading-6 outline-none placeholder:text-slate-400"
            placeholder="输入论文、实验目标或研究问题…" aria-label="研究问题"
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                send();
              }
            }} />
          <div className="flex items-center justify-between">
            <span aria-live="polite" className={`text-xs ${tooLong ? 'text-rose-700' : 'text-slate-500'}`}>{count} / 2000</span>
            <button type="button" aria-label={locked ? '解锁' : '发送消息'} onClick={send} disabled={disabled}
              className="rounded-xl bg-blue-700 p-2 text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:bg-slate-300">
              {chat.loading ? <LoaderCircle size={19} className="animate-spin" /> : locked ? <KeyRound size={19} /> : <ArrowUp size={19} />}
            </button>
          </div>
        </div>
        <p className="mt-3 text-center text-xs text-slate-500">单轮问答无多轮记忆 · 仅保留本页记录 · 公网不执行代码</p>
      </div>
    </>
  );
}
