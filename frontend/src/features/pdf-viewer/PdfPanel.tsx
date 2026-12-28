import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react';
import { getDocument, PDFWorker, renderTextLayer } from 'pdfjs-dist';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.js?url';
import 'pdfjs-dist/web/pdf_viewer.css';

export interface PdfPanelProps {
  pdfUrl: string;
  onAskAI: (text: string) => void;
  onFullTranslation: () => void;
}

function PdfPage({ doc, page, scale, onAskAI }: {
  doc: PDFDocumentProxy;
  page: number;
  scale: number;
  onAskAI: PdfPanelProps['onAskAI'];
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [selection, setSelection] = useState('');

  useEffect(() => {
    const surface = canvas.current!;
    const text = layer.current!;
    let cancelled = false;
    let paint: RenderTask | undefined;
    let overlay: ReturnType<typeof renderTextLayer> | undefined;
    async function draw() {
      const pdfPage = await doc.getPage(page);
      if (cancelled) return;
      const viewport = pdfPage.getViewport({ scale });
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      surface.width = Math.ceil(viewport.width * ratio);
      surface.height = Math.ceil(viewport.height * ratio);
      surface.style.width = viewport.width + 'px';
      surface.style.height = viewport.height + 'px';
      text.style.setProperty('--scale-factor', String(scale));
      paint = pdfPage.render({
        canvasContext: surface.getContext('2d')!, viewport, transform: [ratio, 0, 0, ratio, 0, 0],
      });
      overlay = renderTextLayer({ container: text, viewport, textContentSource: pdfPage.streamTextContent() });
      await Promise.all([paint.promise, overlay.promise]);
      if (!cancelled) setStatus('ready');
    }
    draw().catch(() => { if (!cancelled) setStatus('error'); });
    return () => {
      cancelled = true;
      paint?.cancel();
      overlay?.cancel();
      text.replaceChildren();
    };
  }, [doc, page, scale]);

  useEffect(() => {
    function readSelection() {
      const range = window.getSelection();
      const inside = range && !range.isCollapsed && layer.current?.contains(range.anchorNode)
        && layer.current.contains(range.focusNode);
      setSelection(inside ? range.toString().trim() : '');
    }
    document.addEventListener('selectionchange', readSelection);
    return () => document.removeEventListener('selectionchange', readSelection);
  }, []);

  return (
    <div className="relative min-h-0 flex-1">
      {status === 'loading' && <p className="p-4" role="status">正在渲染第 {page} 页…</p>}
      {status === 'error' && <p className="p-4 text-red-700" role="alert">无法渲染此页，请尝试其他页面或文档。</p>}
      <div className="h-full overflow-auto p-3" hidden={status !== 'ready'}>
        <div className="relative mx-auto w-max bg-white shadow">
          <canvas ref={canvas} aria-label={`PDF 第 ${page} 页`} />
          <div ref={layer} className="textLayer" />
        </div>
      </div>
      {selection && (
        <button type="button" className="absolute bottom-5 left-1/2 z-10 -translate-x-1/2 rounded-full bg-blue-700 px-5 py-2 text-sm text-white shadow-lg"
          onMouseDown={event => event.preventDefault()} onClick={() => onAskAI(selection)}>
          划词追问
        </button>
      )}
    </div>
  );
}

function Reader({ source, onAskAI, onFullTranslation }: {
  source: File | string;
} & Pick<PdfPanelProps, 'onAskAI' | 'onFullTranslation'>) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [failed, setFailed] = useState(false);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(100);

  useEffect(() => {
    const url = typeof source === 'string' ? source : URL.createObjectURL(source);
    // A failed implicit worker falls back to a cached rejection in PDF.js 3.x.
    // Keep the port local so reopening a document can recover without a reload.
    const port = new Worker(workerUrl);
    const worker: PDFWorker = PDFWorker.fromPort({ port });
    let active = true;
    port.onerror = () => { if (active) setFailed(true); };
    const task = getDocument({ url, worker, cMapUrl: '/cmaps/', cMapPacked: true, isEvalSupported: false });
    task.promise.then(pdf => {
      if (active) setDoc(pdf);
    }).catch(() => { if (active) setFailed(true); });
    return () => {
      active = false;
      port.onerror = null;
      const release = () => {
        worker.destroy();
        port.terminate();
      };
      void task.destroy().then(release, release);
      if (typeof source !== 'string') URL.revokeObjectURL(url);
    };
  }, [source]);

  if (failed) return <p role="alert" className="p-4 text-red-700">PDF 加载失败，请检查连接、文件格式或加密状态后重新打开。</p>;
  if (!doc) return <p role="status" className="p-4">正在加载 PDF…</p>;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 text-xs [&_button]:rounded [&_button]:p-1 [&_button:hover]:bg-blue-50 [&_button:disabled]:opacity-30">
        <div className="flex items-center gap-1">
          <button aria-label="上一页" disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button>
          <span aria-live="polite">{page} / {doc.numPages}</span>
          <button aria-label="下一页" disabled={page === doc.numPages} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button>
        </div>
        <div className="flex items-center gap-1">
          <button aria-label="缩小" disabled={zoom === 50} onClick={() => setZoom(zoom - 25)}><Minus size={16} /></button>
          <span>{zoom}%</span>
          <button aria-label="放大" disabled={zoom === 250} onClick={() => setZoom(zoom + 25)}><Plus size={16} /></button>
        </div>
        <button className="font-medium text-blue-700" onClick={onFullTranslation}>填入翻译与总结提示</button>
      </div>
      <PdfPage key={page + '-' + zoom} doc={doc} page={page} scale={zoom / 100} onAskAI={onAskAI} />
    </>
  );
}

export function PdfPanel({ pdfUrl, onAskAI, onFullTranslation }: PdfPanelProps) {
  const [file, setFile] = useState<File | null>(null);
  const [revision, setRevision] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  function open(next: File | null) {
    setFile(next);
    setRevision(n => n + 1);
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-slate-100 text-sm text-slate-700">
      <div className="flex flex-wrap items-center gap-3 bg-white px-4 pt-3 text-xs">
        <span className="min-w-0 flex-1 truncate font-semibold">{file?.name ?? (pdfUrl.startsWith('/') ? 'Attention 阅读示例' : 'Attention Is All You Need')}</span>
        <button className="text-blue-700" onClick={() => input.current?.click()}>打开本地 PDF</button>
        {file && <button className="text-blue-700" onClick={() => open(null)}>返回原文档</button>}
        <input name="local-pdf" aria-label="本地 PDF 文件" type="file" hidden ref={input} accept="application/pdf,.pdf" onChange={e => {
          const chosen = e.target.files?.[0];
          if (chosen) open(chosen);
          e.target.value = '';
        }} />
      </div>
      <Reader key={revision} source={file ?? pdfUrl} onAskAI={onAskAI} onFullTranslation={onFullTranslation} />
    </div>
  );
}
