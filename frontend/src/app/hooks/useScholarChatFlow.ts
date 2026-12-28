import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatMessage, IntentContext, PlanClarification, PlanGraph, UploadedFile } from '../../contracts/api';
import { chat, createPlan, uploadFile } from '../../services/api/scholarApi';
import { uiText } from '../constants/uiText';

import { isTaskIntent, publicPlanMessage, requestMessage } from '../../contracts/workspace';

interface UseScholarChatFlowOptions {
  readOnly: boolean;
  onLocked?: () => void;
}

interface ChatSessionRecord {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  chatHistory: ChatMessage[];
  activePlanId: string | null;
  intentContext: IntentContext | null;
  planGraph: PlanGraph | null;
}

interface UploadDraft {
  files: UploadedFile[];
  busy: boolean;
  error: string;
}

const emptyDraft: UploadDraft = { files: [], busy: false, error: '' };

interface PersistedChatState {
  userId: string | null;
  activeSessionId: string | null;
  sessions: ChatSessionRecord[];
}

interface SessionSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

const STORAGE_KEY = 'scholar-agent.chat-sessions.v1';

const createId = (prefix: string) => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
};

const createWelcomeMessage = (): ChatMessage => ({
  role: 'system',
  text: uiText.appWelcome,
});

const formatPlanClarification = (clarification?: PlanClarification) => {
  if (!clarification?.required || clarification.type !== 'paper_reproduction_mode') return '';

  const probe = clarification.resource_probe;
  const decision = clarification.mode_decision;
  const lines = [
    '### 需要确认复现模式',
    '',
    clarification.question,
  ];

  if (clarification.recommended_mode) {
    lines.push('', `**当前建议模式：** \`${clarification.recommended_mode}\``);
  }

  if (probe) {
    lines.push(
      '',
      '**本机资源探测：**',
      `- CPU：${probe.cpu_count ?? '未知'}`,
      `- 内存：${typeof probe.memory_gb === 'number' ? `${probe.memory_gb.toFixed(1)}GB` : '未知'}`,
      `- 可用磁盘：${typeof probe.disk_free_gb === 'number' ? `${probe.disk_free_gb.toFixed(1)}GB` : '未知'}`,
      `- CUDA GPU：${probe.gpu_count ?? 0}`,
    );
  }

  if (decision?.reasons?.length) {
    lines.push('', '**判断依据：**', ...decision.reasons.map((reason) => `- ${reason}`));
  }

  if (clarification.options?.length) {
    lines.push(
      '',
      '**可选运行方式：**',
      ...clarification.options.map((option) => `- \`${option.id}\` ${option.label}：${option.description}`),
    );
  }

  lines.push('', '当前会先生成任务拓扑；如果你确认要全量复现，下一步可以把运行模式切到 `full`。');
  return lines.join('\n');
};

const createSessionRecord = (index: number): ChatSessionRecord => {
  const now = new Date().toISOString();
  return {
    id: createId('session'),
    title: `新会话 ${index}`,
    createdAt: now,
    updatedAt: now,
    chatHistory: [createWelcomeMessage()],
    activePlanId: null,
    intentContext: null,
    planGraph: null,
  };
};

const createSessionState = (userId: string | null, sessionTitlePrefix: string): PersistedChatState => {
  const firstSession = createSessionRecord(1);
  return {
    userId,
    activeSessionId: firstSession.id,
    sessions: [{ ...firstSession, title: `${sessionTitlePrefix} 1` }],
  };
};

const normalizeChatState = (raw: unknown): PersistedChatState => {
  if (!raw || typeof raw !== 'object') {
    return { userId: null, activeSessionId: null, sessions: [] };
  }

  const data = raw as Partial<PersistedChatState>;
  const sessions = Array.isArray(data.sessions)
    ? data.sessions.filter((session): session is ChatSessionRecord => Boolean(session?.id))
    : [];

  return {
    userId: typeof data.userId === 'string' && data.userId.trim() ? data.userId.trim() : null,
    activeSessionId: typeof data.activeSessionId === 'string' && data.activeSessionId.trim() ? data.activeSessionId.trim() : null,
    sessions,
  };
};

const loadPersistedChatState = (): PersistedChatState => {
  if (typeof window === 'undefined') {
    return createSessionState(null, '临时会话');
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createSessionState(null, '临时会话');

    const normalized = normalizeChatState(JSON.parse(raw));
    if (!normalized.userId) {
      return createSessionState(null, '临时会话');
    }
    if (normalized.sessions.length === 0 || !normalized.activeSessionId) {
      return createSessionState(normalized.userId, '新会话');
    }
    return normalized;
  } catch {
    return createSessionState(null, '临时会话');
  }
};

