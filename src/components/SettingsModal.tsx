import { isMac } from '@shared/platform';
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CliCommands } from './CliCommands';
import {
  ArrowLeft,
  ArrowRight,
  Brain,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  KeyRound,
  Layers,
  Loader2,
  LogOut,
  Monitor,
  PenTool,
  Plus,
  RefreshCw,
  Shield,
  Sliders,
  Smartphone,
  Sparkles,
  Trash2,
  Wifi,
  XCircle,
  Zap,
} from 'lucide-react';
import { STRINGS } from '@shared/i18n';
import { copyTextToClipboard } from '@shared/clipboard';
import type {
  CaptureQuality,
  ChatFontFamily,
  PenHardwareInfo,
  ProviderId,
  QuickActionItem,
  ThinkingLevel,
} from '@shared/types';
import { CompanionSecurityCard } from '@/features/settings/CompanionSecurityCard';
import { DiagnosticsAndUsageCard } from '@/features/settings/DiagnosticsAndUsageCard';
import { TokenBudgetCard } from '@/features/settings/TokenBudgetCard';
import { tauriApi } from '@/lib/tauri';
import { getEffectiveModels } from '@/services/ai/modelDiscovery';
import { findBestWorkingModel } from '@/services/ai/registry';
import { modelSupportsThinking, PROVIDER_CATALOG } from '@/services/ai/types';
import { useAppStore } from '@/store/useAppStore';
import { useUpdateStore } from '@/store/useUpdateStore';

type TabId = 'providers' | 'companion' | 'capture' | 'pen' | 'general';

