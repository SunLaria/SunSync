import React, { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, RefreshCw, ShieldCheck, Smartphone, Trash2, Wifi } from 'lucide-react';
import { copyTextToClipboard } from '@shared/clipboard';
import type { CompanionSessionRecord, CompanionStatus } from '@shared/types';
import { tauriApi } from '@/lib/tauri';

interface CompanionSecurityCardProps {
  companionStatus: CompanionStatus;
  onStatusUpdated: (status: CompanionStatus) => void;
  isHe: boolean;
  copyLabel: string;
  copiedLabel: string;
  qrHint: string;
}

export const CompanionSecurityCard: React.FC<CompanionSecurityCardProps> = ({
  companionStatus,
  onStatusUpdated,
  isHe,
  copyLabel,
  copiedLabel,
  qrHint,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedBackup, setCopiedBackup] = useState(false);
  const [sessions, setSessions] = useState<CompanionSessionRecord[]>([]);

  const loadSessions = useCallback(async () => {
    try {
      const list = await tauriApi.companionListSessions();
      setSessions(list);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!companionStatus.running) {
      setQrDataUrl('');
      return;
    }
    const targetUrl = companionStatus.pairingUrl || companionStatus.url;
    if (!targetUrl) return;
    QRCode.toDataURL(targetUrl, {
      width: 196,
      margin: 1,
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [companionStatus.running, companionStatus.pairingUrl, companionStatus.url]);

  useEffect(() => {
    if (companionStatus.running) {
      void loadSessions();
    }
  }, [companionStatus.running, companionStatus.pairedDevicesCount, loadSessions]);

  const handleRefreshQrAndNetwork = async () => {
    setRefreshing(true);
    try {
      const fresh = await tauriApi.companionRefreshNetwork();
      onStatusUpdated(fresh);
      await loadSessions();
    } catch {
      // ignore
    } finally {
      setTimeout(() => setRefreshing(false), 350);
    }
  };

  const handleCopyUrl = () => {
    void copyTextToClipboard(companionStatus.pairingUrl || companionStatus.url).then(() => {
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
    });
  };

  const handleRevokeSession = async (id: string) => {
    await tauriApi.companionRevokeSession(id).catch(() => {});
    await loadSessions();
  };

  const handleRevokeAll = async () => {
    await tauriApi.companionRevokeAllSessions().catch(() => {});
    await loadSessions();
  };

  if (!companionStatus.running) return null;

  return (
    <div className="mt-3 space-y-3">
      <div className="flex flex-col items-center gap-2.5 rounded-xl bg-surface p-3">
        <div className="flex w-full items-center justify-between gap-2 text-[10.5px]">
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-400">
            <Wifi className="h-3 w-3" />
            <span>{isHe ? 'סנכרון Wi-Fi אוטומטי' : 'Auto Wi-Fi Sync'}</span>
          </span>
          <button
            type="button"
            disabled={refreshing}
            onClick={handleRefreshQrAndNetwork}
            className="inline-flex items-center gap-1 rounded-lg border border-black/10 bg-surface-elevated px-2.5 py-1 text-[11px] font-medium text-ink transition hover:border-accent hover:text-accent disabled:opacity-50 dark:border-white/10"
            title={
              isHe
                ? 'זהה כתובת Wi-Fi מחדש ורענן קוד QR חד-פעמי'
                : 'Re-detect Wi-Fi IP and mint a fresh single-use QR code'
            }
          >
            <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{isHe ? 'רענן QR ורשת' : 'Refresh QR'}</span>
          </button>
        </div>

        {qrDataUrl ? (
          <img
            src={qrDataUrl}
            alt="Companion Pairing QR"
            className="h-36 w-36 rounded-xl bg-white p-1.5 shadow"
          />
        ) : (
          <div className="flex h-36 w-36 items-center justify-center rounded-xl border border-white/10 bg-surface-elevated text-[11px] text-ink-muted">
            {isHe ? 'מייצר QR...' : 'Generating QR...'}
          </div>
        )}

        {companionStatus.pairingCode && (
          <div className="flex w-full items-center justify-between gap-2 rounded-xl border border-indigo-400/25 bg-indigo-500/10 px-3 py-2">
            <div className="min-w-0">
              <div className="text-[10px] font-medium text-indigo-300">
                {isHe ? 'קוד צימוד חד-פעמי (לחיבור ידני / אייפון)' : 'One-time pairing code (manual / iOS PWA)'}
              </div>
              <div dir="ltr" className="font-mono text-base font-bold tracking-[0.22em] text-ink">
                {companionStatus.pairingCode.length === 6
                  ? `${companionStatus.pairingCode.slice(0, 3)} ${companionStatus.pairingCode.slice(3)}`
                  : companionStatus.pairingCode}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void copyTextToClipboard(companionStatus.pairingCode || '')}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-500/20 px-2.5 py-1.5 text-[11px] font-medium text-indigo-200 transition hover:bg-indigo-500 hover:text-white"
            >
              <Copy className="h-3 w-3" />
              <span>{copyLabel}</span>
            </button>
          </div>
        )}

        {(() => {
          const mainUrl = companionStatus.localUrl || companionStatus.url;
          return (
            <div className="flex w-full flex-col gap-1">
              <div className="flex w-full items-center justify-between gap-2 rounded-xl border border-black/10 bg-surface-elevated px-2.5 py-1.5 dark:border-white/10">
                <code dir="ltr" className="truncate font-mono text-[11px] text-accent">
                  {mainUrl}
                </code>
                <button
                  type="button"
                  onClick={handleCopyUrl}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-accent-soft px-2 py-1 text-[11px] font-medium text-accent hover:bg-accent hover:text-white"
                >
                  {copiedUrl ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  <span>{copiedUrl ? copiedLabel : copyLabel}</span>
                </button>
              </div>
              {companionStatus.localUrl && (
                <>
                  <p className="text-center text-[10.5px] text-ink-muted">
                    {isHe
                      ? 'כתובת קבועה לפי שם המחשב — לא משתנה בין רשתות, והטלפון נשאר מחובר גם ברשת אחרת.'
                      : 'Fixed address by computer name: it does not change between networks, so the phone stays connected on other networks.'}
                  </p>
                  <details className="text-center text-[10.5px] text-ink-muted">
                    <summary className="cursor-pointer">
                      {isHe ? 'לא נפתח? כתובת חלופית' : "Doesn't open? Backup address"}
                    </summary>
                    <div className="mt-1.5 flex w-full items-center justify-between gap-2 rounded-xl border border-black/10 bg-surface-elevated px-2.5 py-1.5 text-start dark:border-white/10">
                      <code dir="ltr" className="truncate font-mono text-[11px] text-accent">
                        {companionStatus.url}
                      </code>
                      <button
                        type="button"
                        onClick={() => {
                          void copyTextToClipboard(companionStatus.url);
                          setCopiedBackup(true);
                          setTimeout(() => setCopiedBackup(false), 1800);
                        }}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-accent-soft px-2 py-1 text-[11px] font-medium text-accent hover:bg-accent hover:text-white"
                      >
                        {copiedBackup ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        <span>{copiedBackup ? copiedLabel : copyLabel}</span>
                      </button>
                    </div>
                  </details>
                </>
              )}
            </div>
          );
        })()}

        <div className="flex items-center gap-1.5 text-center text-[10.5px] text-ink-secondary">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span>
            {isHe
              ? 'קוד ה-QR חד-פעמי ותקף ל-5 דקות — מתחלף אוטומטית בכל סריקה או שינוי רשת.'
              : 'Single-use QR valid for 5 min — rotates automatically on scan or Wi-Fi switch.'}
          </span>
        </div>
        <p className="text-center text-[10.5px] text-ink-muted">{qrHint}</p>
      </div>

      {/* Paired Devices Management */}
      <div className="space-y-2 rounded-xl border border-black/10 bg-surface p-3 dark:border-white/10">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-ink">
            <Smartphone className="h-3.5 w-3.5 text-accent" />
            <span>
              {isHe
                ? `מכשירים מצומדים (${sessions.length})`
                : `Paired Devices (${sessions.length})`}
            </span>
          </div>
          {sessions.length > 0 && (
            <button
              type="button"
              onClick={handleRevokeAll}
              className="rounded-lg bg-rose-500/15 px-2 py-0.5 text-[10.5px] font-medium text-rose-400 transition hover:bg-rose-500 hover:text-white"
            >
              {isHe ? 'נתק את כולם' : 'Revoke all'}
            </button>
          )}
        </div>

        {sessions.length === 0 ? (
          <div className="text-[11px] text-ink-muted">
            {isHe
              ? 'אין מכשירים מצומדים כרגע. סרוק את קוד ה-QR למעלה מהטלפון כדי לצמד.'
              : 'No paired devices yet. Scan the QR code above from your phone to pair.'}
          </div>
        ) : (
          <div className="space-y-1.5">
            {sessions.map((sess) => (
              <div
                key={sess.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-black/8 bg-surface-elevated px-2.5 py-1.5 dark:border-white/8"
              >
                <div className="min-w-0">
                  <div className="truncate text-[11.5px] font-medium text-ink">
                    {sess.deviceLabel}
                  </div>
                  <div className="text-[10px] text-ink-muted">
                    {isHe ? 'פעילות אחרונה: ' : 'Last active: '}
                    {new Date(sess.lastSeenAt).toLocaleTimeString(isHe ? 'he-IL' : 'en-US', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleRevokeSession(sess.id)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-rose-500/15 px-2 py-1 text-[10.5px] font-medium text-rose-400 transition hover:bg-rose-500 hover:text-white"
                  title={isHe ? 'בטל גישה למכשיר זה' : 'Revoke device access'}
                >
                  <Trash2 className="h-3 w-3" />
                  <span>{isHe ? 'נתק' : 'Revoke'}</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