const sanitizeUserId = (value: string) => value.trim().replace(/[^a-zA-Z0-9@._-]/g, '').slice(0, 128);

const deriveSessionTitle = (fallbackTitle: string, messages: ChatMessage[]): string => {
  const firstUserMessage = messages.find((message) => message.role === 'user' && message.text.trim());
  if (!firstUserMessage) return fallbackTitle;
  const compactText = firstUserMessage.text.replace(/\s+/g, ' ').trim();
  return compactText.length > 18 ? `${compactText.slice(0, 18)}...` : compactText;
};

const updateSessionRecord = (
  sessions: ChatSessionRecord[],
  sessionId: string,
  updater: (session: ChatSessionRecord) => ChatSessionRecord,
) => sessions.map((session) => (session.id === sessionId ? updater(session) : session));

export function appendOrUpdatePlanMessage(history: ChatMessage[], message: ChatMessage): ChatMessage[] {
  if (message.planId && history.some((item) => item.role === 'system' && item.planId === message.planId)) {
    return history.map((item) =>
      item.role === 'system' && item.planId === message.planId
        ? { ...item, planDecisionText: message.text }
        : item,
    );
  }
  return [...history, message];
}

export function sendRoute(prompt: string, mode: unknown, files: number) {
  if (mode === 'plan' || mode === 'chat') return mode;
  return files > 0 || isTaskIntent(prompt) ? 'plan' : 'chat';
}

