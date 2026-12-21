import React, { Suspense, useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, Image as ImageIcon, X } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { copyImageDataUrlToClipboard, saveImageDataUrl } from '@shared/imageActions';
import { copyTextToClipboard } from '@shared/clipboard';
import { usePenWindowDrag } from '@shared/usePenWindowDrag';
import { isRtlDocument } from '@shared/pdfUtils';

interface ViewerPayload {
  src: string;
  title?: string | null;
  theme?: 'dark' | 'light';
  document?: string | null;
}

// Loaded only for document windows, so picture windows stay light
const DocumentBody = React.lazy(() =>
  import('../print/DocumentBody').then((m) => ({ default: m.DocumentBody }))
);

// Asked once per window, even though React mounts effects twice in development
let readyRequest: Promise<ViewerPayload> | null = null;

type AnimState = 'hidden' | 'opening' | 'idle' | 'closing';

// Same classes and timings as the chat panel (App.tsx) so both move as one
const ANIM_CLASS: Record<AnimState, string> = {
  hidden: 'opacity-0 -translate-y-2.5 scale-[0.985] pointer-events-none',
  opening: 'animate-panel-in will-change-transform',
  idle: '',
  closing: 'animate-panel-out pointer-events-none will-change-transform',
};

export const ImageViewerWindow: React.FC = () => {
  const [src, setSrc] = useState('');
  const [title, setTitle] = useState('Image');
  const [doc, setDoc] = useState<string | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [copied, setCopied] = useState(false);
  const [anim, setAnim] = useState<AnimState>('hidden');
  const hasImageRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (anim !== 'opening') return;
    const t = window.setTimeout(() => setAnim('idle'), 130);
    return () => window.clearTimeout(t);
  }, [anim]);

  useEffect(() => {
    const cancelClose = () => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    };
    const subs = [
      listen('panel-animate-open', () => {
        cancelClose();
        if (!hasImageRef.current) return;
        setAnim((prev) => (prev === 'hidden' || prev === 'closing' ? 'opening' : prev));
      }),
      listen('panel-closing', () => setAnim((prev) => (prev === 'hidden' ? prev : 'closing'))),
      listen('panel-hidden', () => setAnim('hidden')),
    ];
    let mounted = true;
    readyRequest ??= invoke<ViewerPayload>('viewer_ready');
    readyRequest
      .then((image) => {
        if (!mounted) return;
        hasImageRef.current = true;
        setSrc(image.src);
        setDoc(image.document ?? null);
        if (image.title) setTitle(image.title);
        if (image.theme) {
          setTheme(image.theme);
          document.documentElement.classList.toggle('dark', image.theme === 'dark');
        }
        setAnim('opening');
      })
      .catch(console.error);

    return () => {
      mounted = false;
      cancelClose();
      subs.forEach((s) => s.then((off) => off()).catch(() => {}));
    };
  }, []);

  const reportPointer = (inside: boolean) => {
    emit('viewer-pointer', inside).catch(() => {});
  };

  const handleClose = () => {
    setAnim('closing');
    reportPointer(false);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      hasImageRef.current = false;
      setAnim('hidden');
      // Let the transparent frame reach the screen before the window is hidden
      window.setTimeout(() => invoke('close_image_viewer').catch(() => {}), 32);
    }, 115);
  };

  const handleCopy = async () => {
    const copiedOk = doc ? await copyTextToClipboard(doc) : await copyImageDataUrlToClipboard(src);
    if (copiedOk) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  };

  const handleSave = () => {
    if (doc) {
      invoke('export_pdf', { markdown: doc, title, rtl: isRtlDocument(doc) }).catch(console.error);
      return;
    }
    const ext = src.startsWith('data:image/svg+xml')
      ? 'svg'
      : src.startsWith('data:image/jpeg')
        ? 'jpg'
        : 'png';
    void saveImageDataUrl(src, `sunsync-pinned.${ext}`);
  };

  usePenWindowDrag(() => invoke('start_resize_viewer', { direction: 'move' }));

  const beginResize =
    (dir: 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw') =>
    (e: React.PointerEvent) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      e.stopPropagation();
      invoke('start_resize_viewer', { direction: dir }).catch(() => {});
    };

  const buttonClass =
    'flex h-6 w-6 items-center justify-center rounded-md transition hover:bg-black/10 dark:hover:bg-white/10';

  return (
    <div
      dir="ltr"
      className="relative h-screen w-screen overflow-hidden"
      onPointerDownCapture={() => invoke('raise_panel').catch(() => {})}
      onPointerEnter={() => reportPointer(true)}
      onPointerLeave={() => reportPointer(false)}
    >
      <div
        className={`flex h-full w-full flex-col overflow-hidden rounded-[16px] border shadow-xl ${
          theme === 'dark'
            ? 'border-white/15 bg-[#0f121a]/95 text-slate-100'
            : 'border-black/15 bg-white/95 text-slate-900'
        } ${ANIM_CLASS[anim]}`}
      >
        <div
          data-tauri-drag-region
          className={`flex h-9 shrink-0 cursor-move select-none items-center justify-between gap-2 border-b px-2.5 ${
            theme === 'dark' ? 'border-white/10 bg-white/[0.03]' : 'border-black/10 bg-black/[0.02]'
          }`}
        >
          <div
            data-tauri-drag-region
            className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px] font-medium opacity-80 [&>*]:pointer-events-none"
          >
            <ImageIcon className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
            <span className="truncate">{title}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button type="button" onClick={handleCopy} className={buttonClass} title="Copy">
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
            <button type="button" onClick={handleSave} className={buttonClass} title={doc ? 'Download PDF' : 'Save as…'}>
              <Download className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={handleClose}
              className="flex h-6 w-6 items-center justify-center rounded-md transition hover:bg-rose-500/20 hover:text-rose-400"
              title="Close"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 items-center justify-center p-2">
          {doc ? (
            <div
              dir={isRtlDocument(doc) ? 'rtl' : 'ltr'}
              className="doc-page h-full w-full select-text overflow-auto rounded-md px-5 py-6 text-[12.5px]"
            >
              <Suspense fallback={null}>
                <DocumentBody markdown={doc} />
              </Suspense>
            </div>
          ) : src ? (
            <img
              src={src}
              alt={title}
              draggable={false}
              className="h-full w-full select-none object-contain"
            />
          ) : (
            <div className="text-xs opacity-50">No image</div>
          )}
        </div>
      </div>

      <div className="pointer-events-none fixed inset-0 z-50">
        <div onPointerDown={beginResize('n')} className="pointer-events-auto absolute left-3 right-3 top-0 h-[5px] cursor-ns-resize" />
        <div onPointerDown={beginResize('s')} className="pointer-events-auto absolute bottom-0 left-3 right-3 h-[6px] cursor-ns-resize" />
        <div onPointerDown={beginResize('w')} className="pointer-events-auto absolute bottom-3 left-0 top-3 w-[6px] cursor-ew-resize" />
        <div onPointerDown={beginResize('e')} className="pointer-events-auto absolute bottom-3 right-0 top-3 w-[6px] cursor-ew-resize" />
        <div onPointerDown={beginResize('nw')} className="pointer-events-auto absolute left-0 top-0 h-3.5 w-3.5 cursor-nwse-resize" />
        <div onPointerDown={beginResize('ne')} className="pointer-events-auto absolute right-0 top-0 h-3.5 w-3.5 cursor-nesw-resize" />
        <div onPointerDown={beginResize('sw')} className="pointer-events-auto absolute bottom-0 left-0 h-3.5 w-3.5 cursor-nesw-resize" />
        <div onPointerDown={beginResize('se')} className="pointer-events-auto absolute bottom-0 right-0 h-3.5 w-3.5 cursor-nwse-resize" />
      </div>
    </div>
  );
};