const ToggleSwitch: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel?: string;
}> = ({ checked, onChange, ariaLabel }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    dir="ltr"
    onClick={() => onChange(!checked)}
    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors duration-200 ${
      checked
        ? 'bg-gradient-to-r from-indigo-500 to-violet-500 shadow-[0_0_12px_rgba(99,102,241,0.4)]'
        : 'bg-black/20 dark:bg-white/15'
    }`}
  >
    <span
      className={`inline-block h-5 w-5 rounded-full bg-white shadow-md transition-transform duration-200 ${
        checked ? 'translate-x-5' : 'translate-x-0'
      }`}
    />
  </button>
);

/** Version info + "check for updates" + the start-up check switch. */
const UpdatesCard: React.FC<{ isHe: boolean; portableBadge: string; installedBadge: string }> = ({
  isHe,
  portableBadge,
  installedBadge,
}) => {
  const runtimeInfo = useAppStore((st) => st.runtimeInfo);
  const settings = useAppStore((st) => st.settings);
  const updateSettings = useAppStore((st) => st.updateSettings);
  const { status, info, error, check, install } = useUpdateStore();
  const checking = status === 'checking';

  const statusLine = (() => {
    if (checking) return isHe ? 'בודק…' : 'Checking…';
    if (status === 'uptodate') return isHe ? 'הגרסה שלך מעודכנת ✓' : 'You are up to date ✓';
    if (status === 'available' && info)
      return isHe ? `גרסה ${info.version} זמינה` : `Version ${info.version} is available`;
    if (status === 'downloading' || status === 'installing')
      return isHe ? 'מעדכן…' : 'Updating…';
    if (status === 'error') return error ? error.slice(0, 90) : isHe ? 'הבדיקה נכשלה' : 'Check failed';
    return '';
  })();

  return (
    <div className="space-y-3 rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-semibold text-ink">
            SunSync v{runtimeInfo.version} {runtimeInfo.isPortable ? portableBadge : installedBadge}
          </div>
          <div
            className={`mt-0.5 text-[11px] ${
              status === 'error'
                ? 'text-rose-400'
                : status === 'uptodate'
                  ? 'text-emerald-400'
                  : status === 'available'
                    ? 'text-indigo-300'
                    : 'text-ink-secondary'
            }`}
          >
            {statusLine || (isHe ? 'עדכוני תוכנה' : 'Software updates')}
          </div>
        </div>
        {status === 'available' && info ? (
          <button
            type="button"
            onClick={() => void install()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-500 to-violet-500 px-3 py-1.5 text-[11px] font-semibold text-white shadow-sm transition hover:brightness-110"
          >
            <Download className="h-3.5 w-3.5" />
            {isHe ? 'עדכן' : 'Update'}
          </button>
        ) : (
          <button
            type="button"
            disabled={checking || status === 'downloading' || status === 'installing'}
            onClick={() => void check(true)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-accent/50 bg-accent-soft px-3 py-1.5 text-[11px] font-medium text-accent transition hover:bg-accent hover:text-white disabled:opacity-50"
          >
            {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            {isHe ? 'בדוק עדכון' : 'Check for updates'}
          </button>
        )}
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-black/10 pt-3 dark:border-white/[0.08]">
        <div>
          <div className="font-semibold text-ink">
            {isHe ? 'בדוק עדכונים אוטומטית' : 'Check for updates automatically'}
          </div>
          <div className="text-[11px] text-ink-secondary">
            {isHe
              ? 'בעת הפעלה, בקשה אנונימית ל-GitHub. תמיד אתה מחליט אם להתקין.'
              : 'On start-up, one anonymous request to GitHub. You always decide whether to install.'}
          </div>
        </div>
        <ToggleSwitch
          checked={settings.autoCheckUpdates}
          onChange={(v) => updateSettings({ autoCheckUpdates: v })}
          ariaLabel={isHe ? 'בדוק עדכונים אוטומטית' : 'Check for updates automatically'}
        />
      </div>

      <div dir="ltr" className="truncate font-mono text-[10px] text-ink-muted">
        Data: {runtimeInfo.dataDir}
      </div>
    </div>
  );
};

export const SettingsModal: React.FC = () => {
  const {
    settings,
    dynamicModels,
    configuredProviders,
    verifiedModels,
    modelsSyncing,
    syncModels,
    refreshConfiguredProviders,
    recordModelProbeResults,
    setProviderDiscoveredModels,
    settingsOpen,
    settingsInitialTab,
    closeSettings,
    updateSettings,
    googleAuth,
    refreshGoogleAuth,
    companionStatus,
    setCompanionStatus,
  } = useAppStore();

  const t = STRINGS[settings.language];
  const s = t.settings;
  const isHe = settings.language === 'he';

  const [tab, setTab] = useState<TabId>(settingsInitialTab);
  const [selectedProvider, setSelectedProvider] = useState<ProviderId>(settings.activeProvider);
  const [secretInput, setSecretInput] = useState('');
  const [hasKeyMap, setHasKeyMap] = useState<Record<string, boolean>>({});
  const [googleClientSecret, setGoogleClientSecret] = useState('');
  const [googleAuthTab, setGoogleAuthTab] = useState<'apikey' | 'oauth'>('apikey');
  // "How do you want to connect?" dialog (token vs. subscription) per vendor
  const [confirmDisconnect, setConfirmDisconnect] = useState<ProviderId | null>(null);
  const [disconnecting, setDisconnecting] = useState<ProviderId | null>(null);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);
  useEffect(() => {
    if (!confirmDisconnect) return;
    const timer = setTimeout(() => setConfirmDisconnect(null), 4000);
    return () => clearTimeout(timer);
  }, [confirmDisconnect]);
  const [methodVendor, setMethodVendor] = useState<'google' | 'claude' | 'openai' | null>(null);
  const [oauthLoading, setOauthLoading] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [orOAuthLoading, setOrOAuthLoading] = useState(false);
  const [orOAuthError, setOrOAuthError] = useState<string | null>(null);
  const [clipboardDetectedNotice, setClipboardDetectedNotice] = useState(false);
  const [testState, setTestState] = useState<{ loading: boolean; ok?: boolean; msg?: string }>({
    loading: false,
  });
  const testAbortRef = useRef<AbortController | null>(null);
  const [portDraft, setPortDraft] = useState(String(settings.companionPort));
  const [pinDraft, setPinDraft] = useState(settings.companionPin);

  // Native Windows Pen / Stylus detection state
  const [penInfo, setPenInfo] = useState<PenHardwareInfo | null>(null);
  const [stylusSeenLive, setStylusSeenLive] = useState(false);
  const [penSetupLoading, setPenSetupLoading] = useState(false);
  const [penSetupFeedback, setPenSetupFeedback] = useState<{
    ok: boolean;
    msg: string;
    helperPath?: string;
    openHelperPath?: string;
  } | null>(null);
  const [copiedPenPath, setCopiedPenPath] = useState(false);
  const [copiedOpenPenPath, setCopiedOpenPenPath] = useState(false);
  const [copiedHotkey, setCopiedHotkey] = useState(false);

  // Also detect if user ever interacts with a stylus live
  useEffect(() => {
    const onPointer = (e: PointerEvent) => {
      if (e.pointerType === 'pen') {
        setStylusSeenLive(true);
      }
    };
    window.addEventListener('pointerdown', onPointer, { passive: true });
    return () => window.removeEventListener('pointerdown', onPointer);
  }, []);

  useEffect(() => {
    if (settingsOpen) {
      setTab(settingsInitialTab);
      setSelectedProvider(settings.activeProvider);
      setPortDraft(String(settings.companionPort));
      setPinDraft(settings.companionPin);
      setPenSetupFeedback(null);
      if (settings.activeProvider === 'gemini_oauth') {
        setGoogleAuthTab('oauth');
      } else if (settings.activeProvider === 'gemini_apikey') {
        setGoogleAuthTab('apikey');
      }
      refreshSecretStatus();
      tauriApi
        .detectPenHardware()
        .then((info) => setPenInfo(info))
        .catch(() => {});
    }
  }, [settingsOpen, settingsInitialTab]);

  const refreshSecretStatus = async () => {
    const keys = [
      'gemini_api_key',
      'openai_api_key',
      'anthropic_api_key',
      'openrouter_api_key',
      'deepseek_api_key',
    ];
    const entries = await Promise.all(
      keys.map(async (k) => [k, await tauriApi.hasSecret(k)] as const)
    );
    setHasKeyMap(Object.fromEntries(entries));
  };

  // Auto-detect a freshly copied Gemini API key (AIza...) when returning from Google AI Studio
  useEffect(() => {
    if (!settingsOpen || selectedProvider !== 'gemini_apikey') return;
    const onFocus = async () => {
      try {
        const clip = (await navigator.clipboard.readText())?.trim();
        if (clip && /^AIza[0-9A-Za-z_-]{30,}$/.test(clip) && !secretInput) {
          setSecretInput(clip);
          setClipboardDetectedNotice(true);
          setTimeout(() => setClipboardDetectedNotice(false), 4000);
        }
      } catch {
        // clipboard permission unavailable
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [settingsOpen, selectedProvider, secretInput]);

  if (!settingsOpen) return null;

  const penDetected = Boolean(penInfo?.detected || stylusSeenLive);
  const activeMeta = PROVIDER_CATALOG[selectedProvider];
  const activeModels = getEffectiveModels(selectedProvider, dynamicModels);
  const companionOnly = settings.companionPcBehavior === 'companion_only';

  const isProviderConfigured = (pid: ProviderId): boolean => {
    const meta = PROVIDER_CATALOG[pid];
    if (meta.usesGoogleOAuth) return googleAuth.signedIn;
    if (meta.secretKey) return Boolean(hasKeyMap[meta.secretKey]) || configuredProviders.includes(pid);
    return configuredProviders.includes(pid);
  };

  const selectProviderInSettings = (pid: ProviderId) => {
    setSelectedProvider(pid);
    setSecretInput('');
    setTestState({ loading: false });
    // Only switch the active chat provider if this provider is ALREADY configured!
    // Browsing an unconfigured provider in Settings never breaks the active working chat model.
    if (isProviderConfigured(pid)) {
      const preferredModel =
        settings.activeProvider === pid
          ? settings.activeModel
          : (verifiedModels[pid]?.[0] ??
            getEffectiveModels(pid, dynamicModels)[0]?.id ??
            PROVIDER_CATALOG[pid].defaultModel);
      updateSettings({ activeProvider: pid, activeModel: preferredModel });
    }
  };

  const handleSaveApiKey = async () => {
    const secretKey = activeMeta.secretKey;
    const candidate = secretInput.trim();
    if (!secretKey || !candidate || testState.loading) return;

    testAbortRef.current?.abort();
    const ac = new AbortController();
    testAbortRef.current = ac;

    setTestState({
      loading: true,
      msg: isHe ? 'בודק שהמפתח תקין לפני שמירה...' : 'Verifying API key before saving...',
    });

    const providerId = selectedProvider;
    try {
      await tauriApi.saveSecret(secretKey, candidate);
      const res = await findBestWorkingModel({
        providerId,
        settings,
        dynamicModels,
        preferredFirstModel:
          settings.activeProvider === providerId
            ? settings.activeModel
            : verifiedModels[providerId]?.[0],
        signal: ac.signal,
        onProgress: ({ label, index, total }) => {
          setTestState({
            loading: true,
            msg: isHe
              ? `מאמת מפתח (${index}/${total}): ${label}...`
              : `Verifying key (${index}/${total}): ${label}...`,
          });
        },
      });
      testAbortRef.current = null;

      if (res.cancelled) {
        await tauriApi.deleteSecret(secretKey).catch(() => {});
        await refreshSecretStatus();
        setTestState({
          loading: false,
          ok: false,
          msg: isHe ? 'הבדיקה בוטלה — המפתח לא נשמר.' : 'Verification cancelled — key was not saved.',
        });
        return;
      }

      if (res.ok) {
        if (res.discoveredModels?.length) {
          await setProviderDiscoveredModels(providerId, res.discoveredModels);
        }
        await recordModelProbeResults(providerId, res.workingModels, res.unavailableModels);
        await updateSettings({
          activeProvider: providerId,
          activeModel: res.selectedModel || activeMeta.defaultModel,
        });
        setSecretInput('');
        await refreshSecretStatus();
        await refreshConfiguredProviders();
        setTestState({
          loading: false,
          ok: true,
          msg: isHe ? `נשמר בהצלחה! ${res.message}` : `Saved! ${res.message}`,
        });
      } else if (res.quotaOnly) {
        // Only 429s: the provider accepted the key, its quota is just used up right now.
        // Keep the key (a bad key never answers 429) and tell the user precisely what is going on.
        await updateSettings({ activeProvider: providerId, activeModel: activeMeta.defaultModel });
        setSecretInput('');
        await refreshSecretStatus();
        await refreshConfiguredProviders();
        setTestState({
          loading: false,
          ok: true,
          msg: isHe
            ? 'המפתח תקין ונשמר, אבל המכסה אצל הספק מלאה כרגע (429). אפשר לנסות שוב מאוחר יותר.'
            : 'The key is valid and saved, but the provider quota is used up right now (429). Try again later.',
        });
      } else {
        // Key did not work — remove it so an invalid key is never stored
        await tauriApi.deleteSecret(secretKey).catch(() => {});
        await refreshSecretStatus();
        await refreshConfiguredProviders();
        setTestState({
          loading: false,
          ok: false,
          msg: isHe
            ? `המפתח לא תקין ולכן לא נשמר (${res.message})`
            : `Key failed verification and was not saved (${res.message})`,
        });
      }
    } catch (e) {
      testAbortRef.current = null;
      await tauriApi.deleteSecret(secretKey).catch(() => {});
      await refreshSecretStatus();
      setTestState({
        loading: false,
        ok: false,
        msg: isHe
          ? `שגיאה באימות — המפתח לא נשמר (${e instanceof Error ? e.message : String(e)})`
          : `Verification failed — key not saved (${e instanceof Error ? e.message : String(e)})`,
      });
    }
  };

  const handleDeleteApiKey = async () => {
    if (!activeMeta.secretKey) return;
    await tauriApi.deleteSecret(activeMeta.secretKey);
    await refreshSecretStatus();
    await refreshConfiguredProviders();
    // If the deleted key belonged to the active chat provider, gracefully fall back to another configured one
    if (settings.activeProvider === selectedProvider) {
      const remaining = useAppStore.getState().configuredProviders;
      if (remaining.length > 0) {
        const nextPid = remaining[0];
        const nextModel =
          verifiedModels[nextPid]?.[0] ??
          getEffectiveModels(nextPid, dynamicModels)[0]?.id ??
          PROVIDER_CATALOG[nextPid].defaultModel;
        await updateSettings({ activeProvider: nextPid, activeModel: nextModel });
      }
    }
  };

  const handleGoogleSignIn = async () => {
    setOauthError(null);
    setOauthLoading(true);
    try {
      await tauriApi.googleOAuthSignIn(
        settings.googleOAuthClientId,
        googleClientSecret || undefined
      );
      setGoogleClientSecret('');
      await refreshGoogleAuth();
      await refreshConfiguredProviders();
      await updateSettings({
        activeProvider: 'gemini_oauth',
        activeModel:
          verifiedModels.gemini_oauth?.[0] ?? PROVIDER_CATALOG.gemini_oauth.defaultModel,
      });
    } catch (e) {
      setOauthError(e instanceof Error ? e.message : String(e));
    } finally {
      setOauthLoading(false);
    }
  };

  const handleOpenRouterOAuth = async () => {
    setOrOAuthError(null);
    setOrOAuthLoading(true);
    try {
      await tauriApi.openRouterOAuthSignIn();
      await refreshSecretStatus();
      setSelectedProvider('openrouter');
      await updateSettings({ activeProvider: 'openrouter', activeModel: 'openrouter/free' });
      await syncModels('openrouter');
      await refreshConfiguredProviders();
    } catch (e) {
      setOrOAuthError(e instanceof Error ? e.message : String(e));
    } finally {
      setOrOAuthLoading(false);
    }
  };

  // Disconnect one connection method (delete key / Google sign-out / CLI sign-out)
  const disconnectMethod = async (pid: ProviderId) => {
    const meta = PROVIDER_CATALOG[pid];
    setDisconnecting(pid);
    setDisconnectError(null);
    try {
      if (meta.cli) await tauriApi.cliLogout(meta.cli);
      else if (meta.usesGoogleOAuth) await tauriApi.googleOAuthSignOut();
      else if (meta.secretKey) await tauriApi.deleteSecret(meta.secretKey);
      await refreshSecretStatus();
      await refreshGoogleAuth();
      await refreshConfiguredProviders();
      if (settings.activeProvider === pid) {
        const remaining = useAppStore.getState().configuredProviders.filter((p) => p !== pid);
        if (remaining.length > 0) {
          const nextPid = remaining[0];
          const nextModel =
            verifiedModels[nextPid]?.[0] ??
            getEffectiveModels(nextPid, dynamicModels)[0]?.id ??
            PROVIDER_CATALOG[nextPid].defaultModel;
          await updateSettings({ activeProvider: nextPid, activeModel: nextModel });
        }
      }
    } catch (e) {
      setDisconnectError(String((e as { message?: string })?.message ?? e));
    } finally {
      setDisconnecting(null);
      setConfirmDisconnect(null);
    }
  };

  const handleGoogleSignOut = async () => {
    await tauriApi.googleOAuthSignOut();
    await refreshGoogleAuth();
    await refreshConfiguredProviders();
  };

  const handleCancelTest = () => {
    testAbortRef.current?.abort();
    testAbortRef.current = null;
    setTestState({
      loading: false,
      ok: false,
      msg: isHe ? 'הבדיקה בוטלה.' : 'Test cancelled.',
    });
  };

  const handleTestConnection = async () => {
    testAbortRef.current?.abort();
    const ac = new AbortController();
    testAbortRef.current = ac;
    setTestState({ loading: true });
    const providerId = selectedProvider;
    const res = await findBestWorkingModel({
      providerId,
      settings,
      dynamicModels,
      preferredFirstModel:
        settings.activeProvider === providerId
          ? settings.activeModel
          : verifiedModels[providerId]?.[0],
      signal: ac.signal,
      onProgress: ({ label, index, total }) => {
        setTestState({
          loading: true,
          msg: isHe
            ? `בודק ${index}/${total}: ${label}...`
            : `Testing ${index}/${total}: ${label}...`,
        });
      },
    });
    testAbortRef.current = null;
    if (res.cancelled) return;
    if (res.discoveredModels?.length) {
      await setProviderDiscoveredModels(providerId, res.discoveredModels);
    }
    await recordModelProbeResults(providerId, res.workingModels, res.unavailableModels);
    await refreshConfiguredProviders();
    if (res.ok && res.selectedModel) {
      await updateSettings({ activeProvider: providerId, activeModel: res.selectedModel });
    }
    setTestState({ loading: false, ok: res.ok, msg: res.message });
  };

  const handleRefreshProviderModels = async () => {
    await syncModels(selectedProvider);
  };

  const handleAddQuickAction = () => {
    const newItem: QuickActionItem = {
      id: `custom_${Date.now()}`,
      label: isHe ? 'פעולה חדשה' : 'New action',
      prompt: isHe
        ? 'ענה בקצרה וברור על מה שמופיע בצילום המסך.'
        : 'Answer clearly and concisely about what is shown in this screenshot.',
      icon: 'lightbulb',
    };
    const customIdx = settings.quickActions.findIndex((q) => q.isCustom);
    const updated =
      customIdx >= 0
        ? [
            ...settings.quickActions.slice(0, customIdx),
            newItem,
            ...settings.quickActions.slice(customIdx),
          ]
        : [...settings.quickActions, newItem];
    updateSettings({ quickActions: updated });
  };

  const handleDeleteQuickAction = (id: string) => {
    const nonCustom = settings.quickActions.filter((q) => !q.isCustom);
    if (nonCustom.length <= 1) return;
    const nextPatch: Partial<typeof settings> = {
      quickActions: settings.quickActions.filter((q) => q.id !== id),
    };
    if (settings.defaultCaptureAction === id) {
      nextPatch.defaultCaptureAction = 'menu';
    }
    updateSettings(nextPatch);
  };

  const handleApplyCompanionNetwork = async () => {
    const parsedPort = Math.max(1024, Math.min(65535, Number(portDraft) || 17842));
    await updateSettings({
      companionPort: parsedPort,
      companionPin: pinDraft.trim(),
      companionEnabled: true,
    });
  };

  const handleSetupPenAndOpenWindows = async () => {
    setPenSetupLoading(true);
    setPenSetupFeedback(null);
    try {
      const res = await tauriApi.setupWindowsPenCapture(true);
      await copyTextToClipboard(res.helperPath);
      const refreshed = await tauriApi.detectPenHardware();
      setPenInfo(refreshed);
      setPenSetupFeedback({
        ok: true,
        helperPath: res.helperPath,
        openHelperPath: res.openHelperPath ?? undefined,
        msg: isHe
          ? 'שתי הפעולות מוכנות ("SunSync Capture" ללכידת מסך ו-"SunSync Chat" לפתיחת הצ׳אט)! נתיב הלכידה הועתק — בחר "פתח תוכנית" והדבק (Ctrl+V).'
          : 'Both pen actions are ready ("SunSync Capture" & "SunSync Chat")! Capture path copied — choose "Launch a classic app" and paste (Ctrl+V).',
      });
    } catch (e) {
      setPenSetupFeedback({
        ok: false,
        msg: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setPenSetupLoading(false);
    }
  };

  const handleCopyPenPath = () => {
    const p = penSetupFeedback?.helperPath || penInfo?.captureHelperPath || '';
    if (!p) return;
    void copyTextToClipboard(p).then(() => {
      setCopiedPenPath(true);
      setTimeout(() => setCopiedPenPath(false), 1800);
    });
  };

  const handleCopyOpenPenPath = () => {
    const p = penSetupFeedback?.openHelperPath || penInfo?.openHelperPath || '';
    if (!p) return;
    void copyTextToClipboard(p).then(() => {
      setCopiedOpenPenPath(true);
      setTimeout(() => setCopiedOpenPenPath(false), 1800);
    });
  };

  const handleCopyHotkey = () => {
    void copyTextToClipboard(settings.hotkey).then(() => {
      setCopiedHotkey(true);
      setTimeout(() => setCopiedHotkey(false), 1800);
    });
  };

  const BackIcon = t.dir === 'rtl' ? ArrowRight : ArrowLeft;

  const tabs: Array<{
    id: TabId;
    label: string;
    shortLabel?: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: boolean;
  }> = [
    { id: 'providers', label: s.tabs.providers, icon: Sparkles },
    { id: 'companion', label: s.tabs.companion, shortLabel: isHe ? undefined : 'Mobile', icon: Smartphone },
    { id: 'capture', label: s.tabs.capture, shortLabel: isHe ? 'לכידה' : 'Capture', icon: Camera },
    ...(penDetected
      ? [{ id: 'pen' as const, label: isHe ? 'עט' : 'Pen', icon: PenTool, badge: true }]
      : []),
    { id: 'general', label: s.tabs.general, shortLabel: isHe ? 'כללי' : 'General', icon: Sliders },
  ];

  // Shared gorgeous Default Post-Selection Action Selector (used in both Pen & Capture tabs!)
  const renderDefaultActionSelector = () => (
    <div className="space-y-2.5 rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
      <div className="flex items-start gap-2.5">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400">
          <Zap className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-ink">
            {isHe ? 'פעולת ברירת מחדל מיד אחרי סימון אזור' : 'Default action right after selecting'}
          </div>
          <div className="mt-0.5 text-[11px] leading-relaxed text-ink-secondary">
            {isHe
              ? 'בחר אם להציג תפריט צף בכל צילום, או להריץ מיד פעולה קבועה ברגע שמשחררים את העט/העכבר (החזקת Shift תציג תפריט בכל מקרה).'
              : 'Show the floating menu every time, or auto-run a default action instantly on pen/mouse release (hold Shift to force menu).'}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1.5 pt-0.5">
        <button
          type="button"
          onClick={() => updateSettings({ defaultCaptureAction: 'menu' })}
          className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-start text-[11px] font-medium transition ${
            settings.defaultCaptureAction === 'menu'
              ? 'border-accent bg-accent-soft text-ink ring-1 ring-accent/40'
              : 'border-black/10 bg-surface text-ink-secondary hover:border-accent/40 dark:border-white/10'
          }`}
        >
          <span className="truncate">
            {isHe ? 'תפריט צף (בחירה כל פעם)' : 'Floating menu (ask)'}
          </span>
          {settings.defaultCaptureAction === 'menu' && (
            <Check className="h-3.5 w-3.5 shrink-0 text-accent" />
          )}
        </button>

        {settings.quickActions.map((qa) => {
          const active = settings.defaultCaptureAction === qa.id;
          return (
            <button
              key={qa.id}
              type="button"
              onClick={() => updateSettings({ defaultCaptureAction: qa.id })}
              className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-start text-[11px] font-medium transition ${
                active
                  ? 'border-accent bg-accent-soft text-ink ring-1 ring-accent/40'
                  : 'border-black/10 bg-surface text-ink-secondary hover:border-accent/40 dark:border-white/10'
              }`}
            >
              <span className="truncate">{qa.label}</span>
              {active && <Check className="h-3.5 w-3.5 shrink-0 text-accent" />}
            </button>
          );
        })}
      </div>
    </div>
  );

  // Shared gorgeous Output Destination Picker (PC + Companion vs Companion Only when connected)
  const renderOutputDestinationPicker = () => (
    <div className="space-y-2.5 rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
      <div className="flex items-start gap-2.5">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
          <Monitor className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-ink">
            {isHe ? 'איפה להציג את הצ׳אט אחרי צילום?' : 'Where to show the chat after capture?'}
          </div>
          <div className="mt-0.5 text-[11px] leading-relaxed text-ink-secondary">
            {isHe
              ? 'ההודעות תמיד מסתנכרנות ל-Companion. בחר האם להקפיץ גם את הצ׳אט במחשב כשהטלפון מחובר.'
              : 'Messages always sync to Companion. Choose whether to also pop up the PC panel when your phone is connected.'}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => updateSettings({ companionPcBehavior: 'both' })}
          className={`flex flex-col items-start gap-1 rounded-xl border p-2.5 text-start transition ${
            !companionOnly
              ? 'border-accent bg-accent-soft/80 text-ink ring-1 ring-accent/40'
              : 'border-black/10 bg-surface text-ink-secondary hover:border-accent/40 dark:border-white/10'
          }`}
        >
          <div className="flex w-full items-center justify-between">
            <Monitor className={`h-4 w-4 ${!companionOnly ? 'text-accent' : 'text-ink-muted'}`} />
            {!companionOnly && <CheckCircle2 className="h-3.5 w-3.5 text-accent" />}
          </div>
          <div className="text-xs font-semibold text-ink">
            {isHe ? 'מחשב + Companion' : 'PC + Companion'}
          </div>
          <div className="text-[10px] leading-snug text-ink-secondary">
            {isHe
              ? 'פותח את הפאנל במחשב ומסנכרן במקביל לטלפון.'
              : 'Opens chat on PC while syncing live to phone.'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => updateSettings({ companionPcBehavior: 'companion_only' })}
          className={`flex flex-col items-start gap-1 rounded-xl border p-2.5 text-start transition ${
            companionOnly
              ? 'border-emerald-500/60 bg-emerald-500/10 text-ink ring-1 ring-emerald-500/40'
              : 'border-black/10 bg-surface text-ink-secondary hover:border-accent/40 dark:border-white/10'
          }`}
        >
          <div className="flex w-full items-center justify-between">
            <Smartphone
              className={`h-4 w-4 ${companionOnly ? 'text-emerald-400' : 'text-ink-muted'}`}
            />
            {companionOnly && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
          </div>
          <div className="text-xs font-semibold text-ink">
            {isHe ? 'Companion בלבד' : 'Companion Only'}
          </div>
          <div className="text-[10px] leading-snug text-ink-secondary">
            {isHe
              ? 'שומר על מסך ההרצאה נקי — שולח ישירות לטלפון כשהוא מחובר.'
              : 'Keeps PC lecture screen clean — routes directly to phone when connected.'}
          </div>
        </button>
      </div>
    </div>
  );

  return (
    <div
      dir={t.dir}
      className={`absolute inset-0 z-50 flex flex-col animate-pop-in ${
        settings.uiStyle === 'classic'
          ? 'bg-[#ffffff] dark:bg-[#0f1117]'
          : 'sunsync-glass-shell'
      }`}
    >
      {/* Top Bar */}
      <div
        data-tauri-drag-region
        className="flex h-12 shrink-0 select-none items-center justify-between border-b border-black/10 bg-surface-elevated px-3 dark:border-white/10"
      >
        <button
          type="button"
          onClick={closeSettings}
          className="inline-flex items-center gap-1.5 rounded-xl border border-black/10 bg-surface px-2.5 py-1.5 text-xs font-medium text-ink transition hover:border-accent/60 hover:bg-accent-soft dark:border-white/10"
        >
          <BackIcon className="h-3.5 w-3.5 text-accent" />
          <span>{isHe ? 'חזור לצ׳אט' : 'Back to Chat'}</span>
        </button>
        <div data-tauri-drag-region className="flex items-center gap-1.5">
          <Sliders className="pointer-events-none h-3.5 w-3.5 text-accent" />
          <span className="pointer-events-none text-sm font-semibold text-ink">{s.title}</span>
        </div>
      </div>

      {/* Modern Segmented Tabs (responsive: min-w-0 prevents overflow; last tab collapses to icon when narrow) */}
      <div className="flex shrink-0 gap-1 overflow-hidden border-b border-black/10 bg-surface-elevated/60 px-2 py-2 dark:border-white/10">
        {tabs.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          const isGeneral = item.id === 'general';
          return (
            <button
              key={item.id}
              type="button"
              title={item.label}
              aria-label={item.label}
              onClick={() => setTab(item.id)}
              className={`relative flex min-w-0 items-center justify-center gap-1 rounded-xl py-1.5 text-[11px] font-medium transition ${
                isGeneral
                  ? 'shrink-0 px-2.5 min-[450px]:flex-1 min-[450px]:px-1.5'
                  : 'flex-1 px-1.5'
              } ${
                active
                  ? 'bg-gradient-to-r from-indigo-500 to-violet-500 text-white shadow-sm'
                  : 'text-ink-secondary hover:bg-black/5 dark:hover:bg-white/5'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              {isGeneral ? (
                <span className="hidden truncate min-[450px]:inline">
                  <span className="min-[520px]:hidden">{item.shortLabel}</span>
                  <span className="hidden min-[520px]:inline">{item.label}</span>
                </span>
              ) : item.shortLabel ? (
                <span className="truncate">
                  <span className="min-[500px]:hidden">{item.shortLabel}</span>
                  <span className="hidden min-[500px]:inline">{item.label}</span>
                </span>
              ) : (
                <span className="truncate">{item.label}</span>
              )}
              {item.badge && !active && (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
              )}
            </button>
          );
        })}
      </div>

      {/* Content */}
      <div className="flex-1 space-y-3.5 overflow-y-auto p-3.5 text-xs">
        {tab === 'providers' && (() => {
          const isGoogleUnified =
            selectedProvider === 'gemini_apikey' || selectedProvider === 'gemini_oauth';
          const isGoogleAny = isGoogleUnified || selectedProvider === 'gemini_cli';
          const isGoogleActiveInChat =
            settings.activeProvider === 'gemini_apikey' ||
            settings.activeProvider === 'gemini_oauth' ||
            settings.activeProvider === 'gemini_cli';
          const isGoogleConfigured =
            isProviderConfigured('gemini_apikey') ||
            isProviderConfigured('gemini_oauth') ||
            isProviderConfigured('gemini_cli');

          // One tile per vendor; the way to connect (token / subscription) is chosen in a dialog.
          const VENDORS: Record<
            'google' | 'claude' | 'openai',
            { title: string; options: Array<{ pid: ProviderId; kind: 'token' | 'oauth' | 'sub' }> }
          > = {
            google: {
              title: 'Google / Gemini',
              options: [
                { pid: 'gemini_apikey', kind: 'token' },
                { pid: 'gemini_oauth', kind: 'oauth' },
                { pid: 'gemini_cli', kind: 'sub' },
              ],
            },
            claude: {
              title: 'Claude',
              options: [
                { pid: 'anthropic', kind: 'token' },
                { pid: 'claude_cli', kind: 'sub' },
              ],
            },
            openai: {
              title: 'ChatGPT / OpenAI',
              options: [
                { pid: 'openai', kind: 'token' },
                { pid: 'codex_cli', kind: 'sub' },
              ],
            },
          };
          const KIND_TEXT = {
            token: {
              he: ['מפתח API (טוקן)', 'מזינים מפתח API ומשלמים לפי שימוש'],
              en: ['API key (token)', 'Paste an API key, pay per use'],
            },
            oauth: {
              he: ['Google Cloud OAuth', 'התחברות עם חשבון Google Cloud'],
              en: ['Google Cloud OAuth', 'Sign in with a Google Cloud account'],
            },
            sub: {
              he: ['מנוי (דרך CLI מקומי)', 'משתמש במנוי שלך דרך ה-CLI המחובר, בלי טוקנים'],
              en: ['Subscription (local CLI)', 'Use your plan through the CLI you are signed in to, no tokens'],
            },
          } as const;
          const vendorOfProvider = (pid: ProviderId): 'google' | 'claude' | 'openai' | null =>
            (Object.keys(VENDORS) as Array<'google' | 'claude' | 'openai'>).find((v) =>
              VENDORS[v].options.some((o) => o.pid === pid)
            ) ?? null;
          const pickMethod = (pid: ProviderId) => {
            if (pid === 'gemini_apikey') selectGoogleMode('apikey');
            else if (pid === 'gemini_oauth') selectGoogleMode('oauth');
            else selectProviderInSettings(pid);
            setMethodVendor(null);
          };
          const selectedIsConfigured = isProviderConfigured(selectedProvider);
          const selectedIsActiveInChat = settings.activeProvider === selectedProvider;

          const otherProviderIds: ProviderId[] = [
            'openrouter',
            'deepseek',
            'ollama',
            'lmstudio',
          ];

          const selectGoogleMode = (mode: 'apikey' | 'oauth') => {
            setGoogleAuthTab(mode);
            const targetPid: ProviderId = mode === 'apikey' ? 'gemini_apikey' : 'gemini_oauth';
            selectProviderInSettings(targetPid);
          };

          const displayedModelId = selectedIsActiveInChat
            ? settings.activeModel
            : (verifiedModels[selectedProvider]?.[0] ??
              activeModels[0]?.id ??
              activeMeta.defaultModel);

          return (
          <>
            <div className="space-y-2 rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
              <label className="block font-semibold text-ink">{s.activeProvider}</label>
              <div className="grid grid-cols-2 gap-1.5">
                {/* Unified Google / Gemini Hero Tile (API Key + Google Cloud OAuth) */}
                <button
                  type="button"
                  onClick={() => setMethodVendor('google')}
                  className={`col-span-2 flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-start transition ${
                    isGoogleAny
                      ? 'border-accent bg-accent-soft text-ink ring-1 ring-accent/40'
                      : 'border-black/10 bg-surface text-ink-secondary hover:border-accent/40 dark:border-white/10'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-semibold text-ink">
                      <Sparkles className="h-3.5 w-3.5 text-sky-400" />
                      <span>Google / Gemini</span>
                      {isGoogleConfigured && !isGoogleActiveInChat && (
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      )}
                    </div>
                    <div className="truncate text-[10px] text-ink-muted">
                      Google AI Studio API Key · Google Cloud OAuth · {isHe ? 'מנוי' : 'Subscription'}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      isGoogleActiveInChat
                        ? 'bg-emerald-500/20 text-emerald-400'
                        : 'bg-white/10 text-ink-secondary'
                    }`}
                  >
                    {isGoogleActiveInChat
                      ? isHe
                        ? 'פעיל בצ׳אט'
                        : 'Active'
                      : isHe
                        ? 'מומלץ'
                        : 'Direct'}
                  </span>
                </button>

                {(['claude', 'openai'] as const).map((v) => {
                  const vendor = VENDORS[v];
                  const selected = vendorOfProvider(selectedProvider) === v;
                  const activeInChat = vendorOfProvider(settings.activeProvider) === v;
                  const configured = vendor.options.some((o) => isProviderConfigured(o.pid));
                  const current = vendor.options.find((o) => o.pid === selectedProvider);
                  return (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setMethodVendor(v)}
                      className={`rounded-xl border px-2.5 py-2 text-start transition ${
                        selected
                          ? 'border-accent bg-accent-soft text-ink ring-1 ring-accent/40'
                          : 'border-black/10 bg-surface text-ink-secondary hover:border-accent/40 dark:border-white/10'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-semibold text-ink">{vendor.title}</span>
                        {activeInChat ? (
                          <span className="rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-medium text-emerald-400">
                            {isHe ? 'פעיל' : 'Active'}
                          </span>
                        ) : (
                          configured && <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                        )}
                      </div>
                      <div className="truncate text-[10px] text-ink-muted">
                        {selected && current
                          ? KIND_TEXT[current.kind][isHe ? 'he' : 'en'][0]
                          : isHe
                            ? 'טוקן · מנוי'
                            : 'Token · Subscription'}
                      </div>
                    </button>
                  );
                })}

                {otherProviderIds.map((pid) => {
                  const meta = PROVIDER_CATALOG[pid];
                  const selected = selectedProvider === pid;
                  const activeInChat = settings.activeProvider === pid;
                  const configured = isProviderConfigured(pid);
                  return (
                    <button
                      key={pid}
                      type="button"
                      onClick={() => selectProviderInSettings(pid)}
                      className={`rounded-xl border px-2.5 py-2 text-start transition ${
                        selected
                          ? 'border-accent bg-accent-soft text-ink ring-1 ring-accent/40'
                          : 'border-black/10 bg-surface text-ink-secondary hover:border-accent/40 dark:border-white/10'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-semibold text-ink">{meta.shortName}</span>
                        {activeInChat ? (
                          <span className="rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-medium text-emerald-400">
                            {isHe ? 'פעיל' : 'Active'}
                          </span>
                        ) : (
                          configured && <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                        )}
                      </div>
                      <div className="truncate text-[10px] text-ink-muted">{meta.name}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {methodVendor && createPortal(
              <div
                dir={isHe ? 'rtl' : 'ltr'}
                className="fixed inset-0 z-[200] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
                role="dialog"
                aria-modal="true"
                onClick={() => setMethodVendor(null)}
              >
                <div
                  className="w-full max-w-[18rem] space-y-3 rounded-2xl border border-black/10 bg-white p-4 text-slate-900 shadow-2xl dark:border-white/15 dark:bg-[#12151f] dark:text-slate-100"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between pb-1">
                    <div className="text-xs font-semibold">
                      {VENDORS[methodVendor].title} — {isHe ? 'איך להתחבר?' : 'Connect how?'}
                    </div>
                    <button
                      type="button"
                      onClick={() => setMethodVendor(null)}
                      className="rounded-lg px-1.5 text-slate-400 hover:text-slate-100"
                      aria-label={isHe ? 'סגור' : 'Close'}
                    >
                      ✕
                    </button>
                  </div>
                  {VENDORS[methodVendor].options.map((o) => {
                    const text = KIND_TEXT[o.kind][isHe ? 'he' : 'en'];
                    const isCurrent = selectedProvider === o.pid;
                    const ok = isProviderConfigured(o.pid);
                    const confirming = confirmDisconnect === o.pid;
                    return (
                      <div
                        key={o.pid}
                        className={`overflow-hidden rounded-xl border ${
                          isCurrent
                            ? 'border-accent bg-indigo-500/15 ring-1 ring-accent/40'
                            : 'border-black/10 bg-slate-50 dark:border-white/10 dark:bg-[#1a1e2b]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => pickMethod(o.pid)}
                          className="block w-full space-y-1.5 px-3.5 py-3 text-start hover:opacity-90"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11.5px] font-semibold">{text[0]}</span>
                            {ok && (
                              <span className="rounded-full bg-emerald-500/20 px-1.5 py-px text-[9px] font-medium text-emerald-400">
                                {isHe ? 'מחובר' : 'Connected'}
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] leading-snug text-slate-500 dark:text-slate-400">
                            {text[1]}
                          </div>
                        </button>
                        {ok && (
                          <div className="flex items-center justify-end gap-1.5 border-t border-black/5 px-3 py-2 dark:border-white/5">
                            <button
                              type="button"
                              disabled={disconnecting === o.pid}
                              onClick={() =>
                                confirming ? void disconnectMethod(o.pid) : setConfirmDisconnect(o.pid)
                              }
                              className={`rounded-md px-2.5 py-1 text-[10px] font-medium transition disabled:opacity-50 ${
                                confirming
                                  ? 'bg-rose-600 text-white hover:bg-rose-500'
                                  : 'bg-rose-500/15 text-rose-400 hover:bg-rose-500/25'
                              }`}
                            >
                              {disconnecting === o.pid
                                ? '…'
                                : `${isHe ? 'התנתק' : 'Disconnect'}${confirming ? '?' : ''}`}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {disconnectError && (
                    <div className="text-[10px] text-rose-400">{disconnectError}</div>
                  )}
                </div>
              </div>,
              document.body
            )}

            <div className="flex items-center justify-between gap-2 pt-0.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleTestConnection}
                  disabled={testState.loading}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-accent/50 bg-accent-soft px-3.5 py-2 font-medium text-accent transition hover:bg-accent hover:text-white disabled:opacity-50"
                >
                  {testState.loading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  )}
                  <span>{s.testConnection}</span>
                </button>
                {testState.loading && (
                  <button
                    type="button"
                    onClick={handleCancelTest}
                    className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 font-medium text-rose-300 transition hover:bg-rose-500 hover:text-white"
                  >
                    {isHe ? 'ביטול' : 'Cancel'}
                  </button>
                )}
              </div>
              {testState.msg && (
                <div
                  className={`flex items-center gap-1 text-[11px] ${
                    testState.loading
                      ? 'text-accent'
                      : testState.ok
                        ? 'text-emerald-400'
                        : 'text-rose-400'
                  }`}
                >
                  {testState.loading ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  ) : testState.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="line-clamp-2">{testState.msg}</span>
                </div>
              )}
            </div>

            {selectedIsConfigured ? (
              <div className="space-y-2 rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
                <div className="flex items-center justify-between">
                  <label className="font-semibold text-ink">{s.model}</label>
                  <span className="text-[10px] text-ink-muted">
                    {isHe
                      ? `סדר עדיפויות #1→#${activeModels.length}`
                      : `Priority #1→#${activeModels.length}`}
                  </span>
                </div>
                <div className="flex min-w-0 items-center gap-1.5">
                  <select
                    value={displayedModelId}
                    onChange={(e) =>
                      updateSettings({
                        activeProvider: selectedProvider,
                        activeModel: e.target.value,
                      })
                    }
                    className="min-w-0 flex-1 truncate rounded-xl border border-black/10 bg-surface px-2.5 py-2 text-xs text-ink focus:border-accent focus:outline-none dark:border-white/10"
                  >
                    {activeModels.map((m, idx) => (
                      <option key={m.id} value={m.id}>
                        #{idx + 1} · {m.label}
                      </option>
                    ))}
                    {!activeModels.some((m) => m.id === displayedModelId) && (
                      <option value={displayedModelId}>{displayedModelId}</option>
                    )}
                  </select>
                  <button
                    type="button"
                    disabled={modelsSyncing}
                    onClick={handleRefreshProviderModels}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-black/10 bg-surface text-ink hover:border-accent disabled:opacity-50 dark:border-white/10"
                    title={isHe ? 'רענן מודלים זמינים עכשיו' : 'Refresh available models now'}
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${modelsSyncing ? 'animate-spin' : ''}`} />
                  </button>
                </div>

                {/* Thinking / Reasoning Effort Selector (shown for thinking-capable models) */}
                {modelSupportsThinking(selectedProvider, displayedModelId) && (
                  <div className="space-y-1.5 border-t border-black/10 pt-2.5 dark:border-white/10">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 font-medium text-ink">
                        <Brain className="h-3.5 w-3.5 text-violet-400" />
                        <span>{isHe ? 'רמת חשיבה (Thinking Effort)' : 'Thinking Effort'}</span>
                      </div>
                      <span className="text-[10px] text-ink-muted">
                        {isHe ? 'ניתן לשינוי מהיר גם בצ׳אט' : 'Also quick-toggleable in chat'}
                      </span>
                    </div>
                    <div className="grid grid-cols-5 gap-1">
                      {(
                        [
                          { id: 'auto', he: 'אוטו', en: 'Auto' },
                          { id: 'low', he: 'נמוך', en: 'Low' },
                          { id: 'medium', he: 'בינוני', en: 'Medium' },
                          { id: 'high', he: 'גבוה', en: 'High' },
                          { id: 'xhigh', he: 'גבוה מאוד', en: 'Very high' },
                        ] as Array<{ id: ThinkingLevel; he: string; en: string }>
                      ).map((opt) => {
                        const active = settings.thinkingLevel === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => updateSettings({ thinkingLevel: opt.id })}
                            className={`whitespace-nowrap rounded-lg border px-0.5 py-1.5 text-center text-[10.5px] font-medium transition ${
                              active
                                ? 'border-violet-400 bg-violet-500/20 text-violet-300 ring-1 ring-violet-400/40'
                                : 'border-black/10 bg-surface text-ink-secondary hover:border-accent/40 hover:text-ink dark:border-white/10'
                            }`}
                          >
                            {isHe ? opt.he : opt.en}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Opt-in SVG / Mermaid Diagram Prompt Injection (off by default to save tokens) */}
                <div className="flex items-center justify-between gap-2.5 border-t border-black/10 pt-2.5 dark:border-white/10">
                  <div className="min-w-0">
                    <div className="font-medium text-ink">
                      {isHe
                        ? 'הזרקת הנחיית גרפים ותרשימים (SVG / Mermaid)'
                        : 'Inject diagram & graph prompt (SVG / Mermaid)'}
                    </div>
                    <div className="text-[10.5px] leading-snug text-ink-muted">
                      {isHe
                        ? 'מעדכן את המודל שניתן להחזיר גרפים ותרשימים וקטוריים (צורך מעט יותר טוקנים; כבוי כברירת מחדל).'
                        : 'Tells the model it can output vector graphs & diagrams (uses extra tokens; off by default).'}
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={Boolean(settings.diagramPromptEnabled)}
                    onChange={(v) => updateSettings({ diagramPromptEnabled: v })}
                    ariaLabel={
                      isHe
                        ? 'הזרקת הנחיית גרפים ותרשימים'
                        : 'Inject diagram and graph prompt'
                    }
                  />
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-amber-400/25 bg-amber-500/[0.07] px-3 py-2 text-[11px] text-amber-200/90">
                {isHe
                  ? `הספק ${activeMeta.shortName} עדיין לא מוגדר — הצ׳אט נשאר מחובר ל-${PROVIDER_CATALOG[settings.activeProvider].shortName} עד שתזין ותשמור חיבור תקין.`
                  : `${activeMeta.shortName} is not configured yet — your chat stays on ${PROVIDER_CATALOG[settings.activeProvider].shortName} until you save a valid connection.`}
              </div>
            )}

            {/* Unified Google / Gemini Auth Panel (Direct API Key + Google Cloud OAuth) */}
            {isGoogleUnified && (
              <div className="space-y-3 rounded-2xl border border-accent/30 bg-surface-elevated p-3.5 shadow-sm">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 font-semibold text-ink">
                    <Sparkles className="h-3.5 w-3.5 text-sky-400" />
                    <span>{isHe ? 'התחברות Google / Gemini' : 'Google / Gemini Connection'}</span>
                  </div>
                  {((googleAuthTab === 'apikey' && hasKeyMap['gemini_api_key']) ||
                    (googleAuthTab === 'oauth' && googleAuth.signedIn)) ? (
                    <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-400">
                      {s.savedSecurely}
                    </span>
                  ) : (
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-400">
                      {s.notConfigured}
                    </span>
                  )}
                </div>

                {/* 2-Tab Segmented Switcher: Direct Gemini API Key vs Google Cloud OAuth */}
                <div className="grid grid-cols-2 gap-1 rounded-xl border border-black/10 bg-surface p-0.5 dark:border-white/10">
                  <button
                    type="button"
                    onClick={() => selectGoogleMode('apikey')}
                    className={`rounded-lg px-2 py-1.5 text-[11px] font-medium transition ${
                      googleAuthTab === 'apikey'
                        ? 'bg-accent text-white shadow-sm'
                        : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    Gemini API Key
                  </button>
                  <button
                    type="button"
                    onClick={() => selectGoogleMode('oauth')}
                    className={`rounded-lg px-2 py-1.5 text-[11px] font-medium transition ${
                      googleAuthTab === 'oauth'
                        ? 'bg-accent text-white shadow-sm'
                        : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    Google Cloud OAuth
                  </button>
                </div>

                {googleAuthTab === 'apikey' && (
                  <div className="space-y-2">
                    <p className="text-[11px] leading-relaxed text-ink-secondary">
                      {s.geminiFreeTip}
                    </p>
                    {clipboardDetectedNotice && (
                      <div className="rounded-lg bg-emerald-500/15 px-2.5 py-1.5 text-[11px] text-emerald-400">
                        {isHe
                          ? 'זיהינו מפתח Gemini מהלוח והדבקנו אותו אוטומטית — לחץ שמור!'
                          : 'Detected a Gemini API key from your clipboard — click Save!'}
                      </div>
                    )}
                    <div className="flex gap-1.5">
                      <input
                        type="password"
                        dir="ltr"
                        value={secretInput}
                        onChange={(e) => setSecretInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && secretInput.trim() && !testState.loading) {
                            e.preventDefault();
                            void handleSaveApiKey();
                          }
                        }}
                        placeholder={s.pasteNewKey}
                        className="flex-1 rounded-xl border border-black/10 bg-surface px-2.5 py-1.5 text-xs text-ink dark:border-white/10"
                      />
                      <button
                        type="button"
                        onClick={handleSaveApiKey}
                        disabled={!secretInput.trim() || testState.loading}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3 py-1.5 font-medium text-white hover:bg-accent-hover disabled:opacity-40"
                      >
                        {testState.loading && <Loader2 className="h-3 w-3 animate-spin" />}
                        <span>{s.save}</span>
                      </button>
                      {hasKeyMap['gemini_api_key'] && (
                        <button
                          type="button"
                          onClick={handleDeleteApiKey}
                          className="rounded-xl bg-rose-500/15 px-2.5 py-1.5 text-rose-400 hover:bg-rose-500/25"
                        >
                          {s.delete}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {googleAuthTab === 'oauth' && (
                  <div className="space-y-2.5">
                    <p className="text-[11px] leading-relaxed text-ink-secondary">{s.oauthDesc}</p>
                    <input
                      type="text"
                      dir="ltr"
                      value={settings.googleOAuthClientId}
                      onChange={(e) => updateSettings({ googleOAuthClientId: e.target.value })}
                      placeholder="xxxxx.apps.googleusercontent.com"
                      className="w-full rounded-xl border border-black/10 bg-surface px-2.5 py-1.5 text-xs text-ink dark:border-white/10"
                    />
                    <input
                      type="password"
                      dir="ltr"
                      value={googleClientSecret}
                      onChange={(e) => setGoogleClientSecret(e.target.value)}
                      placeholder={s.oauthSecretPlaceholder}
                      className="w-full rounded-xl border border-black/10 bg-surface px-2.5 py-1.5 text-xs text-ink dark:border-white/10"
                    />

                    {googleAuth.signedIn ? (
                      <div className="flex items-center justify-between rounded-xl bg-emerald-500/15 px-3 py-2 text-emerald-300">
                        <span>{s.oauthConnected(googleAuth.email || s.oauthGoogleAccount)}</span>
                        <button
                          type="button"
                          onClick={handleGoogleSignOut}
                          className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2 py-1 text-[11px] text-white hover:bg-rose-500/80"
                        >
                          <LogOut className="h-3 w-3" />
                          <span>{s.signOut}</span>
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={oauthLoading || !settings.googleOAuthClientId.trim()}
                        onClick={handleGoogleSignIn}
                        className="flex w-full items-center justify-center gap-2 rounded-xl bg-accent py-2 font-medium text-white transition hover:bg-accent-hover disabled:opacity-50"
                      >
                        {oauthLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        <span>{s.signInGoogle}</span>
                      </button>
                    )}
                    {oauthError && <div className="text-[11px] text-rose-400">{oauthError}</div>}
                  </div>
                )}
              </div>
            )}

            {!isGoogleUnified && activeMeta.requiresKey && activeMeta.secretKey && (
              <div className="space-y-2 rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 font-semibold text-ink">
                    <KeyRound className="h-3.5 w-3.5 text-accent" />
                    {s.apiKeyLabel}
                  </span>
                  {hasKeyMap[activeMeta.secretKey] ? (
                    <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-400">
                      {s.savedSecurely}
                    </span>
                  ) : (
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-400">
                      {s.notConfigured}
                    </span>
                  )}
                </div>

                {selectedProvider === 'openrouter' && (
                  <div className="space-y-1.5 rounded-xl border border-indigo-400/25 bg-indigo-500/10 p-2.5">
                    <div className="text-[11px] text-ink-secondary">
                      {isHe
                        ? 'אפשר להתחבר ל-OpenRouter בלחיצה אחת דרך הדפדפן במקום להעתיק מפתח ידנית:'
                        : 'Connect to OpenRouter in 1 click via browser instead of pasting a key manually:'}
                    </div>
                    <button
                      type="button"
                      disabled={orOAuthLoading}
                      onClick={handleOpenRouterOAuth}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-accent py-2 text-xs font-medium text-white transition hover:bg-accent-hover disabled:opacity-50"
                    >
                      {orOAuthLoading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {isHe ? 'התחבר לחשבון OpenRouter' : 'Connect OpenRouter Account'}
                      </span>
                    </button>
                    {orOAuthError && <div className="text-[11px] text-rose-400">{orOAuthError}</div>}
                  </div>
                )}

                <div className="flex gap-1.5">
                  <input
                    type="password"
                    dir="ltr"
                    value={secretInput}
                    onChange={(e) => setSecretInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && secretInput.trim() && !testState.loading) {
                        e.preventDefault();
                        void handleSaveApiKey();
                      }
                    }}
                    placeholder={s.pasteNewKey}
                    className="flex-1 rounded-xl border border-black/10 bg-surface px-2.5 py-1.5 text-xs text-ink dark:border-white/10"
                  />
                  <button
                    type="button"
                    onClick={handleSaveApiKey}
                    disabled={!secretInput.trim() || testState.loading}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3 py-1.5 font-medium text-white hover:bg-accent-hover disabled:opacity-40"
                  >
                    {testState.loading && <Loader2 className="h-3 w-3 animate-spin" />}
                    <span>{s.save}</span>
                  </button>
                  {hasKeyMap[activeMeta.secretKey] && (
                    <button
                      type="button"
                      onClick={handleDeleteApiKey}
                      className="rounded-xl bg-rose-500/15 px-2.5 py-1.5 text-rose-400 hover:bg-rose-500/25"
                    >
                      {s.delete}
                    </button>
                  )}
                </div>
              </div>
            )}

            {activeMeta.cli && (
              <div className="space-y-2 rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
                <label className="font-semibold text-ink">
                  {isHe ? 'מנוי דרך CLI מקומי' : 'Subscription via local CLI'}
                </label>
                <p className="text-[11px] leading-relaxed text-ink-secondary">
                  {isHe
                    ? 'משתמש ב-CLI שכבר מחובר אצלך (המנוי נשאר ב-CLI, SunSync לא רואה סיסמאות או טוקנים; ה-CLI רץ בלי כלים ובלי גישה לקבצים שלך). אחרי ההתקנה והתחברות חד-פעמית לחץ "בדוק חיבור" למעלה. בדוק שהשימוש תואם לתנאי המנוי שלך.'
                    : 'Uses the CLI you are already signed in to (the subscription stays inside the CLI; SunSync never sees passwords or tokens, and the CLI runs without tools or access to your files). After installing and signing in once, click Test connection above. Check that this use fits your plan\'s terms.'}
                </p>
                <CliCommands isHe={isHe} steps={[...(activeMeta.cliCommands?.install ? [{ label: (isHe ? 'התקנה' : 'Install'), cmd: activeMeta.cliCommands.install }] : []), { label: (isHe ? 'התחברות' : 'Sign in'), cmd: activeMeta.cliCommands?.login ?? '' }]} />
                {activeMeta.cli === 'agy' && (
                  <p className="text-[10px] text-ink-muted">
                    {isHe ? 'ה-CLI של Google מגיע עם Antigravity IDE.' : 'Google\'s CLI comes with the Antigravity IDE.'}
                  </p>
                )}
              </div>
            )}

            {activeMeta.isLocal && (
              <div className="space-y-2 rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
                <label className="font-semibold text-ink">{s.localServerLabel}</label>
                <input
                  type="text"
                  dir="ltr"
                  value={
                    selectedProvider === 'ollama'
                      ? settings.ollamaBaseUrl
                      : settings.lmStudioBaseUrl
                  }
                  onChange={(e) =>
                    updateSettings(
                      selectedProvider === 'ollama'
                        ? { ollamaBaseUrl: e.target.value }
                        : { lmStudioBaseUrl: e.target.value }
                    )
                  }
                  className="w-full rounded-xl border border-black/10 bg-surface px-2.5 py-1.5 text-xs text-ink dark:border-white/10"
                />
                <p className="text-[11px] leading-relaxed text-ink-secondary">
                  {selectedProvider === 'ollama'
                    ? isHe
                      ? 'התקן מ-ollama.com, הרץ בטרמינל ollama pull qwen2.5vl:7b ולחץ על רענון מודלים למעלה.'
                      : 'Install from ollama.com, run "ollama pull qwen2.5vl:7b" in terminal, then click Refresh models above.'
                    : isHe
                      ? 'ב-LM Studio טען מודל, עבור ללשונית Developer ולחץ Start Server (פורט ברירת מחדל 1234).'
                      : 'In LM Studio, load a model, open Developer tab, and click Start Server (default port 1234).'}
                </p>
              </div>
            )}

            <TokenBudgetCard selectedProvider={selectedProvider} isHe={isHe} />
          </>
          );
        })()}

        {tab === 'companion' && (
          <>
            <div className="rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                      companionStatus.running
                        ? 'bg-emerald-500/15 text-emerald-400'
                        : 'bg-white/5 text-ink-muted'
                    }`}
                  >
                    <Wifi className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="font-semibold text-ink">{s.companionServerTitle}</div>
                    <div className="text-[11px] text-ink-secondary">
                      {companionStatus.running
                        ? s.companionRunning(companionStatus.connectedClients)
                        : s.companionOff}
                    </div>
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.companionEnabled}
                  onChange={(v) => updateSettings({ companionEnabled: v })}
                  ariaLabel={s.companionServerTitle}
                />
              </div>

              <CompanionSecurityCard
                companionStatus={companionStatus}
                onStatusUpdated={setCompanionStatus}
                isHe={isHe}
                copyLabel={s.copy}
                copiedLabel={s.copied}
                qrHint={s.qrHint}
              />
            </div>

            {renderOutputDestinationPicker()}

            <div className="space-y-2.5 rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
              <div className="font-semibold text-ink">{s.portSecurityTitle}</div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] text-ink-secondary">
                    {s.portLabel}
                  </label>
                  <input
                    type="number"
                    dir="ltr"
                    value={portDraft}
                    onChange={(e) => setPortDraft(e.target.value)}
                    className="w-full rounded-xl border border-black/10 bg-surface px-2.5 py-1.5 text-xs text-ink dark:border-white/10"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-ink-secondary">{s.pinLabel}</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={pinDraft}
                    onChange={(e) => setPinDraft(e.target.value)}
                    placeholder={s.noPinPlaceholder}
                    className="w-full rounded-xl border border-black/10 bg-surface px-2.5 py-1.5 text-xs text-ink dark:border-white/10"
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={handleApplyCompanionNetwork}
                className="w-full rounded-xl bg-accent py-2 font-medium text-white transition hover:bg-accent-hover"
              >
                {s.applyRestartCompanion}
              </button>
            </div>
          </>
        )}

        {tab === 'capture' && (
          <>
            {/* Hotkey Card */}
            <div className="space-y-2 rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
              <label className="font-semibold text-ink">{s.hotkeyLabel}</label>
              <input
                type="text"
                dir="ltr"
                value={settings.hotkey}
                onChange={(e) => updateSettings({ hotkey: e.target.value })}
                className="w-full rounded-xl border border-black/10 bg-surface px-2.5 py-1.5 font-mono text-xs text-ink dark:border-white/10"
              />
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {(
                  [
                    { label: `${isMac ? '⌘' : 'Ctrl'} + Shift + \``, value: 'CommandOrControl+Shift+Backquote' },
                    { label: `${isMac ? '⌘' : 'Ctrl'} + Shift + \\`, value: 'CommandOrControl+Shift+Backslash' },
                    { label: 'Alt + Shift + S', value: 'Alt+Shift+S' },
                  ] as const
                ).map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    dir="ltr"
                    onClick={() => updateSettings({ hotkey: preset.value })}
                    className={`rounded-lg border px-2.5 py-1 font-mono text-[10px] transition ${
                      settings.hotkey === preset.value
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-black/10 bg-surface text-ink-secondary hover:border-accent/40 dark:border-white/10'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              {/* Open / Toggle Chat Global Hotkey */}
              <div className="mt-2.5 space-y-2 border-t border-black/10 pt-2.5 dark:border-white/[0.08]">
                <label className="font-semibold text-ink">
                  {isHe ? 'קיצור מקלדת לפתיחה / הסתרה של הצ׳אט' : 'Open / Toggle Chat Shortcut'}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={settings.toggleHotkey}
                  onChange={(e) => updateSettings({ toggleHotkey: e.target.value })}
                  className="w-full rounded-xl border border-black/10 bg-surface px-2.5 py-1.5 font-mono text-xs text-ink dark:border-white/10"
                />
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {(
                    [
                      { label: `${isMac ? '⌘' : 'Ctrl'} + Shift + Tab`, value: 'CommandOrControl+Shift+Tab' },
                      { label: `${isMac ? '⌘' : 'Ctrl'} + Alt + S`, value: 'CommandOrControl+Alt+S' },
                      { label: `${isMac ? '⌘' : 'Ctrl'} + Alt + \``, value: 'CommandOrControl+Alt+Backquote' },
                    ] as const
                  ).map((preset) => (
                    <button
                      key={preset.value}
                      type="button"
                      dir="ltr"
                      onClick={() => updateSettings({ toggleHotkey: preset.value })}
                      className={`rounded-lg border px-2.5 py-1 font-mono text-[10px] transition ${
                        settings.toggleHotkey === preset.value
                          ? 'border-accent bg-accent-soft text-accent'
                          : 'border-black/10 bg-surface text-ink-secondary hover:border-accent/40 dark:border-white/10'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
              {penDetected && (
                <button
                  type="button"
                  onClick={() => setTab('pen')}
                  className="mt-1 inline-flex items-center gap-1.5 rounded-lg bg-indigo-500/15 px-2.5 py-1 text-[11px] font-medium text-indigo-300 transition hover:bg-indigo-500/25"
                >
                  <PenTool className="h-3 w-3" />
                  <span>
                    {isHe
                      ? 'זוהה עט במחשב — עבור ללשונית "עט" לחיבור כפתור העט →'
                      : 'Pen detected — open the Pen tab to bind your stylus button →'}
                  </span>
                </button>
              )}
            </div>

            {/* Default Action After Selection */}
            {renderDefaultActionSelector()}

            {/* Where to display chat (PC + Companion vs Companion Only) */}
            {renderOutputDestinationPicker()}

            {/* Freeze vs Live Screen Card */}
            <div className="space-y-2.5 rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-ink">
                    {isHe ? 'התנהגות מסך בזמן לכידה' : 'Screen behavior during capture'}
                  </div>
                  <div className="text-[11px] text-ink-secondary">
                    {isHe
                      ? 'הקפא מסך לתפיסת שקפים מתחלפים, או השאר מסך חי כדי שהווידאו ימשיך לרוץ.'
                      : 'Freeze screen to catch fast slides, or keep live video running underneath.'}
                  </div>
                </div>
                <div className="flex shrink-0 rounded-xl bg-surface p-0.5">
                  <button
                    type="button"
                    onClick={() => updateSettings({ freezeScreenOnCapture: true })}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                      settings.freezeScreenOnCapture
                        ? 'bg-accent text-white shadow-sm'
                        : 'text-ink-secondary'
                    }`}
                  >
                    {isHe ? 'הקפא מסך' : 'Freeze'}
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSettings({ freezeScreenOnCapture: false })}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                      !settings.freezeScreenOnCapture
                        ? 'bg-accent text-white shadow-sm'
                        : 'text-ink-secondary'
                    }`}
                  >
                    {isHe ? 'מסך חי' : 'Live'}
                  </button>
                </div>
              </div>
            </div>

            {/* Capture quality */}
            <div className="space-y-2.5 rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
              <div>
                <div className="font-semibold text-ink">{isHe ? 'איכות הלכידה' : 'Capture quality'}</div>
                <div className="text-[11px] text-ink-secondary">
                  {isHe
                    ? 'איכות גבוהה יותר מחדדת טקסט קטן ומסך מלא, אבל התשובה עשויה להיות איטית יותר ולצרוך יותר טוקנים.'
                    : 'Higher quality sharpens small text and full-screen captures, but answers may be slower and use more tokens.'}
                </div>
              </div>
              <div role="radiogroup" className="grid grid-cols-2 gap-1.5 min-[460px]:grid-cols-4">
                {(
                  [
                    { id: 'economy', he: 'חסכונית', en: 'Economy', heNote: 'הכי מהיר', enNote: 'Fastest' },
                    { id: 'balanced', he: 'מאוזנת', en: 'Balanced', heNote: 'מומלץ', enNote: 'Recommended' },
                    { id: 'high', he: 'גבוהה', en: 'High', heNote: 'טקסט קטן ונוסחאות', enNote: 'Small text & math' },
                    { id: 'original', he: 'מקורית', en: 'Original', heNote: 'ללא הקטנה', enNote: 'No downscaling' },
                  ] as Array<{ id: CaptureQuality; he: string; en: string; heNote: string; enNote: string }>
                ).map((opt) => {
                  const active = settings.captureQuality === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => updateSettings({ captureQuality: opt.id })}
                      className={`rounded-xl border px-2 py-2 text-center transition ${
                        active
                          ? 'border-accent bg-accent-soft ring-1 ring-accent/40'
                          : 'border-black/10 bg-surface hover:border-accent/40 dark:border-white/10'
                      }`}
                    >
                      <div className={`text-[11.5px] font-semibold ${active ? 'text-accent' : 'text-ink'}`}>
                        {isHe ? opt.he : opt.en}
                      </div>
                      <div className="mt-0.5 text-[10px] leading-tight text-ink-muted">
                        {isHe ? opt.heNote : opt.enNote}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Smart Vision Topic Routing */}
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
              <div className="flex items-start gap-2.5">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-violet-500/15 text-violet-400">
                  <Layers className="h-4 w-4" />
                </div>
                <div>
                  <div className="font-semibold text-ink">{s.smartRoutingTitle}</div>
                  <div className="mt-0.5 text-[11px] leading-relaxed text-ink-secondary">
                    {isHe
                      ? 'מזהה אוטומטית מהתמונה אם היא שייכת לנושא הצ׳אט הפתוח — ואם זה נושא אחר, פותח צ׳אט חדש ושומר את הקודם בהיסטוריה.'
                      : 'Analyzes the screenshot to see if it matches the active chat topic — opens a new chat and archives the previous one when the subject changes.'}
                  </div>
                </div>
              </div>
              <ToggleSwitch
                checked={settings.smartTopicRouting}
                onChange={(v) => updateSettings({ smartTopicRouting: v })}
                ariaLabel={s.smartRoutingTitle}
              />
            </div>

            {/* Quick Actions Editor */}
            <div className="space-y-2.5 rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
              <div className="flex items-center justify-between gap-2">
                <div className="font-semibold text-ink">{s.quickActionsTitle}</div>
                <button
                  type="button"
                  onClick={handleAddQuickAction}
                  className="inline-flex items-center gap-1 rounded-xl bg-accent px-2.5 py-1.5 text-[11px] font-medium text-white transition hover:bg-accent-hover"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{isHe ? 'הוסף פעולה' : 'Add action'}</span>
                </button>
              </div>
              <div className="space-y-2">
                {settings.quickActions
                  .filter((qa) => !qa.isCustom)
                  .map((qa, _, arr) => (
                    <div
                      key={qa.id}
                      className="space-y-1.5 rounded-xl border border-black/5 bg-surface p-2.5 dark:border-white/[0.06]"
                    >
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          dir="auto"
                          value={qa.label}
                          onChange={(e) => {
                            const updated = settings.quickActions.map((item) =>
                              item.id === qa.id ? { ...item, label: e.target.value } : item
                            );
                            updateSettings({ quickActions: updated });
                          }}
                          className="flex-1 rounded-lg border border-black/10 bg-surface-elevated px-2.5 py-1 text-xs font-medium text-ink dark:border-white/10"
                        />
                        {settings.defaultCaptureAction === qa.id && (
                          <span className="shrink-0 rounded-full bg-indigo-500/20 px-2 py-0.5 text-[10px] font-semibold text-indigo-300">
                            {isHe ? 'ברירת מחדל' : 'Default'}
                          </span>
                        )}
                        {arr.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleDeleteQuickAction(qa.id)}
                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ink-muted transition hover:bg-rose-500/15 hover:text-rose-400"
                            title={s.delete}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      <textarea
                        rows={2}
                        dir="auto"
                        value={qa.prompt}
                        onChange={(e) => {
                          const updated = settings.quickActions.map((item) =>
                            item.id === qa.id ? { ...item, prompt: e.target.value } : item
                          );
                          updateSettings({ quickActions: updated });
                        }}
                        className="w-full resize-none rounded-lg border border-black/10 bg-surface-elevated px-2.5 py-1.5 text-[11px] text-ink-secondary dark:border-white/10"
                      />
                    </div>
                  ))}
              </div>
            </div>
          </>
        )}

        {tab === 'pen' && penDetected && (
          <>
            {/* Hero Pen Hardware Card */}
            <div className="relative overflow-hidden rounded-2xl border border-indigo-500/35 bg-gradient-to-br from-indigo-500/15 via-violet-500/10 to-surface-elevated p-4 shadow-sm">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-500 text-white shadow-lg shadow-indigo-500/30">
                    <PenTool className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-ink">
                        {isHe ? 'עט / סטיילוס זוהה במחשב' : 'Pen / Stylus Detected'}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                        {isHe ? 'מחובר' : 'Active'}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-ink-secondary">
                      {penInfo?.deviceNames.length
                        ? penInfo.deviceNames.join(' · ')
                        : penInfo?.isExternal
                          ? isHe
                            ? 'עט חיצוני (Bluetooth / Wacom / USB)'
                            : 'External Pen Digitizer'
                          : isHe
                            ? 'מסך תומך עט מובנה (Windows Ink)'
                            : 'Integrated Windows Ink Pen Digitizer'}
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-3.5 space-y-2.5">
                <button
                  type="button"
                  disabled={penSetupLoading}
                  onClick={handleSetupPenAndOpenWindows}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-500 to-violet-500 px-4 py-2.5 text-xs font-semibold text-white shadow-md shadow-indigo-500/25 transition hover:brightness-110 active:scale-[0.99] disabled:opacity-60"
                >
                  {penSetupLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ExternalLink className="h-4 w-4" />
                  )}
                  <span>
                    {isHe
                      ? 'הוסף פעולת "צילום מסך" ופתח הגדרות עט ב-Windows'
                      : 'Register Capture Action & Open Windows Pen Settings'}
                  </span>
                </button>

                {penSetupFeedback && (
                  <div
                    className={`flex items-start gap-2 rounded-xl px-3 py-2 text-[11px] leading-relaxed ${
                      penSetupFeedback.ok
                        ? 'border border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                        : 'border border-rose-500/30 bg-rose-500/15 text-rose-300'
                    }`}
                  >
                    {penSetupFeedback.ok ? (
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    )}
                    <span>{penSetupFeedback.msg}</span>
                  </div>
                )}

                {/* Crisp 3-Step Micro-Guide */}
                <div className="space-y-1.5 rounded-xl border border-black/10 bg-surface/80 p-3 text-[11px] dark:border-white/10">
                  <div className="font-semibold text-ink">
                    {isHe ? 'איך לחבר לכפתור העט ב-3 שניות:' : 'Bind to your pen button in 3 seconds:'}
                  </div>
                  <ol className="space-y-1 text-ink-secondary">
                    <li className="flex items-start gap-2">
                      <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 font-mono text-[10px] font-bold text-indigo-300">
                        1
                      </span>
                      <span>
                        {isHe
                          ? 'בחלון הגדרות העט שנפתח, גלול ל-"קיצורי עט" (Pen shortcuts) ובחר לחיצה אחת / כפולה.'
                          : 'In Windows Pen settings, scroll to "Pen shortcuts" and pick Single-click or Double-click.'}
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 font-mono text-[10px] font-bold text-indigo-300">
                        2
                      </span>
                      <span>
                        {isHe
                          ? 'בחר "פתח תוכנית" ← הדבק (Ctrl+V) את SunSyncCapture.exe ללכידת מסך, או את SunSyncOpen.exe לפתיחה/הסתרה של הצ׳אט.'
                          : 'Choose "Launch a classic app" → paste SunSyncCapture.exe for capture, or SunSyncOpen.exe to open/toggle the Chat window.'}
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 font-mono text-[10px] font-bold text-indigo-300">
                        3
                      </span>
                      <span>
                        {isHe
                          ? 'מאותו רגע — לחיצה על כפתור העט פותחת מיד את הלכידה המיוחדת שלנו!'
                          : 'From now on, clicking your pen button launches SunSync Capture instantly!'}
                      </span>
                    </li>
                  </ol>

                  <div className="flex flex-wrap gap-1.5 pt-1.5">
                    {(penSetupFeedback?.helperPath || penInfo?.captureHelperPath) && (
                      <button
                        type="button"
                        onClick={handleCopyPenPath}
                        className="inline-flex items-center gap-1 rounded-lg border border-black/10 bg-surface-elevated px-2.5 py-1 text-[10px] font-medium text-ink transition hover:border-accent/50 dark:border-white/10"
                      >
                        {copiedPenPath ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3 text-accent" />
                        )}
                        <span>
                          {copiedPenPath
                            ? isHe
                              ? 'הנתיב הועתק!'
                              : 'Path copied!'
                            : isHe
                              ? 'העתק נתיב לכידה (SunSyncCapture.exe)'
                              : 'Copy Capture path (SunSyncCapture.exe)'}
                        </span>
                      </button>
                    )}
                    {(penSetupFeedback?.openHelperPath || penInfo?.openHelperPath) && (
                      <button
                        type="button"
                        onClick={handleCopyOpenPenPath}
                        className="inline-flex items-center gap-1 rounded-lg border border-black/10 bg-surface-elevated px-2.5 py-1 text-[10px] font-medium text-ink transition hover:border-accent/50 dark:border-white/10"
                      >
                        {copiedOpenPenPath ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3 text-indigo-400" />
                        )}
                        <span>
                          {copiedOpenPenPath
                            ? isHe
                              ? 'הנתיב הועתק!'
                              : 'Path copied!'
                            : isHe
                              ? 'העתק נתיב פתיחת צ׳אט (SunSyncOpen.exe)'
                              : 'Copy Open Chat path (SunSyncOpen.exe)'}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => tauriApi.revealCaptureHelper().catch(() => {})}
                      className="inline-flex items-center gap-1 rounded-lg border border-black/10 bg-surface-elevated px-2.5 py-1 text-[10px] font-medium text-ink transition hover:border-accent/50 dark:border-white/10"
                    >
                      <FolderOpen className="h-3 w-3 text-accent" />
                      <span>{isHe ? 'הצג בתיקייה' : 'Show in folder'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCopyHotkey}
                      className="inline-flex items-center gap-1 rounded-lg border border-black/10 bg-surface-elevated px-2.5 py-1 text-[10px] font-medium text-ink transition hover:border-accent/50 dark:border-white/10"
                    >
                      {copiedHotkey ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Copy className="h-3 w-3 text-ink-muted" />
                      )}
                      <span>
                        {copiedHotkey
                          ? isHe
                            ? 'הועתק!'
                            : 'Copied!'
                          : isHe
                            ? 'העתק קיצור (Wacom / Lenovo)'
                            : 'Copy hotkey (Wacom / Lenovo)'}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Default Action After Pen Selection */}
            {renderDefaultActionSelector()}

            {/* PC vs Companion Output Destination */}
            {renderOutputDestinationPicker()}
          </>
        )}

        {tab === 'general' && (
          <>
            <div className="space-y-3 rounded-2xl border border-black/10 bg-surface-elevated p-3.5 shadow-sm dark:border-white/[0.08]">
              {/* Language */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-start gap-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400">
                    <Globe className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="font-semibold text-ink">{s.languageTitle}</div>
                    <div className="text-[11px] text-ink-secondary">{s.languageDesc}</div>
                  </div>
                </div>
                <div className="flex shrink-0 rounded-xl bg-surface p-0.5">
                  <button
                    type="button"
                    onClick={() => updateSettings({ language: 'he' })}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                      settings.language === 'he' ? 'bg-accent text-white shadow-sm' : 'text-ink-secondary'
                    }`}
                  >
                    עברית
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSettings({ language: 'en' })}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                      settings.language === 'en' ? 'bg-accent text-white shadow-sm' : 'text-ink-secondary'
                    }`}
                  >
                    English
                  </button>
                </div>
              </div>

              {/* Theme */}
              <div className="flex items-center justify-between border-t border-black/10 pt-3 dark:border-white/[0.08]">
                <div>
                  <div className="font-semibold text-ink">{s.themeTitle}</div>
                  <div className="text-[11px] text-ink-secondary">{s.themeDesc}</div>
                </div>
                <div className="flex rounded-xl bg-surface p-0.5">
                  <button
                    type="button"
                    onClick={() => updateSettings({ theme: 'dark' })}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                      settings.theme === 'dark' ? 'bg-accent text-white shadow-sm' : 'text-ink-secondary'
                    }`}
                  >
                    {s.dark}
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSettings({ theme: 'light' })}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                      settings.theme === 'light' ? 'bg-accent text-white shadow-sm' : 'text-ink-secondary'
                    }`}
                  >
                    {s.light}
                  </button>
                </div>
              </div>

              {/* UI Design Style Preset (Frosted Glass vs Classic Cards) */}
              <div className="space-y-2 border-t border-black/10 pt-3 dark:border-white/[0.08]">
                <div>
                  <div className="font-semibold text-ink">
                    {isHe ? 'ערכת עיצוב (Style)' : 'UI Design Style'}
                  </div>
                  <div className="text-[11px] text-ink-secondary">
                    {isHe
                      ? 'בחר בין עיצוב הזכוכית המודרני החדש לבין העיצוב הקלאסי עם כרטיסיות.'
                      : 'Switch between the modern frosted-glass look and the classic card layout.'}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => updateSettings({ uiStyle: 'glass' })}
                    className={`flex flex-col items-start gap-0.5 rounded-xl border p-2.5 text-start transition ${
                      settings.uiStyle !== 'classic'
                        ? 'border-accent bg-accent-soft/80 text-ink ring-1 ring-accent/40'
                        : 'border-black/10 bg-surface text-ink-secondary hover:border-accent/40 dark:border-white/10'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between text-xs font-semibold text-ink">
                      <span>{isHe ? 'זכוכית מודרנית' : 'Modern Glass'}</span>
                      {settings.uiStyle !== 'classic' && (
                        <CheckCircle2 className="h-3.5 w-3.5 text-accent" />
                      )}
                    </div>
                    <span className="text-[10px] text-ink-secondary">
                      {isHe ? 'שקוף עדין, נקי ואוורירי' : 'Frosted glass & clean flow'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => updateSettings({ uiStyle: 'classic' })}
                    className={`flex flex-col items-start gap-0.5 rounded-xl border p-2.5 text-start transition ${
                      settings.uiStyle === 'classic'
                        ? 'border-accent bg-accent-soft/80 text-ink ring-1 ring-accent/40'
                        : 'border-black/10 bg-surface text-ink-secondary hover:border-accent/40 dark:border-white/10'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between text-xs font-semibold text-ink">
                      <span>{isHe ? 'קלאסי' : 'Classic Cards'}</span>
                      {settings.uiStyle === 'classic' && (
                        <CheckCircle2 className="h-3.5 w-3.5 text-accent" />
                      )}
                    </div>
                    <span className="text-[10px] text-ink-secondary">
                      {isHe ? 'כרטיסיות אטומות ומסודרות' : 'Solid elevated message cards'}
                    </span>
                  </button>
                </div>
              </div>

              {/* Typography */}
              <div className="space-y-2.5 border-t border-black/10 pt-3 dark:border-white/[0.08]">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-ink">
                      {isHe ? 'גופן (Font)' : 'Chat Font'}
                    </div>
                    <div className="text-[11px] text-ink-secondary">
                      {isHe
                        ? 'ניתן גם להגדיל/להקטין דרך - A + בראש הצ׳אט'
                        : 'Also adjustable via - A + at the top of chat'}
                    </div>
                  </div>
                  <select
                    value={settings.chatFontFamily}
                    onChange={(e) =>
                      updateSettings({ chatFontFamily: e.target.value as ChatFontFamily })
                    }
                    className="rounded-xl border border-black/10 bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none dark:border-white/10"
                  >
                    <option value="system">
                      {isHe ? 'ברירת מחדל (Inter / Heebo)' : 'Default (Inter / Heebo)'}
                    </option>
                    <option value="segoe">Segoe UI</option>
                    <option value="heebo">Heebo</option>
                    <option value="arial">Arial</option>
                    <option value="mono">Monospace</option>
                  </select>
                </div>

                <div className="flex items-center gap-3">
                  <span className="shrink-0 text-[11px] text-ink-secondary">
                    {isHe ? 'גודל פונט:' : 'Font size:'}
                  </span>
                  <input
                    type="range"
                    min={11}
                    max={18}
                    step={1}
                    value={settings.chatFontSize}
                    onChange={(e) => updateSettings({ chatFontSize: Number(e.target.value) })}
                    className="flex-1 accent-indigo-500"
                  />
                  <span dir="ltr" className="w-9 text-center font-mono text-[11px] text-ink">
                    {settings.chatFontSize}px
                  </span>
                </div>
              </div>

              {/* Panel Dock */}
              <div className="flex items-center justify-between border-t border-black/10 pt-3 dark:border-white/[0.08]">
                <div>
                  <div className="font-semibold text-ink">{s.dockTitle}</div>
                  <div className="text-[11px] text-ink-secondary">{s.dockDesc}</div>
                </div>
                <div dir="ltr" className="flex shrink-0 rounded-xl bg-surface p-0.5">
                  {(
                    [
                      { id: 'left', label: s.dockLeft },
                      { id: 'center', label: s.dockCenter },
                      { id: 'right', label: s.dockRight },
                    ] as const
                  ).map((pos) => (
                    <button
                      key={pos.id}
                      type="button"
                      onClick={() => updateSettings({ panelDock: pos.id })}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                        settings.panelDock === pos.id
                          ? 'bg-accent text-white shadow-sm'
                          : 'text-ink-secondary'
                      }`}
                    >
                      {pos.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Follow-up Quick Suggestion Chips */}
              <div className="flex items-center justify-between gap-3 border-t border-black/10 pt-3 dark:border-white/[0.08]">
                <div>
                  <div className="font-semibold text-ink">
                    {isHe ? 'כפתורי שאלות המשך מהירות' : 'Quick Follow-Up Suggestions'}
                  </div>
                  <div className="text-[11px] text-ink-secondary">
                    {isHe
                      ? 'הצג הצעות לחיצות מתחת לתשובה (כמו "תן דוגמה מספרית", "קצר יותר").'
                      : 'Show clickable follow-up chips below answers (e.g. "Numerical example", "Shorter").'}
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.showFollowUpChips !== false}
                  onChange={(v) => updateSettings({ showFollowUpChips: v })}
                  ariaLabel={isHe ? 'כפתורי שאלות המשך מהירות' : 'Quick Follow-Up Suggestions'}
                />
              </div>

              {/* Auto-Hide */}
              <div className="flex items-center justify-between gap-3 border-t border-black/10 pt-3 dark:border-white/[0.08]">
                <div>
                  <div className="font-semibold text-ink">{s.autoHideTitle}</div>
                  <div className="text-[11px] text-ink-secondary">{s.autoHideDesc}</div>
                </div>
                <ToggleSwitch
                  checked={settings.autoHideEnabled}
                  onChange={(v) => updateSettings({ autoHideEnabled: v })}
                  ariaLabel={s.autoHideTitle}
                />
              </div>

              {settings.autoHideEnabled && (
                <div className="flex items-center justify-between rounded-xl bg-surface px-3 py-2 text-[11px]">
                  <span className="text-ink-secondary">{s.autoHideSeconds}</span>
                  <div
                    dir="ltr"
                    className="inline-flex items-center gap-1 rounded-lg border border-black/10 bg-surface-elevated p-0.5 dark:border-white/10"
                  >
                    <button
                      type="button"
                      disabled={settings.autoHideSeconds <= 4}
                      onClick={() =>
                        updateSettings({
                          autoHideSeconds: Math.max(4, settings.autoHideSeconds - 1),
                        })
                      }
                      className="flex h-6 w-6 items-center justify-center rounded-md text-xs font-semibold text-ink-secondary transition hover:bg-black/5 hover:text-ink disabled:opacity-35 dark:hover:bg-white/10"
                    >
                      -
                    </button>
                    <input
                      type="number"
                      min={4}
                      max={120}
                      value={settings.autoHideSeconds}
                      onChange={(e) =>
                        updateSettings({
                          autoHideSeconds: Math.max(4, Math.min(120, Number(e.target.value) || 12)),
                        })
                      }
                      className="w-10 bg-transparent text-center font-mono text-xs text-ink focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={settings.autoHideSeconds >= 120}
                      onClick={() =>
                        updateSettings({
                          autoHideSeconds: Math.min(120, settings.autoHideSeconds + 1),
                        })
                      }
                      className="flex h-6 w-6 items-center justify-center rounded-md text-xs font-semibold text-ink-secondary transition hover:bg-black/5 hover:text-ink disabled:opacity-35 dark:hover:bg-white/10"
                    >
                      +
                    </button>
                  </div>
                </div>
              )}

              {/* Exclude from Screen Share */}
              <div className="flex items-center justify-between gap-3 border-t border-black/10 pt-3 dark:border-white/[0.08]">
                <div className="flex items-start gap-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
                    <Shield className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="font-semibold text-ink">{s.excludeCaptureTitle}</div>
                    <div className="text-[11px] text-ink-secondary">{s.excludeCaptureDesc}</div>
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.excludeFromCapture}
                  onChange={(v) => updateSettings({ excludeFromCapture: v })}
                  ariaLabel={s.excludeCaptureTitle}
                />
              </div>

              {/* Autostart */}
              <div className="flex items-center justify-between gap-3 border-t border-black/10 pt-3 dark:border-white/[0.08]">
                <div>
                  <div className="font-semibold text-ink">{s.autoStartTitle}</div>
                  <div className="text-[11px] text-ink-secondary">{s.autoStartDesc}</div>
                </div>
                <ToggleSwitch
                  checked={settings.autoStartEnabled}
                  onChange={(v) => updateSettings({ autoStartEnabled: v })}
                  ariaLabel={s.autoStartTitle}
                />
              </div>
            </div>

            <DiagnosticsAndUsageCard isHe={isHe} />

            <UpdatesCard isHe={isHe} portableBadge={s.portableBadge} installedBadge={s.installedBadge} />
          </>
        )}
      </div>

      {/* Bottom Footer Bar */}
      <div className="flex shrink-0 items-center justify-between border-t border-black/10 bg-surface-elevated px-3.5 py-2.5 text-[11px] dark:border-white/10">
        <span className="text-ink-muted">
          {isHe ? 'כל השינויים נשמרים אוטומטית ✓' : 'Changes are saved automatically ✓'}
        </span>
        <button
          type="button"
          onClick={closeSettings}
          className="rounded-xl bg-gradient-to-r from-indigo-500 to-violet-500 px-4 py-1.5 text-xs font-medium text-white shadow-sm transition hover:brightness-110"
        >
          {isHe ? 'סיום וחזרה לצ׳אט' : 'Done'}
        </button>
      </div>
    </div>
  );
};