export function useScholarChatFlow(options: UseScholarChatFlowOptions) {
  const { readOnly, onLocked } = options;
  const [persistedState, setPersistedState] = useState<PersistedChatState>(() => {
    if (!readOnly) return loadPersistedChatState();
    const session = createSessionRecord(1);
    session.chatHistory = [];
    return { activeSessionId: session.id, userId: null, sessions: [session] };
  });
  const [prompt, setPromptValue] = useState('');
  const revision = useRef(0);
  const setPrompt = useCallback((value: string) => {
    revision.current++;
    setPromptValue(value);
  }, []);
  const [loading, setLoading] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, UploadDraft>>({});
  const [loginInput, setLoginInput] = useState(persistedState.userId ?? '');
  const [guestUserId] = useState(() => createId('guest'));

  const activeSession = useMemo(
    () => persistedState.sessions.find((session) => session.id === persistedState.activeSessionId) ?? null,
    [persistedState.activeSessionId, persistedState.sessions],
  );

  // Uploads belong to the identity that created them, even during a login.
  // Keep these short-lived references out of persisted chat history.
  const currentUserId = persistedState.userId ?? guestUserId;
  const draftKey = JSON.stringify([currentUserId, persistedState.activeSessionId]);
  const draft = drafts[draftKey] ?? emptyDraft;
  const { files: pendingAttachments, busy: uploadingAttachments, error: attachmentError } = draft;
  const updateDraft = useCallback((update: (old: UploadDraft) => UploadDraft) => {
    setDrafts(prev => ({ ...prev, [draftKey]: update(prev[draftKey] ?? emptyDraft) }));
  }, [draftKey]);

  const chatHistory = activeSession?.chatHistory ?? [];
  const activePlanId = activeSession?.activePlanId ?? null;
	const activePlanStatus = activeSession?.planGraph?.status ?? null;
  const intentContext = activeSession?.intentContext ?? null;
  const sessionSummaries = useMemo<SessionSummary[]>(
    () =>
      [...persistedState.sessions]
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
        .map((session) => ({
          id: session.id,
          title: session.title,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          messageCount: session.chatHistory.length,
        })),
    [persistedState.sessions],
  );

  useEffect(() => {
    if (readOnly || typeof window === 'undefined') return;
    if (persistedState.userId) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(persistedState));
      return;
    }
    window.localStorage.removeItem(STORAGE_KEY);
  }, [persistedState, readOnly]);

  const appendMessageToSession = useCallback((sessionId: string, message: ChatMessage) => {
    const now = new Date().toISOString();
    setPersistedState((prev) => ({
      ...prev,
      sessions: updateSessionRecord(prev.sessions, sessionId, (session) => {
        const nextChatHistory = appendOrUpdatePlanMessage(session.chatHistory, message);
        const updatedExisting = nextChatHistory.length === session.chatHistory.length;
        return {
          ...session,
          chatHistory: nextChatHistory,
          updatedAt: now,
          title: updatedExisting ? session.title : deriveSessionTitle(session.title, nextChatHistory),
        };
      }),
    }));
  }, []);

  const appendChatMessage = useCallback(
    (message: ChatMessage) => {
      if (!persistedState.activeSessionId) return;
      appendMessageToSession(persistedState.activeSessionId, message);
    },
    [appendMessageToSession, persistedState.activeSessionId],
  );

  const handleLogin = useCallback(() => {
    const nextUserId = sanitizeUserId(loginInput);
    if (!nextUserId) return;

    setPersistedState((prev) => {
      if (prev.userId === nextUserId && prev.sessions.length > 0 && prev.activeSessionId) {
        return prev;
      }
      if (!prev.userId && prev.sessions.length > 0 && prev.activeSessionId) {
        return {
          ...prev,
          userId: nextUserId,
          sessions: prev.sessions.map((session, index) => ({
            ...session,
            title: session.title.startsWith('临时会话') ? `新会话 ${index + 1}` : session.title,
          })),
        };
      }
      return {
        ...createSessionState(nextUserId, '新会话'),
      };
    });
    setLoginInput(nextUserId);
    setPrompt('');
  }, [loginInput, setPrompt]);

  const handleCreateSession = useCallback(() => {
    const sessionTitlePrefix = persistedState.userId ? '新会话' : '临时会话';
    const nextSession = {
      ...createSessionRecord(persistedState.sessions.length + 1),
      title: `${sessionTitlePrefix} ${persistedState.sessions.length + 1}`,
    };
    setPersistedState((prev) => ({
      ...prev,
      activeSessionId: nextSession.id,
      sessions: [nextSession, ...prev.sessions],
    }));
    setPrompt('');
  }, [persistedState.sessions.length, persistedState.userId, setPrompt]);

  const handleSwitchSession = useCallback((sessionId: string) => {
    setPersistedState((prev) => ({
      ...prev,
      activeSessionId: sessionId,
    }));
    setPrompt('');
  }, [setPrompt]);

  const handleAttachFiles = useCallback(async (files: File[]) => {
    const sessionId = persistedState.activeSessionId;
    if (readOnly || !sessionId || !files.length || uploadingAttachments || loading) return;
    if (files.length + pendingAttachments.length > 8) {
      updateDraft(old => ({ ...old, error: '每个计划最多添加 8 个附件' }));
      return;
    }
    updateDraft(old => ({ ...old, busy: true, error: '' }));
    const uploaded: UploadedFile[] = [];
    let error = '';
    try {
      for (const file of files) {
        uploaded.push(await uploadFile(file, { userId: currentUserId, sessionId }));
      }
    } catch {
      error = '附件上传失败，请检查文件类型和大小';
    } finally {
      updateDraft(old => ({ files: [...old.files, ...uploaded], busy: false, error }));
    }
  }, [readOnly, currentUserId, persistedState.activeSessionId, pendingAttachments.length, uploadingAttachments, loading, updateDraft]);

  const handleRemoveAttachment = useCallback((id: string) => {
    updateDraft(old => ({ ...old, files: old.files.filter(file => file.id !== id), error: '' }));
  }, [updateDraft]);

  const updateSessionPlanState = useCallback(
    (sessionId: string, payload: { activePlanId: string | null; intentContext: IntentContext | null; planGraph: PlanGraph | null }) => {
      const now = new Date().toISOString();
      setPersistedState((prev) => ({
        ...prev,
        sessions: updateSessionRecord(prev.sessions, sessionId, (session) => ({
          ...session,
          activePlanId: payload.activePlanId,
          intentContext: payload.intentContext,
          planGraph: payload.planGraph,
          updatedAt: now,
        })),
      }));
    },
    [],
  );

  const handleSendMessage = useCallback(async (routeMode: 'auto' | 'chat' | 'plan' = 'auto') => {
    if (loading || (!prompt.trim() && pendingAttachments.length === 0) || !persistedState.activeSessionId || uploadingAttachments) return;

    const userPrompt = prompt.trim() || '请分析上传的材料，并设计预算受限的轻量消融实验。';
    const attachmentNames = pendingAttachments.map((attachment) => attachment.name);
    const attachmentIDs = pendingAttachments.map((attachment) => attachment.id);
    const requestUserId = persistedState.userId ?? guestUserId;
    const requestSessionId = persistedState.activeSessionId;
    setLoading(true);
    appendMessageToSession(requestSessionId, {
        role: 'user',
        text: attachmentNames.length > 0 ? `${userPrompt}\n\n附件：${attachmentNames.join('、')}` : userPrompt,
    });
    const sentRevision = revision.current;

    const isTaskRequest = sendRoute(userPrompt, routeMode, pendingAttachments.length) === 'plan';

    try {
      if (isTaskRequest) {
        const response = await createPlan(userPrompt, {
          userId: requestUserId,
          sessionId: requestSessionId,
        }, attachmentIDs);
        const generatedPlanGraph = response.plan_graph;
        const returnedIntentContext = response.intent_context;
        if (!generatedPlanGraph) throw new Error('Backend did not return plan_graph');

        // 计划数据跟随 session 保存，切回历史 session 时可以还原右侧图谱。
        updateSessionPlanState(requestSessionId, {
          intentContext: returnedIntentContext ?? null,
          activePlanId: generatedPlanGraph.id,
          planGraph: generatedPlanGraph,
        });
        const clarificationText = formatPlanClarification(response.clarification);
        if (clarificationText) {
          appendMessageToSession(requestSessionId, {
            role: 'system',
            text: clarificationText,
          });
        }
        updateDraft(() => emptyDraft);
        appendMessageToSession(requestSessionId, {
          role: 'system',
          planId: generatedPlanGraph.id,
          text: readOnly
            ? publicPlanMessage(generatedPlanGraph)
            : uiText.planGenerated,
          actions: readOnly ? undefined : ['open_pdf', 'translate_full', 'close_pdf'],
          arxivId: String(returnedIntentContext?.entities?.paper_arxiv_id ?? ''),
        });
      } else {
        const response = await chat(userPrompt, {
          userId: requestUserId,
          sessionId: requestSessionId,
        });
        appendMessageToSession(requestSessionId, { role: 'system', text: response.response });
      }
      if (revision.current === sentRevision) setPromptValue('');
    } catch (error) {
      appendMessageToSession(requestSessionId, { role: 'system', text: readOnly ? requestMessage(error, uiText.backendError, onLocked) : uiText.backendError });
    } finally {
      setLoading(false);
    }
  }, [readOnly, onLocked, loading, appendMessageToSession, guestUserId, pendingAttachments, persistedState.activeSessionId, persistedState.userId, prompt, updateSessionPlanState, uploadingAttachments, updateDraft]);

  const recordDecision = useCallback((planId: string, decision: 'approved' | 'canceled' | 'expired') => {
    if (!activeSession) return;
    setPersistedState(prev => ({
      ...prev,
      sessions: updateSessionRecord(prev.sessions, activeSession.id, session => {
        const plan = session.planGraph;
        if (!plan || plan.id !== planId) return session;
        if (decision === 'expired') return { ...session, planGraph: { ...plan, status: 'expired' } };
        if (decision === 'canceled') return { ...session, planGraph: {
          ...plan, status: 'canceled',
          nodes: plan.nodes.map(node => node.status === 'completed' ? node : { ...node, status: 'canceled' }),
        } };
        return { ...session, planGraph: { ...plan, status: 'pending', approval: { ...plan.approval, status: 'approved' } } };
      }),
    }));
  }, [activeSession]);

  const onApproved = useCallback((id: string) => recordDecision(id, 'approved'), [recordDecision]);
  const onExpired = useCallback((id: string) => recordDecision(id, 'expired'), [recordDecision]);
  const onCanceled = useCallback((id: string) => recordDecision(id, 'canceled'), [recordDecision]);

  // An upgraded guest keeps the original identity only for that plan.
  // New chats, uploads and new plans always use the current user.
  const owner = activeSession?.planGraph?.owner_id;
  const planUser = !readOnly && owner?.startsWith('guest-') ? owner : currentUserId;
  const requestIdentity = useMemo(() => ({
    userId: planUser,
    sessionId: persistedState.activeSessionId ?? 'session-unavailable',
  }), [planUser, persistedState.activeSessionId]);

  return {
    planGraph: activeSession?.planGraph ?? null,
    onApproved,
    onCanceled,
    onExpired,
    prompt,
    setPrompt,
    loading,
	pendingAttachments,
	uploadingAttachments,
	attachmentError,
    chatHistory,
    activePlanId,
	activePlanStatus,
    intentContext,
    appendChatMessage,
    isLoggedIn: Boolean(persistedState.userId),
    userId: persistedState.userId,
    requestIdentity,
    loginInput,
    setLoginInput,
    activeSessionId: persistedState.activeSessionId,
    sessionSummaries,
    handleLogin,
    handleCreateSession,
    handleSwitchSession,
    handleSendMessage,
	handleAttachFiles,
	handleRemoveAttachment,
  };
}
