import type { ReactNode } from 'react';
import { BookOpen, Bot, X } from 'lucide-react';
import { ChatPanel } from '../../features/chat/ChatPanel';
import { PdfPanel, type PdfPanelProps } from '../../features/pdf-viewer/PdfPanel';
import type { ChatMessage, UploadedFile } from '../../contracts/api';

interface LeftWorkspaceShellProps {
  widthPercent: number;
  showClosePdf: boolean;
  onClosePdf: () => void;
  children: ReactNode;
  onOpenSample?: () => void;
}

function LeftWorkspaceShell(props: LeftWorkspaceShellProps) {
  const { widthPercent, showClosePdf, onClosePdf, children } = props;

  return (
    <div
      style={{ width: `${widthPercent}%` }}
      className="scholar-left-workspace relative z-10 flex flex-shrink-0 flex-col overflow-hidden border-r border-gray-200 bg-white shadow-xl transition-all duration-300"
    >
      <div className="p-4 border-b border-gray-200 bg-blue-600 text-white flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Bot className="w-6 h-6" />
          <h1 className="text-xl font-bold tracking-wide">ScholarAgent</h1>
        </div>
        {props.onOpenSample && (
          <button className="flex items-center gap-1 rounded-md bg-white/15 px-2 py-1.5 text-xs hover:bg-white/25" onClick={props.onOpenSample}>
            <BookOpen size={15} /> 示例 PDF
          </button>
        )}
        {showClosePdf && (
          <button aria-label="关闭阅读器" onClick={onClosePdf} className="text-blue-100 hover:text-white p-1 hover:bg-blue-500 rounded-full transition-colors">
            <X className="w-5 h-5" />
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

interface LeftWorkspaceChatProps {
  onOpenSample: () => void;
  widthPercent: number;
  state: {
    chatHistory: ChatMessage[];
    loading: boolean;
    prompt: string;
    showSuggestions: boolean;
	pendingAttachments: UploadedFile[];
	uploadingAttachments: boolean;
	attachmentError: string;
    isLoggedIn: boolean;
    userId: string | null;
    loginInput: string;
    activeSessionId: string | null;
    sessions: Array<{
      id: string;
      title: string;
      createdAt: string;
      updatedAt: string;
      messageCount: number;
    }>;
  };
  chatActions: {
    setPrompt: (value: string) => void;
    setShowSuggestions: (next: boolean) => void;
    onSendMessage: () => void;
    setLoginInput: (value: string) => void;
    onLogin: () => void;
    onCreateSession: () => void;
    onSwitchSession: (sessionId: string) => void;
	onAttachFiles: (files: File[]) => void;
	onRemoveAttachment: (uploadId: string) => void;
  };
  pdfActions: {
    onOpenPdf: () => void;
    onClosePdf: () => void;
    onFullTranslation: () => void;
  };
  taskActions: {
    onOpenTaskView: (taskId: string, mode: 'plot' | 'report') => void;
  };
}

export function LeftWorkspaceChat(props: LeftWorkspaceChatProps) {
  const { widthPercent, state, chatActions, pdfActions, taskActions } = props;
  return (
    <LeftWorkspaceShell widthPercent={widthPercent} showClosePdf={false} onOpenSample={props.onOpenSample} onClosePdf={pdfActions.onClosePdf}>
      <ChatPanel state={state} chatActions={chatActions} pdfActions={pdfActions} taskActions={taskActions} />
    </LeftWorkspaceShell>
  );
}

interface LeftWorkspacePdfProps extends PdfPanelProps {
  widthPercent: number;
  onClosePdf: () => void;
}

export function LeftWorkspacePdf({ widthPercent, onClosePdf, ...panel }: LeftWorkspacePdfProps) {
  return (
    <LeftWorkspaceShell widthPercent={widthPercent} showClosePdf onClosePdf={onClosePdf}>
      <PdfPanel {...panel} />
    </LeftWorkspaceShell>
  );
}
