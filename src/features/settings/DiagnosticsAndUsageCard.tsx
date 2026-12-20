import React, { useEffect, useState } from 'react';
import { Activity, CheckCircle2, Download, FileJson, ShieldCheck, Upload } from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { textToBase64 } from '@shared/imageActions';
import { isMac } from '@shared/platform';
import { tauriApi } from '@/lib/tauri';
import { loadUsageEntries, summarizeUsage, type UsageSummary } from '@/services/ai/usageTracker';

interface DiagnosticsAndUsageCardProps {
  isHe: boolean;
}

/** Asks where to save; resolves to false when the user cancels. */
async function saveJsonFile(filename: string, content: string): Promise<boolean> {
  return Boolean(await tauriApi.saveFile(textToBase64(content), filename));
}

export const DiagnosticsAndUsageCard: React.FC<DiagnosticsAndUsageCardProps> = ({ isHe }) => {
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [dbOk, setDbOk] = useState<boolean | null>(null);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const importInputRef = React.useRef<HTMLInputElement>(null);
  const refreshConversations = useAppStore((st) => st.refreshConversations);

  useEffect(() => {
    loadUsageEntries()
      .then((entries) => setUsage(summarizeUsage(entries)))
      .catch(() => {});
    tauriApi
      .dbCheckIntegrity()
      .then(setDbOk)
      .catch(() => setDbOk(null));
  }, []);

  const handleExportDiagnostics = async () => {
    try {
      const diag = await tauriApi.diagnosticsExport();
      const saved = await saveJsonFile(
        `sunsync-diagnostics-${new Date().toISOString().slice(0, 10)}.json`,
        JSON.stringify(diag, null, 2)
      );
      if (!saved) return;
      setExportMsg(
        isHe
          ? 'קובץ האבחון יוצא (ללא מפתחות, טוקנים, צילומי מסך או תוכן שיחות).'
          : 'Redacted diagnostics exported (no keys, tokens, screenshots, or chats).'
      );
      setTimeout(() => setExportMsg(null), 4000);
    } catch {
      // ignore
    }
  };

  const [selftest, setSelftest] = useState<string[] | null>(null);
  const [selftestRunning, setSelftestRunning] = useState(false);
  const handleSelftest = async () => {
    setSelftestRunning(true);
    try {
      setSelftest(await tauriApi.runPlatformSelftest(true));
    } catch (e) {
      setSelftest([`FAIL self-test: ${String(e)}`]);
    } finally {
      setSelftestRunning(false);
    }
  };

  const handleImportConversations = async (file: File | undefined) => {
    if (!file) return;
    try {
      const summary = await tauriApi.dbImportConversations(await file.text());
      await refreshConversations();
      setExportMsg(
        isHe
          ? `יובאו ${summary.conversations} שיחות (${summary.messages} הודעות)${
              summary.skippedConversations ? `, ${summary.skippedConversations} כבר קיימות ודולגו` : ''
            }.`
          : `Imported ${summary.conversations} chats (${summary.messages} messages)${
              summary.skippedConversations ? `, ${summary.skippedConversations} already existed and were skipped` : ''
            }.`
      );
    } catch (e) {
      setExportMsg(
        isHe
          ? `הייבוא נכשל: ${e instanceof Error ? e.message : String(e)}`
          : `Import failed: ${e instanceof Error ? e.message : String(e)}`
      );
    } finally {
      if (importInputRef.current) importInputRef.current.value = '';
      setTimeout(() => setExportMsg(null), 6000);
    }
  };

  const handleExportConversations = async () => {
    try {
      const json = await tauriApi.dbExportConversations();
      const saved = await saveJsonFile(
        `sunsync-chats-backup-${new Date().toISOString().slice(0, 10)}.json`,
        json
      );
      if (!saved) return;
      setExportMsg(
        isHe ? 'גיבוי כל השיחות יוצא בהצלחה לקובץ JSON.' : 'Conversation backup exported to JSON.'
      );
      setTimeout(() => setExportMsg(null), 4000);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-3 rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold text-ink">
          <Activity className="h-4 w-4 text-accent" />
          <span>{isHe ? 'שימוש מקומי, גיבוי ואבחון' : 'Local Usage, Backup & Diagnostics'}</span>
        </div>
        {dbOk !== null && (
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
              dbOk
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'bg-rose-500/15 text-rose-400'
            }`}
          >
            <CheckCircle2 className="h-3 w-3" />
            <span>{dbOk ? (isHe ? 'DB תקין' : 'DB Healthy') : isHe ? 'שגיאת DB' : 'DB Issue'}</span>
          </span>
        )}
      </div>

      {usage && (
        <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-surface p-2.5 text-center">
          <div>
            <div className="text-[10px] text-ink-muted">{isHe ? 'בקשות היום' : 'Today'}</div>
            <div className="text-sm font-bold text-ink">{usage.todayRequests}</div>
          </div>
          <div>
            <div className="text-[10px] text-ink-muted">{isHe ? 'החודש' : 'This Month'}</div>
            <div className="text-sm font-bold text-ink">{usage.monthRequests}</div>
          </div>
          <div>
            <div className="text-[10px] text-ink-muted">{isHe ? 'עלות משוערת' : 'Est. Cost'}</div>
            <div dir="ltr" className="text-sm font-bold text-ink">
              ${usage.monthEstimatedCostUsd.toFixed(3)}
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={handleExportConversations}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-black/10 bg-surface px-2.5 py-2 text-[11px] font-medium text-ink transition hover:border-accent hover:text-accent dark:border-white/10"
        >
          <FileJson className="h-3.5 w-3.5" />
          <span>{isHe ? 'גיבוי שיחות (JSON)' : 'Export Chats (JSON)'}</span>
        </button>
        <button
          type="button"
          onClick={() => importInputRef.current?.click()}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-black/10 bg-surface px-2.5 py-2 text-[11px] font-medium text-ink transition hover:border-accent hover:text-accent dark:border-white/10"
        >
          <Upload className="h-3.5 w-3.5" />
          <span>{isHe ? 'ייבוא שיחות (JSON)' : 'Import Chats (JSON)'}</span>
        </button>
        <input
          ref={importInputRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => void handleImportConversations(e.target.files?.[0])}
        />
        <button
          type="button"
          onClick={handleExportDiagnostics}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-black/10 bg-surface px-2.5 py-2 text-[11px] font-medium text-ink transition hover:border-accent hover:text-accent dark:border-white/10"
        >
          <Download className="h-3.5 w-3.5" />
          <span>{isHe ? 'ייצוא אבחון מסונן' : 'Export Diagnostics'}</span>
        </button>
      </div>

      {isMac && (
        <div className="space-y-1.5 rounded-xl border border-black/10 bg-surface p-2.5 dark:border-white/10">
          <button
            type="button"
            onClick={handleSelftest}
            disabled={selftestRunning}
            className="w-full rounded-lg border border-black/10 px-2.5 py-1.5 text-[11px] font-medium text-ink transition hover:border-accent hover:text-accent disabled:opacity-60 dark:border-white/10"
          >
            {selftestRunning
              ? isHe
                ? 'בודק…'
                : 'Running…'
              : isHe
                ? 'בדיקת מערכת ל-Mac (נרשמת ליומן האבחון)'
                : 'Run Mac self-test (saved to diagnostics log)'}
          </button>
          {selftest && (
            <pre dir="ltr" className="max-h-40 overflow-auto whitespace-pre-wrap text-[10px] leading-snug text-ink-secondary">
              {selftest.join('\n')}
            </pre>
          )}
        </div>
      )}

      <div className="flex items-center gap-1.5 text-[10.5px] text-ink-muted">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
        <span>
          {isHe
            ? '100% מקומי — ללא טלמטריה חיצונית. הערכות העלות משוערות בלבד.'
            : '100% local — zero external telemetry. Cost figures are local estimates only.'}
        </span>
      </div>

      {exportMsg && (
        <div className="rounded-lg bg-emerald-500/15 px-2.5 py-1.5 text-[11px] text-emerald-400">
          {exportMsg}
        </div>
      )}
    </div>
  );
};
