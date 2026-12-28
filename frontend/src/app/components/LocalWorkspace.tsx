import { LeftWorkspaceChat, LeftWorkspacePdf } from './LeftWorkspace';
import { useScholarRuntimeContext } from '../context/ScholarRuntimeContext';
import { usePdfAssistFlow } from '../hooks/usePdfAssistFlow';
import type { useScholarChatFlow } from '../hooks/useScholarChatFlow';
import type { useScholarLayoutState } from '../hooks/useScholarLayoutState';
import { getPdfProxyUrl } from '../../services/api/scholarApi';

type ChatFlow = ReturnType<typeof useScholarChatFlow>;
type Layout = ReturnType<typeof useScholarLayoutState>;

export default function LocalWorkspace({ chatFlow, layout }: { chatFlow: ChatFlow; layout: Layout }) {
  const runtime = useScholarRuntimeContext();
  const pdfFlow = usePdfAssistFlow({
    setPrompt: chatFlow.setPrompt,
    appendChatMessage: chatFlow.appendChatMessage,
    appendSelectedTaskLog: runtime.meta.appendSelectedTaskLog,
  });
  return pdfFlow.pdfUrl ? (
    <LeftWorkspacePdf
      widthPercent={layout.leftPanelWidth}
      pdfUrl={pdfFlow.pdfUrl}
      onAskAI={pdfFlow.handleAskAI}
      onClosePdf={() => pdfFlow.setPdfUrl(null)}
      onFullTranslation={pdfFlow.handleFullTranslation}
    />
  ) : (
    <LeftWorkspaceChat
      widthPercent={layout.leftPanelWidth}
      onOpenSample={() => pdfFlow.setPdfUrl('/attention-guide.pdf')}
      state={{
        chatHistory: chatFlow.chatHistory,
        loading: chatFlow.loading,
        prompt: chatFlow.prompt,
        showSuggestions: pdfFlow.showSuggestions,
        pendingAttachments: chatFlow.pendingAttachments,
        uploadingAttachments: chatFlow.uploadingAttachments,
        attachmentError: chatFlow.attachmentError,
        isLoggedIn: chatFlow.isLoggedIn,
        userId: chatFlow.userId,
        loginInput: chatFlow.loginInput,
        activeSessionId: chatFlow.activeSessionId,
        sessions: chatFlow.sessionSummaries,
      }}
      chatActions={{
        setPrompt: chatFlow.setPrompt,
        setShowSuggestions: pdfFlow.setShowSuggestions,
        onSendMessage: () => void chatFlow.handleSendMessage('auto'),
        setLoginInput: chatFlow.setLoginInput,
        onLogin: chatFlow.handleLogin,
        onCreateSession: chatFlow.handleCreateSession,
        onSwitchSession: chatFlow.handleSwitchSession,
        onAttachFiles: chatFlow.handleAttachFiles,
        onRemoveAttachment: chatFlow.handleRemoveAttachment,
      }}
      pdfActions={{
        onOpenPdf: () => pdfFlow.setPdfUrl(getPdfProxyUrl('https://arxiv.org/pdf/1706.03762.pdf')),
        onClosePdf: () => pdfFlow.setPdfUrl(null),
        onFullTranslation: pdfFlow.handleFullTranslation,
      }}
      taskActions={{
        onOpenTaskView: runtime.actions.handleOpenTaskView,
      }}
    />
  );
}
