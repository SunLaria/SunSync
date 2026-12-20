import React, { useEffect, useState } from 'react';
import { AlertTriangle, Coins, RotateCcw, ShieldAlert } from 'lucide-react';
import type { ProviderId } from '@shared/types';
import {
  clearUsageEntries,
  evaluateBudgetStatus,
  loadUsageEntries,
  summarizeUsage,
  type UsageSummary,
} from '@/services/ai/usageTracker';
import { useAppStore } from '@/store/useAppStore';

interface TokenBudgetCardProps {
  selectedProvider: ProviderId;
  isHe: boolean;
}

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export const TokenBudgetCard: React.FC<TokenBudgetCardProps> = ({ selectedProvider, isHe }) => {
  const { settings, updateSettings } = useAppStore();
  const [providerUsage, setProviderUsage] = useState<UsageSummary | null>(null);
  const [totalUsage, setTotalUsage] = useState<UsageSummary | null>(null);
  const [capDraft, setCapDraft] = useState(String(settings.monthlyBudgetUsd));
  const [confirmReset, setConfirmReset] = useState(false);

  const isLocal = selectedProvider === 'ollama' || selectedProvider === 'lmstudio' || selectedProvider === 'claude_cli' || selectedProvider === 'codex_cli' || selectedProvider === 'gemini_cli';

  const refreshUsage = async () => {
    const entries = await loadUsageEntries();
    const filter: ProviderId[] =
      selectedProvider === 'gemini_apikey' || selectedProvider === 'gemini_oauth'
        ? ['gemini_apikey', 'gemini_oauth']
        : [selectedProvider];
    setProviderUsage(summarizeUsage(entries, Date.now(), filter));
    setTotalUsage(summarizeUsage(entries));
  };

  useEffect(() => {
    void refreshUsage();
  }, [selectedProvider]);

  useEffect(() => {
    setCapDraft(String(settings.monthlyBudgetUsd));
  }, [settings.monthlyBudgetUsd]);

  const budget = totalUsage ? evaluateBudgetStatus(totalUsage, settings) : null;
  const pctBar = budget ? Math.min(100, budget.percentUsed) : 0;

  const commitCapDraft = () => {
    const num = Number(capDraft);
    if (!Number.isFinite(num) || num <= 0) {
      setCapDraft(String(settings.monthlyBudgetUsd));
      return;
    }
    const clamped = Math.max(0.5, Math.min(10000, Math.round(num * 100) / 100));
    setCapDraft(String(clamped));
    if (clamped !== settings.monthlyBudgetUsd) {
      void updateSettings({ monthlyBudgetUsd: clamped });
    }
  };

  const handleResetCounter = async () => {
    if (!confirmReset) {
      setConfirmReset(true);
      window.setTimeout(() => setConfirmReset(false), 3500);
      return;
    }
    await clearUsageEntries();
    setConfirmReset(false);
    await refreshUsage();
  };

  const barColor = budget?.isExceeded
    ? 'bg-rose-500'
    : budget?.isWarning
      ? 'bg-amber-400'
      : 'bg-emerald-400';

  return (
    <div className="space-y-3 rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold text-ink">
          <Coins className="h-4 w-4 text-amber-400" />
          <span>{isHe ? 'סטטוס טוקנים ותקרת הוצאה ($)' : 'Token Usage & Spending Cap ($)'}</span>
        </div>
        <button
          type="button"
          onClick={handleResetCounter}
          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10px] font-medium transition ${
            confirmReset
              ? 'border-rose-400/50 bg-rose-500/15 text-rose-400'
              : 'border-black/10 bg-surface text-ink-secondary hover:border-accent hover:text-ink dark:border-white/10'
          }`}
          title={isHe ? 'אפס מונה שימוש מקומי' : 'Reset local usage counter'}
        >
          <RotateCcw className="h-3 w-3" />
          <span>
            {confirmReset
              ? isHe ? 'לחץ שוב לאיפוס' : 'Click again'
              : isHe ? 'אפס מונה' : 'Reset'}
          </span>
        </button>
      </div>

      {providerUsage && (
        <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-surface p-2.5 text-center">
          <div>
            <div className="text-[10px] text-ink-muted">{isHe ? 'טוקנים היום' : 'Today Tokens'}</div>
            <div dir="ltr" className="text-xs font-bold text-ink">
              {formatCompactTokens(providerUsage.todayInputTokens + providerUsage.todayOutputTokens)}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-ink-muted">{isHe ? 'טוקנים החודש' : 'Month Tokens'}</div>
            <div dir="ltr" className="text-xs font-bold text-ink">
              {formatCompactTokens(providerUsage.monthInputTokens + providerUsage.monthOutputTokens)}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-ink-muted">{isHe ? 'הוצאה החודש' : 'Month Spend'}</div>
            <div dir="ltr" className="text-xs font-bold text-ink">
              {isLocal ? '$0.00' : `$${providerUsage.monthEstimatedCostUsd.toFixed(3)}`}
            </div>
          </div>
        </div>
      )}

      {!isLocal && (
        <div className="space-y-2.5 rounded-xl border border-black/10 bg-surface/70 p-2.5 dark:border-white/10">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="font-medium text-ink">
                {isHe ? 'תקרת הוצאה חודשית מקומית' : 'Local monthly spending cap'}
              </div>
              <div className="text-[10.5px] text-ink-muted">
                {isHe
                  ? 'שכבת הגנה מקומית באפליקציה בנוסף להגדרת Google Studio / הספק.'
                  : 'In-app safety cap on top of your provider dashboard limits.'}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.budgetCapEnabled}
              dir="ltr"
              onClick={() => updateSettings({ budgetCapEnabled: !settings.budgetCapEnabled })}
              className={`relative inline-flex h-5 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                settings.budgetCapEnabled
                  ? 'bg-gradient-to-r from-indigo-500 to-violet-500'
                  : 'bg-black/20 dark:bg-white/15'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                  settings.budgetCapEnabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          {settings.budgetCapEnabled && budget && (
            <>
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-ink-secondary">
                    {isHe ? 'נוצל החודש (סה״כ):' : 'Used this month (total):'}
                  </span>
                  <span dir="ltr" className="font-mono font-semibold text-ink">
                    ${budget.spentUsd.toFixed(3)} / ${budget.capUsd.toFixed(2)} ({budget.percentUsed.toFixed(0)}%)
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                    style={{ width: `${pctBar}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[10.5px] text-ink-muted">
                  <span>
                    {isHe ? 'יתרה זמינה:' : 'Remaining:'}{' '}
                    <strong dir="ltr" className="text-ink">
                      ${budget.remainingUsd.toFixed(3)}
                    </strong>
                  </span>
                  {providerUsage && providerUsage.measuredCount > 0 && (
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] text-emerald-400">
                      {isHe ? 'מדידת API אמיתית' : 'API-measured tokens'}
                    </span>
                  )}
                </div>
              </div>
              {budget.isExceeded && (
                <div className="flex items-center gap-1.5 rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-[11px] text-rose-400">
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {isHe
                      ? 'הגעת ל-100% מתקרת התקציב החודשית!'
                      : 'Reached 100% of your monthly spending cap!'}
                  </span>
                </div>
              )}

              {!budget.isExceeded && budget.isWarning && (
                <div className="flex items-center gap-1.5 rounded-lg bg-amber-500/15 px-2.5 py-1.5 text-[11px] text-amber-400">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {isHe
                      ? `התראה: ניצלת מעל ${settings.budgetWarnPercent}% מהתקרה החודשית.`
                      : `Warning: Over ${settings.budgetWarnPercent}% of your monthly cap used.`}
                  </span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div className="flex items-center gap-1.5">
                  <label className="text-[11px] text-ink-secondary">
                    {isHe ? 'תקרה ($):' : 'Cap (USD):'}
                  </label>
                  <input
                    type="number"
                    dir="ltr"
                    min="0.5"
                    step="1"
                    value={capDraft}
                    onChange={(e) => setCapDraft(e.target.value)}
                    onBlur={commitCapDraft}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitCapDraft();
                    }}
                    className="w-20 rounded-lg border border-black/15 bg-surface px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none dark:border-white/15"
                  />
                </div>
                <div dir="ltr" className="flex items-center gap-1">
                  {[5, 10, 20, 50].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => updateSettings({ monthlyBudgetUsd: preset })}
                      className={`rounded-lg border px-2 py-0.5 font-mono text-[10.5px] transition ${
                        settings.monthlyBudgetUsd === preset
                          ? 'border-accent bg-accent-soft font-semibold text-accent'
                          : 'border-black/10 bg-surface text-ink-secondary hover:border-accent/50 dark:border-white/10'
                      }`}
                    >
                      ${preset}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-black/10 pt-2 dark:border-white/10">
                <div className="text-[11px] text-ink-secondary">
                  {isHe
                    ? 'חסום בקשות בתשלום אוטומטית בהגעה ל-100% (Hard Stop)'
                    : 'Auto-block paid requests at 100% (Hard Stop)'}
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.budgetHardStop}
                  dir="ltr"
                  onClick={() => updateSettings({ budgetHardStop: !settings.budgetHardStop })}
                  className={`relative inline-flex h-5 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                    settings.budgetHardStop ? 'bg-rose-500' : 'bg-black/20 dark:bg-white/15'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                      settings.budgetHardStop ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
