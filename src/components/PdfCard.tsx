import React, { useState } from 'react';
import { Check, Download, Eye, FileText, Loader2 } from 'lucide-react';
import { extractDocumentTitle, isRtlDocument } from '@shared/pdfUtils';
import { tauriApi } from '@/lib/tauri';
import { useAppStore } from '@/store/useAppStore';

/** A document the assistant prepared, offered as a downloadable PDF file. */
export const PdfCard: React.FC<{ markdown: string; streaming: boolean }> = ({
  markdown,
  streaming,
}) => {
  const isHe = useAppStore((s) => s.settings.language === 'he');
  const theme = useAppStore((s) => s.settings.theme);
  const panelDock = useAppStore((s) => s.settings.panelDock);
  const [state, setState] = useState<'idle' | 'working' | 'saved'>('idle');
  const [error, setError] = useState<string | null>(null);
  const title = extractDocumentTitle(markdown, isHe ? 'סיכום' : 'Summary');
  const busy = streaming || state === 'working';

  const download = async () => {
    setError(null);
    setState('working');
    try {
      const path = await tauriApi.exportPdf(markdown, title, isRtlDocument(markdown));
      setState(path ? 'saved' : 'idle');
    } catch (e) {
      setState('idle');
      setError(String(e));
    }
  };

  const openPreview = () => {
    setError(null);
    tauriApi
      .openImageViewer({ src: '', document: markdown, title, theme, dock: panelDock })
      .catch((e) => setError(String(e)));
  };

  const status = streaming
    ? isHe ? 'מכין את המסמך…' : 'Preparing the document…'
    : state === 'saved'
      ? isHe ? 'נשמר' : 'Saved'
      : isHe ? 'מסמך PDF מוכן להורדה' : 'PDF document ready';

  return (
    <div dir={isHe ? 'rtl' : 'ltr'} className="my-2">
      <div className="flex items-center gap-2.5 rounded-xl border border-black/10 bg-black/[0.03] p-2.5 dark:border-white/[0.12] dark:bg-white/[0.04]">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-rose-500/15 text-rose-500">
          <FileText className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div dir="auto" className="truncate text-[12.5px] font-semibold">
            {title}.pdf
          </div>
          <div className="text-[10.5px] text-ink-muted">{status}</div>
        </div>
        <button
          type="button"
          onClick={openPreview}
          disabled={streaming}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-black/10 text-ink-secondary transition hover:bg-black/5 hover:text-ink disabled:opacity-50 dark:border-white/[0.14] dark:hover:bg-white/10"
          title={isHe ? 'הצצה במסמך' : 'Preview document'}
        >
          <Eye className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={download}
          disabled={busy}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[11.5px] font-semibold text-white transition hover:bg-accent-hover disabled:opacity-50"
        >
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : state === 'saved' ? (
            <Check className="h-3.5 w-3.5" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          {isHe ? 'הורד' : 'Download'}
        </button>
      </div>
      {error && <div className="mt-1 text-[10.5px] text-rose-400">{error}</div>}
    </div>
  );
};
