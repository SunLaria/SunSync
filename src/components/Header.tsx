import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  ChevronDown,
  History,
  Minus,
  Monitor,
  Pin,
  PinOff,
  Plus,
  Settings,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import { STRINGS } from '@shared/i18n';
import type { ProviderId } from '@shared/types';
import { tauriApi } from '@/lib/tauri';
import { getEffectiveModels } from '@/services/ai/modelDiscovery';
import { PROVIDER_CATALOG } from '@/services/ai/types';
import { useAppStore } from '@/store/useAppStore';

interface HeaderProps {
  onClosePanel: () => void;
}

export const Header: React.FC<HeaderProps> = ({ onClosePanel }) => {
  const {
    settings,
    dynamicModels,
    configuredProviders,
    verifiedModels,
    unavailableModels,
    companionStatus,
    isPinned,
    togglePin,
    setHistoryOpen,
    openSettings,
    setProviderAndModel,
    startNewConversation,
    shouldOpenPcPanelNow,
  } = useAppStore();

  const isHe = settings.language === 'he';
  const t = STRINGS[settings.language].header;
  const [menuOpen, setMenuOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const activeProviderModels = getEffectiveModels(settings.activeProvider, dynamicModels);
  const currentModelLabel =
    activeProviderModels.find((m) => m.id === settings.activeModel)?.label ??
    settings.activeModel;

  const handleRegionCapture = () => {
    tauriApi.startRegionCapture().catch(console.error);
  };

  const handleFullCapture = () => {
    tauriApi.captureFullVirtualScreen(shouldOpenPcPanelNow()).catch(console.error);
  };

  const companionConnected = companionStatus.running && companionStatus.connectedClients > 0;

  return (
    <header
      data-tauri-drag-region
      className={`relative z-30 flex h-12 shrink-0 select-none items-center justify-between gap-1.5 border-b px-2.5 ${
        settings.uiStyle === 'classic'
          ? 'border-black/10 bg-[#f8fafc] dark:border-white/10 dark:bg-[#161923]'
          : 'border-black/[0.08] bg-black/[0.02] backdrop-blur-md dark:border-white/[0.08] dark:bg-white/[0.03]'
      }`}
    >
      {/* Start: History, New Chat, Provider/Model Pill */}
      <div data-tauri-drag-region className="flex h-full min-w-0 flex-1 items-center gap-0.5">
        <button
          type="button"
          onClick={() => setHistoryOpen(true)}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ink-secondary transition hover:bg-black/5 hover:text-ink dark:hover:bg-white/10"
          title={t.history}
        >
          <History className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={startNewConversation}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ink-secondary transition hover:bg-black/5 hover:text-ink dark:hover:bg-white/10"
          title={t.newChat}
        >
          <Plus className="h-4 w-4" />
        </button>

        {/* Unified Provider / Model Switcher Pill */}
        <div
          data-tauri-drag-region
          className="relative flex h-full min-w-0 flex-1 items-center"
          ref={dropdownRef}
        >
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className="flex max-w-full items-center gap-1 rounded-full border border-indigo-400/35 bg-indigo-500/[0.12] px-2 py-1 text-[11.5px] font-medium text-ink shadow-[0_0_14px_rgba(99,102,241,0.16)] transition hover:border-indigo-400/60 hover:bg-indigo-500/20"
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
            <span className="truncate">{currentModelLabel}</span>
            <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
          </button>

          {menuOpen && (
            <div
              className={`absolute start-0 top-10 z-50 w-64 overflow-hidden rounded-2xl border border-black/15 p-1.5 shadow-[0_20px_50px_rgba(0,0,0,0.55)] dark:border-white/[0.16] animate-pop-in ${
                settings.uiStyle === 'classic'
                  ? 'bg-[#f8fafc] dark:bg-[#161923]'
                  : 'bg-[#f8fafc]/95 backdrop-blur-2xl dark:bg-[#121624]/95'
              }`}
            >
              <div className="max-h-72 space-y-1.5 overflow-y-auto">
                {(() => {
                  // Only show providers that the user has actually configured!
                  const visibleProviders: ProviderId[] =
                    configuredProviders.length > 0
                      ? configuredProviders
                      : [settings.activeProvider];

                  return visibleProviders.map((pid) => {
                    const meta = PROVIDER_CATALOG[pid];
                    const isCurrentProvider = settings.activeProvider === pid;
                    const isConfigured = configuredProviders.includes(pid);
                    const verifiedSet = new Set(verifiedModels[pid] ?? []);
                    const unavailSet = new Set(unavailableModels[pid] ?? []);
                    const displayName =
                      pid === 'gemini_apikey' || pid === 'gemini_oauth'
                        ? 'Google Gemini'
                        : meta.name;

                    // Sort verified working models to the TOP, untested in middle, restricted/blocked at bottom
                    const rawModels = getEffectiveModels(pid, dynamicModels);
                    const sortedModels = [...rawModels].sort((a, b) => {
                      const rank = (id: string) =>
                        verifiedSet.has(id) ? 0 : unavailSet.has(id) ? 2 : 1;
                      return rank(a.id) - rank(b.id);
                    });

                    return (
                      <div key={pid} className="rounded-lg p-1">
                        <div className="flex items-center justify-between px-2 py-0.5 text-start text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
                          <span>{displayName}</span>
                          {!isConfigured && (
                            <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-medium normal-case text-amber-400">
                              {isHe ? 'לא מוגדר' : 'Not configured'}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 space-y-0.5">
                          {sortedModels.map((m) => {
                            const active = isCurrentProvider && settings.activeModel === m.id;
                            const isVerified = verifiedSet.has(m.id);
                            const isUnavail = unavailSet.has(m.id);
                            return (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() => {
                                  setProviderAndModel(pid, m.id);
                                  setMenuOpen(false);
                                }}
                                className={`flex w-full items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-start text-xs transition ${
                                  active
                                    ? 'bg-accent text-white'
                                    : isUnavail
                                      ? 'text-ink-muted opacity-60 hover:bg-black/5 hover:opacity-90 dark:hover:bg-white/10'
                                      : 'text-ink hover:bg-black/5 dark:hover:bg-white/10'
                                }`}
                              >
                                <span className="truncate">{m.label}</span>
                                {isVerified ? (
                                  <span
                                    className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                                      active
                                        ? 'bg-white/20 text-white'
                                        : 'bg-emerald-500/15 text-emerald-400'
                                    }`}
                                  >
                                    {isHe ? '✓ זמין' : '✓ Ready'}
                                  </span>
                                ) : isUnavail ? (
                                  <span
                                    className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] ${
                                      active
                                        ? 'bg-white/20 text-white'
                                        : 'bg-rose-500/15 text-rose-400'
                                    }`}
                                  >
                                    {isHe ? 'מוגבל' : 'Limited'}
                                  </span>
                                ) : (
                                  m.badge && (
                                    <span
                                      className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] ${
                                        active
                                          ? 'bg-white/20 text-white'
                                          : 'bg-accent-soft text-accent'
                                      }`}
                                    >
                                      {m.badge}
                                    </span>
                                  )
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
              <div className="mt-1 border-t border-black/10 pt-1 dark:border-white/10">
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    openSettings('providers');
                  }}
                  className="w-full rounded-lg px-2 py-1.5 text-center text-xs font-medium text-accent transition hover:bg-accent-soft"
                >
                  {t.providerSettingsLink}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* End: Capture, Companion Indicator, Pin, Settings, Minimize, Close */}
      <div data-tauri-drag-region className="flex h-full shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={handleRegionCapture}
          className="flex h-7 w-7 items-center justify-center rounded-lg text-accent transition hover:bg-accent-soft"
          title={t.captureRegion}
        >
          <Camera className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={handleFullCapture}
          className="hidden h-7 w-7 items-center justify-center rounded-lg text-ink-secondary transition hover:bg-black/5 hover:text-ink dark:hover:bg-white/10 sm:flex"
          title={t.captureFull}
        >
          <Monitor className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={() => openSettings('companion')}
          className={`relative flex h-7 items-center gap-1 rounded-full border px-2 text-[10.5px] font-semibold transition ${
            companionConnected
              ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-400 shadow-[0_0_12px_rgba(16,185,129,0.18)] hover:bg-emerald-500/25'
              : 'border-transparent px-1.5 text-ink-secondary hover:bg-black/5 hover:text-ink dark:hover:bg-white/10'
          }`}
          title={
            companionConnected
              ? t.companionConnected(companionStatus.connectedClients)
              : t.companionIdle
          }
        >
          <Smartphone className="h-3.5 w-3.5 shrink-0" />
          {companionConnected && (
            <>
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
              <span dir="ltr" className="text-[10px] tracking-wider">
                LIVE
              </span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={togglePin}
          className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
            isPinned
              ? 'bg-accent-soft text-accent'
              : 'text-ink-secondary hover:bg-black/5 hover:text-ink dark:hover:bg-white/10'
          }`}
          title={isPinned ? t.pinned : t.pin}
        >
          {isPinned ? <Pin className="h-3.5 w-3.5" /> : <PinOff className="h-3.5 w-3.5" />}
        </button>

        <button
          type="button"
          onClick={() => openSettings('providers')}
          className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-secondary transition hover:bg-black/5 hover:text-ink dark:hover:bg-white/10"
          title={t.settings}
        >
          <Settings className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={() => tauriApi.minimizeMainPanel().catch(() => {})}
          className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-secondary transition hover:bg-black/5 hover:text-ink dark:hover:bg-white/10"
          title={t.minimize}
        >
          <Minus className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={onClosePanel}
          className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-secondary transition hover:bg-rose-500/15 hover:text-rose-400"
          title={t.close}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </header>
  );
};
