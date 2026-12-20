import React from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Download, Loader2, RefreshCw, Sparkles, XCircle } from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { useUpdateStore } from '@/store/useUpdateStore';

/** Release notes are markdown; show them as clean plain text. */
const plainNotes = (md: string) =>
  md
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/^#{1,6}[ \t]*/gm, '')
    .replace(/^[ \t]*[-*][ \t]+/gm, '• ')
    .trim();

const fmtMb = (n: number) => `${(n / (1024 * 1024)).toFixed(1)} MB`;

/**
 * The single place where an update is offered, downloaded and installed.
 * Shown when a newer release is found (start-up check) or when the user presses "Check for updates".
 */
export const UpdateDialog: React.FC = () => {
  const language = useAppStore((s) => s.settings.language);
  const isStreaming = useAppStore((s) => s.isStreaming);
  const { status, info, progress, error, dialogOpen, install, dismiss, skipVersion } = useUpdateStore();
  const isHe = language === 'he';

  const busy = status === 'downloading' || status === 'installing';
  const showUpToDate = dialogOpen && status === 'uptodate';
  const showError = dialogOpen && status === 'error' && !info;
  const showOffer = dialogOpen && info && (status === 'available' || busy || status === 'error');
  if (!showOffer && !showUpToDate && !showError) return null;

  const pct =
    progress.total && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : null;

  const body = (() => {
    if (showUpToDate) {
      return (
        <div className="flex flex-col items-center gap-3 py-4 text-center">
          <CheckCircle2 className="h-9 w-9 text-emerald-400" />
          <div className="text-sm font-semibold">{isHe ? 'הגרסה שלך מעודכנת' : 'You are up to date'}</div>
          <button
            type="button"
            onClick={dismiss}
            className="mt-1 rounded-xl bg-accent px-5 py-2 text-xs font-semibold text-white hover:opacity-90"
          >
            {isHe ? 'סגור' : 'Close'}
          </button>
        </div>
      );
    }
    if (showError) {
      return (
        <div className="flex flex-col items-center gap-3 py-3 text-center">
          <XCircle className="h-9 w-9 text-rose-400" />
          <div className="text-sm font-semibold">
            {isHe ? 'לא הצלחנו לבדוק עדכונים' : 'Could not check for updates'}
          </div>
          <div className="max-w-full break-words text-[11px] text-slate-500 dark:text-slate-400">{error}</div>
          <button
            type="button"
            onClick={dismiss}
            className="mt-1 rounded-xl bg-slate-700 px-5 py-2 text-xs font-semibold text-white hover:bg-slate-600"
          >
            {isHe ? 'סגור' : 'Close'}
          </button>
        </div>
      );
    }
    if (!info) return null;
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-indigo-500/15 text-indigo-500 dark:text-indigo-300">
            <Sparkles className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold">
              {isHe ? 'גרסה חדשה זמינה' : 'A new version is available'}
            </div>
            <div dir="ltr" className="text-start text-[11px] text-slate-500 dark:text-slate-400">
              SunSync {info.currentVersion} → <span className="font-semibold text-indigo-500 dark:text-indigo-300">{info.version}</span>
            </div>
          </div>
        </div>

        {info.notes && !busy && (
          <div
            dir="auto"
            className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-xl border border-black/10 bg-slate-100 px-3 py-2.5 text-[11px] leading-relaxed text-slate-700 dark:border-white/10 dark:bg-black/20 dark:text-slate-300"
          >
            {plainNotes(info.notes)}
          </div>
        )}

        {!busy && (
          <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
            {info.mode === 'portable'
              ? isHe
                ? 'הקבצים בתיקיית התוכנה יוחלפו בגרסה החדשה. ההגדרות וההיסטוריה שלך נשארות כמו שהן.'
                : 'The files in the app folder will be replaced. Your settings and history stay exactly as they are.'
              : isHe
                ? 'הגרסה החדשה תותקן במקום הקיימת והתוכנה תיפתח מחדש. ההגדרות וההיסטוריה שלך נשארות כמו שהן.'
                : 'The new version installs over the current one and the app restarts. Your settings and history stay exactly as they are.'}
          </p>
        )}

        {busy && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300">
              <span className="inline-flex items-center gap-1.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500 dark:text-indigo-300" />
                {status === 'installing'
                  ? isHe
                    ? 'מתקין… התוכנה תיפתח מחדש בעוד רגע'
                    : 'Installing… the app will reopen in a moment'
                  : isHe
                    ? 'מוריד את העדכון…'
                    : 'Downloading the update…'}
              </span>
              {status === 'downloading' && (
                <span dir="ltr">
                  {pct !== null ? `${pct}%` : fmtMb(progress.downloaded)}
                </span>
              )}
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
              <div
                className={`h-full rounded-full bg-gradient-to-r from-indigo-400 to-violet-400 transition-all duration-200 ${
                  pct === null || status === 'installing' ? 'w-full animate-pulse' : ''
                }`}
                style={pct !== null && status === 'downloading' ? { width: `${pct}%` } : undefined}
              />
            </div>
          </div>
        )}

        {status === 'error' && error && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-600 dark:text-rose-300">
            {error}
          </div>
        )}

        {!busy && (
          <div className="space-y-2 pt-1">
            <button
              type="button"
              onClick={() => void install()}
              disabled={isStreaming}
              title={isStreaming ? (isHe ? 'ממתין לסיום התשובה הנוכחית' : 'Wait for the current answer to finish') : undefined}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {status === 'error' ? <RefreshCw className="h-4 w-4" /> : <Download className="h-4 w-4" />}
              {status === 'error' ? (isHe ? 'נסה שוב' : 'Try again') : isHe ? 'עדכן עכשיו' : 'Update now'}
            </button>
            {isStreaming && (
              <div className="text-center text-[10px] text-amber-600 dark:text-amber-300/80">
                {isHe ? 'ממתין לסיום התשובה הנוכחית כדי לא לקטוע אותה' : 'Waiting for the current answer so it is not cut off'}
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={dismiss}
                className="flex-1 rounded-xl border border-black/10 bg-slate-100 px-3 py-2 text-[11px] font-medium text-slate-700 hover:bg-slate-200 dark:border-white/10 dark:bg-white/5 dark:text-slate-200 dark:hover:bg-white/10"
              >
                {isHe ? 'אחר כך' : 'Later'}
              </button>
              <button
                type="button"
                onClick={skipVersion}
                className="flex-1 rounded-xl px-3 py-2 text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
              >
                {isHe ? 'דלג על גרסה זו' : 'Skip this version'}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  })();

  return createPortal(
    <div
      dir={isHe ? 'rtl' : 'ltr'}
      className="fixed inset-0 z-[210] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      onClick={() => {
        if (!busy) dismiss();
      }}
    >
      <div
        className="w-full max-w-[19rem] rounded-2xl border border-black/10 bg-white p-5 text-slate-900 shadow-2xl dark:border-white/15 dark:bg-[#12151f] dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {body}
      </div>
    </div>,
    document.body
  );
};
