import { useState } from 'react';
import type { ChatMessage } from '../../contracts/api';

interface UsePdfAssistFlowOptions {
  setPrompt: (value: string) => void;
  appendChatMessage: (message: ChatMessage) => void;
  appendSelectedTaskLog: (line: string) => void;
}

export function usePdfAssistFlow({ setPrompt, appendChatMessage, appendSelectedTaskLog }: UsePdfAssistFlowOptions) {
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [showSuggestions, setShowSuggestions] = useState(true);

  function prepareDraft(prompt: string) {
    setPrompt(prompt);
    setShowSuggestions(false);
    setPdfUrl(null);
  }

  function handleAskAI(selection: string) {
    const text = selection.trim();
    if (!text) return;
    prepareDraft(`请解释以下文献片段，并指出其假设与限制。\n“${text}”`);
    const line = 'PDF 划词追问已填入输入框，尚未发送。';
    appendSelectedTaskLog(line);
    appendChatMessage({ role: 'system', text: line });
  }

  function handleFullTranslation() {
    prepareDraft('请将我提供的全文分段翻译成中文，并总结主要结论和局限。若未提供原文，请先提示我补充。');
  }

  return { pdfUrl, setPdfUrl, showSuggestions, setShowSuggestions, handleAskAI, handleFullTranslation };
}
