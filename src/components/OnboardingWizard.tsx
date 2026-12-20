import { isMac } from '@shared/platform';
import React, { useEffect, useRef, useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Copy,
  Cpu,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { isSafeExternalUrl } from '@shared/constants';
import { STRINGS } from '@shared/i18n';
import type { ProviderId } from '@shared/types';
import { isTauriRuntime, tauriApi } from '@/lib/tauri';
import { fetchOllamaModels } from '@/services/ai/openai';
import { findBestWorkingModel } from '@/services/ai/registry';
import { PROVIDER_CATALOG } from '@/services/ai/types';
import { useAppStore } from '@/store/useAppStore';
import { CliCommands } from './CliCommands';

type WizardChoice = 'google' | 'ollama' | 'other_api' | 'subscription';
type GoogleAuthMode = 'apikey' | 'cloud_oauth';

const SUB_PROVIDERS: ProviderId[] = ['claude_cli', 'codex_cli', 'gemini_cli'];
const OTHER_PROVIDERS: ProviderId[] = ['openai', 'anthropic', 'openrouter', 'deepseek'];

function formatShortcutKeys(shortcut: string): string[] {
  return shortcut
    .split('+')
    .map((part) => {
      const p = part.trim();
      if (p === 'CommandOrControl' || p === 'Ctrl') return isMac ? '⌘' : 'Ctrl';
      if (p === 'Backquote') return '`';
      if (p === 'Backslash') return '\\';
      return p;
    })
    .filter(Boolean);
}

export const OnboardingWizard: React.FC = () => {
  const {
    settings,
    dynamicModels,
    updateSettings,
    refreshGoogleAuth,
    refreshConfiguredProviders,
    recordModelProbeResults,
    setProviderDiscoveredModels,
  } = useAppStore();
  const t = STRINGS[settings.language];
  const o = t.onboarding;
  const isRtl = t.dir === 'rtl';

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [choice, setChoice] = useState<WizardChoice>('subscription');
  const [googleMode, setGoogleMode] = useState<GoogleAuthMode>('apikey');
  const [otherProvider, setOtherProvider] = useState<ProviderId>('openai');
  const [subProvider, setSubProvider] = useState<ProviderId>('claude_cli');

  const [apiKey, setApiKey] = useState('');
  const [clipboardAutoFilled, setClipboardAutoFilled] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [clientId, setClientId] = useState(settings.googleOAuthClientId);
  const [clientSecret, setClientSecret] = useState('');
  const [ollamaUrl, setOllamaUrl] = useState(settings.ollamaBaseUrl);
  const [detectedOllamaModels, setDetectedOllamaModels] = useState<string[]>([]);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testingStatus, setTestingStatus] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [customizeHotkey, setCustomizeHotkey] = useState(false);
  const testAbortRef = useRef<AbortController | null>(null);

  const handleCancelTest = () => {
    testAbortRef.current?.abort();
    testAbortRef.current = null;
    setTesting(false);
    setTestingStatus(null);
    setTestResult({
      ok: false,
      msg: settings.language === 'he' ? 'הבדיקה בוטלה — ניתן להזין מפתח חדש.' : 'Test cancelled — you can enter a new key.',
    });
  };

  const resolvedProviderId: ProviderId =
    choice === 'subscription'
      ? subProvider
      : choice === 'other_api'
      ? otherProvider
      : choice === 'ollama'
        ? 'ollama'
        : googleMode === 'cloud_oauth'
          ? 'gemini_oauth'
          : 'gemini_apikey';
  const resolvedMeta = PROVIDER_CATALOG[resolvedProviderId];

  // Auto-detect a freshly copied Gemini API key (AIza...) when returning from Google AI Studio
  useEffect(() => {
    if (step !== 2 || choice !== 'google' || googleMode !== 'apikey') return;
    const onFocus = async () => {
      try {
        const clip = (await navigator.clipboard.readText())?.trim();
        if (clip && /^AIza[0-9A-Za-z_-]{30,}$/.test(clip) && !apiKey) {
          setApiKey(clip);
          setClipboardAutoFilled(true);
        }
      } catch {
        // ignore clipboard permission errors
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [step, choice, googleMode, apiKey]);

  const openExternal = async (url: string) => {
    if (!isSafeExternalUrl(url)) return;
    if (isTauriRuntime()) {
      await openUrl(url).catch(() => window.open(url, '_blank'));
    } else {
      window.open(url, '_blank');
    }
  };

  const handlePasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text?.trim()) {
        setApiKey(text.trim());
      }
    } catch {
      // Clipboard unavailable
    }
  };

  const handleGoToStep2 = () => {
    setTestResult(null);
    setStep(2);
  };

  const handleConnectAndVerify = async () => {
    setTesting(true);
    setTestingStatus(null);
    setTestResult(null);
    try {
      if ((choice === 'google' && googleMode === 'apikey') || choice === 'other_api') {
        const keyTrimmed = apiKey.trim();
        if (!keyTrimmed) {
          setTestResult({ ok: false, msg: o.missingTokenErr });
          setTesting(false);
          return;
        }
        if (resolvedMeta.secretKey) {
          await tauriApi.saveSecret(resolvedMeta.secretKey, keyTrimmed);
        }
        await updateSettings({
          activeProvider: resolvedProviderId,
          activeModel: resolvedMeta.defaultModel,
        });
      } else if (choice === 'google' && googleMode === 'cloud_oauth') {
        if (!clientId.trim()) {
          setTestResult({ ok: false, msg: o.missingClientIdErr });
          setTesting(false);
          return;
        }
        await updateSettings({
          activeProvider: 'gemini_oauth',
          activeModel: resolvedMeta.defaultModel,
          googleOAuthClientId: clientId.trim(),
        });
        await tauriApi.googleOAuthSignIn(clientId.trim(), clientSecret.trim() || undefined);
        await refreshGoogleAuth();
      } else if (choice === 'subscription') {
        const he = settings.language === 'he';
        const status = await tauriApi.cliDetect(resolvedMeta.cli!, true).catch(() => null);
        if (!status?.found || status.loggedIn === false) {
          setTestResult({
            ok: false,
            msg: !status?.found
              ? he
                ? 'ה-CLI לא נמצא במחשב. התקן אותו לפי ההוראות ולחץ שוב.'
                : 'The CLI was not found. Install it as shown, then try again.'
              : he
                ? 'ה-CLI מותקן אבל לא מחובר. התחבר פעם אחת בטרמינל לפי ההוראות ולחץ שוב.'
                : 'The CLI is installed but not signed in. Sign in once in a terminal as shown, then try again.',
          });
          setTesting(false);
          return;
        }
        await updateSettings({
          activeProvider: resolvedProviderId,
          activeModel: resolvedMeta.defaultModel,
        });
        await refreshConfiguredProviders();
        setTestResult({
          ok: true,
          msg: he ? 'מחובר דרך המנוי שלך.' : 'Connected through your subscription.',
        });
        setTimeout(() => setStep(3), 900);
        return;
      } else if (choice === 'ollama') {
        const cleanUrl = ollamaUrl.trim() || 'http://127.0.0.1:11434';
        const models = await fetchOllamaModels(cleanUrl);
        setDetectedOllamaModels(models);
        await updateSettings({
          activeProvider: 'ollama',
          activeModel: models[0] || resolvedMeta.defaultModel,
          ollamaBaseUrl: cleanUrl,
        });
      }

      // Walk provider's priority model list from strongest (#1) to simplest (#N)
      // with strict 6s per-model timeout and instant Cancel button support!
      const ac = new AbortController();
      testAbortRef.current = ac;

      const freshSettings = useAppStore.getState().settings;
      const res = await findBestWorkingModel({
        providerId: resolvedProviderId,
        settings: freshSettings,
        dynamicModels,
        signal: ac.signal,
        onProgress: ({ label, index, total }) => {
          setTestingStatus(
            freshSettings.language === 'he'
              ? `בודק מודל ${index}/${total}: ${label}...`
              : `Testing model ${index}/${total}: ${label}...`
          );
        },
      });

      testAbortRef.current = null;
      setTestingStatus(null);
      if (res.cancelled) return;
      if (res.discoveredModels?.length) {
        await setProviderDiscoveredModels(resolvedProviderId, res.discoveredModels);
      }
      await recordModelProbeResults(resolvedProviderId, res.workingModels, res.unavailableModels);
      await refreshConfiguredProviders();
      if (res.ok && res.selectedModel) {
        await updateSettings({ activeModel: res.selectedModel });
        setTestResult({ ok: true, msg: res.message });
        setTimeout(() => setStep(3), 900);
      } else if (res.quotaOnly) {
        // Key accepted by the provider; only its quota is exhausted right now
        await updateSettings({ activeModel: resolvedMeta.defaultModel });
        setTestResult({
          ok: true,
          msg:
            settings.language === 'he'
              ? 'המפתח תקין, אבל המכסה אצל הספק מלאה כרגע (429). אפשר להמשיך ולנסות שוב מאוחר יותר.'
              : 'The key is valid, but the provider quota is used up right now (429). You can continue and retry later.',
        });
        setTimeout(() => setStep(3), 900);
      } else {
        setTestResult({ ok: false, msg: res.message });
      }
    } catch (e) {
      testAbortRef.current = null;
      setTestingStatus(null);
      setTestResult({ ok: false, msg: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  };

  const finishOnboarding = async () => {
    await updateSettings({ onboardingCompleted: true });
  };

  const NextArrow = isRtl ? ArrowLeft : ArrowRight;
  const BackArrow = isRtl ? ArrowRight : ArrowLeft;

  return (
    <div dir={t.dir} className="flex min-h-0 flex-1 flex-col bg-surface text-xs">
      {/* Top Banner + Language Quick Toggle + Stepper */}
      <div
        data-tauri-drag-region
        className="shrink-0 select-none border-b border-black/10 bg-surface-elevated/60 px-5 py-3.5 dark:border-white/10"
      >
        <div data-tauri-drag-region className="flex items-center justify-between gap-2">
          <div data-tauri-drag-region className="flex items-center gap-2.5">
            <div className="pointer-events-none flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <Sparkles className="h-5 w-5" />
            </div>
            <div className="pointer-events-none">
              <h1 className="text-sm font-bold text-ink">{o.welcome}</h1>
              <p className="text-[11px] text-ink-secondary">{o.stepProgress(step)}</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Instant Language Toggle (auto RTL / LTR) */}
            <div className="flex rounded-lg border border-black/10 bg-surface p-0.5 text-[10px] dark:border-white/10">
              <button
                type="button"
                onClick={() => updateSettings({ language: 'he' })}
                className={`rounded-md px-2 py-0.5 font-medium ${
                  settings.language === 'he' ? 'bg-accent text-white' : 'text-ink-secondary'
                }`}
              >
                עברית
              </button>
              <button
                type="button"
                onClick={() => updateSettings({ language: 'en' })}
                className={`rounded-md px-2 py-0.5 font-medium ${
                  settings.language === 'en' ? 'bg-accent text-white' : 'text-ink-secondary'
                }`}
              >
                EN
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Scrollable Step Body */}
      <div className="flex-1 overflow-y-auto px-5 py-4">
        {step === 1 && (
          <div className="space-y-3">
            <div>
              <div className="text-sm font-semibold text-ink">{o.step1Title}</div>
              <p className="mt-0.5 text-[11px] text-ink-secondary">{o.step1Sub}</p>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setChoice('subscription')}
                className={`group flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-start transition ${
                  choice === 'subscription'
                    ? 'border-accent bg-accent-soft/70 shadow-[0_0_0_1px_rgba(99,102,241,0.35),0_8px_24px_-12px_rgba(99,102,241,0.55)]'
                    : 'border-black/10 bg-surface-elevated hover:-translate-y-px hover:border-accent/40 dark:border-white/10'
                }`}
              >
                <div
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition ${
                    choice === 'subscription' ? 'bg-accent text-white' : 'bg-accent-soft text-accent'
                  }`}
                >
                  <ShieldCheck className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-semibold text-ink">{settings.language === 'he' ? 'חשבון מנוי (CLI)' : 'Subscription account (CLI)'}</span>
                    {<span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-400">{settings.language === 'he' ? 'מומלץ' : 'Recommended'}</span>}
                  </div>
                  <div className="mt-0.5 text-[10.5px] leading-snug text-ink-secondary">{settings.language === 'he' ? 'בלי טוקנים: משתמשים במנוי שכבר יש לכם, דרך ה-CLI של הספק.' : 'No tokens: use the plan you already pay for, through the provider\'s CLI.'}</div>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {['Claude', 'ChatGPT', 'Gemini'].map((c) => (
                      <span
                        key={c}
                        className="rounded-full bg-black/5 px-1.5 py-px text-[9.5px] font-medium text-ink-secondary dark:bg-white/[0.07]"
                      >
                        {c}
                      </span>
                    ))}
                  </div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => { if (choice !== 'google' && choice !== 'other_api') setChoice('google'); }}
                className={`group flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-start transition ${
                  (choice === 'google' || choice === 'other_api')
                    ? 'border-accent bg-accent-soft/70 shadow-[0_0_0_1px_rgba(99,102,241,0.35),0_8px_24px_-12px_rgba(99,102,241,0.55)]'
                    : 'border-black/10 bg-surface-elevated hover:-translate-y-px hover:border-accent/40 dark:border-white/10'
                }`}
              >
                <div
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition ${
                    (choice === 'google' || choice === 'other_api') ? 'bg-accent text-white' : 'bg-accent-soft text-accent'
                  }`}
                >
                  <KeyRound className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-semibold text-ink">{settings.language === 'he' ? 'מפתח API (טוקן)' : 'API key (token)'}</span>
                  </div>
                  <div className="mt-0.5 text-[10.5px] leading-snug text-ink-secondary">{settings.language === 'he' ? 'מדביקים מפתח API ומשלמים לפי שימוש. מתאים לכל ספק.' : 'Paste an API key and pay per use. Works with any provider.'}</div>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {['Gemini', 'OpenAI', 'Claude', 'OpenRouter', 'DeepSeek'].map((c) => (
                      <span
                        key={c}
                        className="rounded-full bg-black/5 px-1.5 py-px text-[9.5px] font-medium text-ink-secondary dark:bg-white/[0.07]"
                      >
                        {c}
                      </span>
                    ))}
                  </div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => setChoice('ollama')}
                className={`group flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-start transition ${
                  choice === 'ollama'
                    ? 'border-accent bg-accent-soft/70 shadow-[0_0_0_1px_rgba(99,102,241,0.35),0_8px_24px_-12px_rgba(99,102,241,0.55)]'
                    : 'border-black/10 bg-surface-elevated hover:-translate-y-px hover:border-accent/40 dark:border-white/10'
                }`}
              >
                <div
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition ${
                    choice === 'ollama' ? 'bg-accent text-white' : 'bg-accent-soft text-accent'
                  }`}
                >
                  <Cpu className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-semibold text-ink">{settings.language === 'he' ? 'AI מקומי' : 'Local AI'}</span>
                  </div>
                  <div className="mt-0.5 text-[10.5px] leading-snug text-ink-secondary">{settings.language === 'he' ? '100% אופליין וחינמי על המחשב שלכם, בלי חשבון ובלי מפתח.' : '100% offline and free on your computer, no account or key.'}</div>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {['Ollama', 'LM Studio'].map((c) => (
                      <span
                        key={c}
                        className="rounded-full bg-black/5 px-1.5 py-px text-[9.5px] font-medium text-ink-secondary dark:bg-white/[0.07]"
                      >
                        {c}
                      </span>
                    ))}
                  </div>
                </div>
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            {(choice === 'google' || choice === 'other_api') && (
              <div className="space-y-1.5">
                <label className="block font-semibold text-ink">{o.chooseProvider}</label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(['gemini_apikey', ...OTHER_PROVIDERS] as ProviderId[]).map((pid) => {
                    const isGem = pid === 'gemini_apikey';
                    const active = isGem ? choice === 'google' : choice === 'other_api' && otherProvider === pid;
                    return (
                      <button
                        key={pid}
                        type="button"
                        onClick={() => {
                          if (isGem) setChoice('google');
                          else {
                            setChoice('other_api');
                            setOtherProvider(pid);
                          }
                          setTestResult(null);
                        }}
                        className={`rounded-xl border px-2 py-2 text-center text-[11.5px] font-semibold transition ${
                          active
                            ? 'border-accent bg-accent-soft text-ink ring-1 ring-accent/40'
                            : 'border-black/10 bg-surface-elevated text-ink-secondary hover:border-accent/40 dark:border-white/10'
                        }`}
                      >
                        {isGem ? 'Gemini' : PROVIDER_CATALOG[pid].shortName}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {choice === 'google' && (
              <div className="space-y-3.5">
                {/* Unified 2-mode Google / Gemini Switcher (Direct API Key vs Google Cloud OAuth) */}
                <div className="grid grid-cols-2 gap-1 rounded-xl border border-black/10 bg-surface-elevated p-1 dark:border-white/10">
                  <button
                    type="button"
                    onClick={() => {
                      setGoogleMode('apikey');
                      setTestResult(null);
                    }}
                    className={`rounded-lg px-2 py-2 text-[11px] font-semibold transition ${
                      googleMode === 'apikey'
                        ? 'bg-accent text-white shadow-sm'
                        : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    Gemini API Key
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setGoogleMode('cloud_oauth');
                      setTestResult(null);
                    }}
                    className={`rounded-lg px-2 py-2 text-[11px] font-semibold transition ${
                      googleMode === 'cloud_oauth'
                        ? 'bg-accent text-white shadow-sm'
                        : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    Google Cloud OAuth
                  </button>
                </div>

                {googleMode === 'apikey' && (
                  <div className="space-y-3">
                    <div>
                      <div className="flex items-center gap-1.5 text-sm font-semibold text-ink">
                        <KeyRound className="h-4 w-4 text-accent" />
                        <span>{o.enterTokenTitle('Gemini')}</span>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-ink-secondary">
                        {o.enterGeminiDesc}
                      </p>
                    </div>

                    {PROVIDER_CATALOG.gemini_apikey.helpUrl && (
                      <button
                        type="button"
                        onClick={() => openExternal(PROVIDER_CATALOG.gemini_apikey.helpUrl!)}
                        className="flex w-full items-center justify-between gap-2 rounded-xl border border-accent/30 bg-accent-soft/50 px-3.5 py-2.5 text-start text-xs font-medium text-accent transition hover:bg-accent-soft"
                      >
                        <span>{o.getGeminiKeyBtn}</span>
                        <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                      </button>
                    )}

                    <div className="space-y-1.5">
                      <label className="block font-semibold text-ink">{o.tokenLabel}</label>
                      <div className="flex items-center gap-1.5 rounded-xl border border-black/15 bg-surface-elevated px-2.5 py-1.5 focus-within:border-accent dark:border-white/15">
                        <input
                          type={showKey ? 'text' : 'password'}
                          dir="ltr"
                          autoFocus
                          value={apiKey}
                          onChange={(e) => setApiKey(e.target.value)}
                          placeholder={o.geminiPlaceholder}
                          className="flex-1 bg-transparent py-1 font-mono text-xs text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowKey((v) => !v)}
                          className="rounded-lg p-1.5 text-ink-secondary hover:bg-white/10 hover:text-ink"
                        >
                          {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={handlePasteFromClipboard}
                          className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2 py-1 text-[11px] font-medium text-ink hover:bg-accent hover:text-white"
                        >
                          <ClipboardPaste className="h-3 w-3" />
                          <span>{o.paste}</span>
                        </button>
                      </div>
                      {clipboardAutoFilled && (
                        <div className="rounded-lg bg-emerald-500/15 px-2.5 py-1.5 text-[11px] text-emerald-400">
                          {settings.language === 'he'
                            ? 'זיהינו מפתח Gemini מהלוח והדבקנו אותו אוטומטית! לחץ בדוק חיבור והמשך.'
                            : 'Detected a Gemini API key from your clipboard and pasted it automatically!'}
                        </div>
                      )}
                      <div className="flex items-center gap-1.5 text-[11px] text-ink-muted">
                        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        <span>{o.secureNote}</span>
                      </div>
                    </div>
                  </div>
                )}

                {googleMode === 'cloud_oauth' && (
                  <div className="space-y-3">
                    <div>
                      <div className="text-sm font-semibold text-ink">{o.oauthStepTitle}</div>
                      <p className="mt-1 text-[11px] leading-relaxed text-ink-secondary">
                        {o.oauthStepDesc}
                      </p>
                    </div>

                    <div className="space-y-3">
                      <div className="space-y-1">
                        <label className="block font-semibold text-ink">Google OAuth Client ID</label>
                        <input
                          type="text"
                          dir="ltr"
                          autoFocus
                          value={clientId}
                          onChange={(e) => setClientId(e.target.value)}
                          placeholder="1234567890-xxxx.apps.googleusercontent.com"
                          className="w-full rounded-xl border border-black/15 bg-surface-elevated px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none dark:border-white/15"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="block font-semibold text-ink">
                          Client Secret{' '}
                          <span className="font-normal text-ink-muted">{o.optional}</span>
                        </label>
                        <input
                          type="password"
                          dir="ltr"
                          value={clientSecret}
                          onChange={(e) => setClientSecret(e.target.value)}
                          placeholder="GOCSPX-..."
                          className="w-full rounded-xl border border-black/15 bg-surface-elevated px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none dark:border-white/15"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {choice === 'other_api' && (
              <>
                <div>
                  <div className="text-sm font-semibold text-ink">
                    {o.enterTokenTitle(resolvedMeta.shortName)}
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-ink-secondary">
                    {o.enterOtherDesc(resolvedMeta.shortName)}
                  </p>
                </div>

                {resolvedMeta.helpUrl && (
                  <button
                    type="button"
                    onClick={() => openExternal(resolvedMeta.helpUrl!)}
                    className="flex w-full items-center justify-between gap-2 rounded-xl border border-accent/30 bg-accent-soft/50 px-3.5 py-2.5 text-start text-xs font-medium text-accent transition hover:bg-accent-soft"
                  >
                    <span>{o.getOtherKeyBtn(resolvedMeta.shortName)}</span>
                    <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                  </button>
                )}

                <div className="space-y-1.5">
                  <label className="block font-semibold text-ink">{o.tokenLabel}</label>
                  <div className="flex items-center gap-1.5 rounded-xl border border-black/15 bg-surface-elevated px-2.5 py-1.5 focus-within:border-accent dark:border-white/15">
                    <input
                      type={showKey ? 'text' : 'password'}
                      dir="ltr"
                      autoFocus
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={o.otherPlaceholder}
                      className="flex-1 bg-transparent py-1 font-mono text-xs text-ink placeholder:font-sans placeholder:text-ink-muted focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey((v) => !v)}
                      className="rounded-lg p-1.5 text-ink-secondary hover:bg-white/10 hover:text-ink"
                    >
                      {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={handlePasteFromClipboard}
                      className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2 py-1 text-[11px] font-medium text-ink hover:bg-accent hover:text-white"
                    >
                      <ClipboardPaste className="h-3 w-3" />
                      <span>{o.paste}</span>
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-ink-muted">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    <span>{o.secureNote}</span>
                  </div>
                </div>
              </>
            )}

            {choice === 'subscription' && (
              <>
                <div>
                  <div className="text-sm font-semibold text-ink">
                    {settings.language === 'he' ? 'התחברות דרך המנוי' : 'Connect with your subscription'}
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-ink-secondary">
                    {settings.language === 'he'
                      ? 'בחר ספק. SunSync מפעיל את ה-CLI שלו שכבר מחובר אצלך; הוא לא רואה סיסמאות או טוקנים.'
                      : 'Pick a provider. SunSync runs its CLI that you are already signed in to; it never sees passwords or tokens.'}
                  </p>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {SUB_PROVIDERS.map((pid) => (
                    <button
                      key={pid}
                      type="button"
                      onClick={() => {
                        setSubProvider(pid);
                        setTestResult(null);
                      }}
                      className={`rounded-xl border px-2 py-2 text-center text-[11px] font-semibold transition ${
                        subProvider === pid
                          ? 'border-accent bg-accent-soft text-ink ring-1 ring-accent/40'
                          : 'border-black/10 bg-surface-elevated text-ink-secondary hover:border-accent/40 dark:border-white/10'
                      }`}
                    >
                      {pid === 'claude_cli' ? 'Claude' : pid === 'codex_cli' ? 'ChatGPT' : 'Gemini'}
                    </button>
                  ))}
                </div>
                <div className="space-y-1.5 rounded-xl border border-accent/25 bg-surface-elevated p-3 text-[11px]">
                  <div className="font-semibold text-ink">
                    {settings.language === 'he' ? 'התקנה והתחברות חד-פעמית:' : 'One-time install and sign-in:'}
                  </div>
                  <CliCommands isHe={(settings.language === 'he')} steps={[...(resolvedMeta.cliCommands?.install ? [{ label: ((settings.language === 'he') ? 'התקנה' : 'Install'), cmd: resolvedMeta.cliCommands.install }] : []), { label: ((settings.language === 'he') ? 'התחברות' : 'Sign in'), cmd: resolvedMeta.cliCommands?.login ?? '' }]} />
                  <p className="text-ink-secondary">
                    {settings.language === 'he'
                      ? 'אחרי ההתחברות לחץ "בדוק חיבור והמשך". בדוק שהשימוש תואם לתנאי המנוי שלך.'
                      : 'After signing in, click Check connection & continue. Check that this use fits your plan\'s terms.'}
                  </p>
                </div>
              </>
            )}

            {choice === 'ollama' && (
              <>
                <div>
                  <div className="text-sm font-semibold text-ink">{o.ollamaStepTitle}</div>
                  <p className="mt-1 text-[11px] leading-relaxed text-ink-secondary">
                    {o.ollamaStepDesc}
                  </p>
                </div>

                {/* Clear step-by-step Local Server setup guide */}
                <div className="space-y-2.5 rounded-xl border border-accent/25 bg-surface-elevated p-3 text-[11px]">
                  <div className="font-semibold text-ink">
                    {settings.language === 'he'
                      ? 'איך להקים שרת AI מקומי ב-2 דקות (100% חינם ואופליין):'
                      : 'How to set up a local AI server in 2 minutes (100% free & offline):'}
                  </div>
                  <ol className="list-decimal space-y-2 ps-4 text-ink-secondary">
                    <li>
                      <span>
                        {settings.language === 'he'
                          ? 'הורד והתקן את Ollama ל-Windows:'
                          : 'Download and install Ollama for Windows:'}
                      </span>{' '}
                      <button
                        type="button"
                        onClick={() => openExternal('https://ollama.com/download')}
                        className="inline-flex items-center gap-1 font-medium text-accent underline underline-offset-2 hover:text-accent-hover"
                      >
                        <span>ollama.com/download</span>
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    </li>
                    <li className="space-y-1.5">
                      <div>
                        {settings.language === 'he'
                          ? 'פתח PowerShell / טרמינל והרץ פקודה אחת להורדת מודל שתומך גם בצילומי מסך:'
                          : 'Open PowerShell / Terminal and run one command to download a vision-capable model:'}
                      </div>
                      <div
                        dir="ltr"
                        className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#0b0d12] px-2.5 py-1.5 font-mono text-[11px] text-indigo-300"
                      >
                        <code>ollama pull qwen2.5vl:7b</code>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText('ollama pull qwen2.5vl:7b');
                            setCopiedCmd(true);
                            setTimeout(() => setCopiedCmd(false), 1800);
                          }}
                          className="inline-flex shrink-0 items-center gap-1 rounded bg-white/10 px-2 py-0.5 font-sans text-[10px] text-slate-200 hover:bg-accent hover:text-white"
                        >
                          {copiedCmd ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                          <span>
                            {copiedCmd
                              ? settings.language === 'he'
                                ? 'הועתק'
                                : 'Copied'
                              : settings.language === 'he'
                                ? 'העתק'
                                : 'Copy'}
                          </span>
                        </button>
                      </div>
                      <div className="text-[10px] text-ink-muted">
                        {settings.language === 'he'
                          ? 'טיפ: למחשב חזק עם כרטיס מסך 12GB+ אפשר גם ollama pull gemma3:12b.'
                          : 'Tip: For 12GB+ VRAM GPUs, you can also run ollama pull gemma3:12b.'}
                      </div>
                    </li>
                    <li>
                      {settings.language === 'he'
                        ? 'Ollama רץ אוטומטית ברקע בכתובת שלמטה (אפשר להשתמש גם ב-LM Studio דרך Developer → Start Server בפורט 1234). לחץ "בדוק חיבור והמשך".'
                        : 'Ollama runs automatically in the background on the URL below (or use LM Studio → Developer → Start Server on port 1234). Click "Test & Continue".'}
                    </li>
                  </ol>
                </div>

                <div className="space-y-1.5">
                  <label className="block font-semibold text-ink">{o.ollamaUrlLabel}</label>
                  <input
                    type="text"
                    dir="ltr"
                    autoFocus
                    value={ollamaUrl}
                    onChange={(e) => setOllamaUrl(e.target.value)}
                    placeholder="http://127.0.0.1:11434"
                    className="w-full rounded-xl border border-black/15 bg-surface-elevated px-3 py-2 font-mono text-xs text-ink focus:border-accent focus:outline-none dark:border-white/15"
                  />
                </div>

                {detectedOllamaModels.length > 0 && (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-[11px] text-emerald-300">
                    {o.modelsFound(
                      detectedOllamaModels.length,
                      detectedOllamaModels.slice(0, 4).join(', ')
                    )}
                  </div>
                )}
              </>
            )}

          </div>
        )}

        {step === 3 && (
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-emerald-300">
              <CheckCircle2 className="h-5 w-5 shrink-0" />
              <div>
                <div className="font-semibold">{o.connectedOk(resolvedMeta.shortName)}</div>
                <div className="text-[11px] opacity-85">{o.almostReady}</div>
              </div>
            </div>

            <div className="space-y-2 rounded-xl border border-black/10 bg-surface-elevated p-3 dark:border-white/10">
              <div className="text-[12px] font-semibold text-ink">{o.hotkeyLabel}</div>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 rounded-lg border border-black/10 bg-surface px-3 py-1.5 dark:border-white/10">
                  <span className="text-[11px] font-medium text-ink">
                    {settings.language === 'he' ? 'לכידת מסך' : 'Capture Screen'}
                  </span>
                  <div dir="ltr" className="flex items-center gap-1">
                    {formatShortcutKeys(settings.hotkey).map((key, idx, arr) => (
                      <React.Fragment key={`${key}-${idx}`}>
                        <kbd className="rounded-md border border-black/15 bg-surface-elevated px-1.5 py-0.5 font-mono text-[11px] font-semibold text-ink shadow-sm dark:border-white/15">
                          {key}
                        </kbd>
                        {idx < arr.length - 1 && (
                          <span className="text-[10px] text-ink-muted">+</span>
                        )}
                      </React.Fragment>
                    ))}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-black/10 bg-surface px-3 py-1.5 dark:border-white/10">
                  <span className="text-[11px] font-medium text-ink">
                    {settings.language === 'he' ? 'פתיחה / הסתרה של הצ׳אט' : 'Open / Hide Chat'}
                  </span>
                  <div dir="ltr" className="flex items-center gap-1">
                    {formatShortcutKeys(settings.toggleHotkey).map((key, idx, arr) => (
                      <React.Fragment key={`${key}-${idx}`}>
                        <kbd className="rounded-md border border-black/15 bg-surface-elevated px-1.5 py-0.5 font-mono text-[11px] font-semibold text-ink shadow-sm dark:border-white/15">
                          {key}
                        </kbd>
                        {idx < arr.length - 1 && (
                          <span className="text-[10px] text-ink-muted">+</span>
                        )}
                      </React.Fragment>
                    ))}
                  </div>
                </div>
              </div>
              <label className="flex cursor-pointer select-none items-center gap-2 text-[10.5px] text-ink-secondary hover:text-ink">
                <input
                  type="checkbox"
                  checked={customizeHotkey}
                  onChange={(e) => setCustomizeHotkey(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-black/20 accent-accent dark:border-white/20"
                />
                <span>
                  {settings.language === 'he'
                    ? 'שנה קיצור ברירת מחדל (אופציונלי)'
                    : 'Customize default capture shortcut (optional)'}
                </span>
              </label>

              {customizeHotkey && (
                <div className="space-y-2 border-t border-black/10 pt-2.5 dark:border-white/10">
                  <div className="flex flex-wrap gap-1.5">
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
                  <input
                    type="text"
                    dir="ltr"
                    value={settings.hotkey}
                    onChange={(e) => updateSettings({ hotkey: e.target.value })}
                    className="w-full rounded-lg border border-black/10 bg-surface px-2.5 py-1.5 font-mono text-[11px] text-ink dark:border-white/10"
                  />
                </div>
              )}
            </div>

            <div className="rounded-xl border border-accent/25 bg-accent-soft/40 p-2.5 text-[10.5px] leading-snug text-ink-secondary">
              <strong className="text-ink">{o.companionTipTitle}</strong>{' '}
              {o.companionTipBody(settings.companionPort)}
            </div>
          </div>
        )}
      </div>

      {/* Pinned status strip: the verification result must be visible without scrolling */}
      {step === 2 && (testingStatus || testResult) && (
        <div className="shrink-0 space-y-2 px-5 pb-2">
            {testingStatus && (
            <div className="flex items-center gap-2 rounded-xl border border-accent/30 bg-accent-soft/60 p-3 text-[11px] text-ink">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent" />
              <span>{testingStatus}</span>
            </div>
          )}

          {testResult && (
            <div
              className={`flex items-start gap-2 rounded-xl p-3 text-[11px] ${
                testResult.ok
                  ? 'border border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                  : 'border border-rose-500/30 bg-rose-500/15 text-rose-300'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              ) : (
                <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              )}
              <span className="break-words">{testResult.msg}</span>
            </div>
          )}
        </div>
      )}

      {/* Fixed Bottom Action Bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-black/10 bg-surface-elevated/60 px-5 py-3 dark:border-white/10">
        {step === 1 && (
          <>
            <button
              type="button"
              onClick={finishOnboarding}
              className="text-ink-muted transition hover:text-ink"
            >
              {o.skip}
            </button>
            <button
              type="button"
              onClick={handleGoToStep2}
              className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-5 py-2 font-medium text-white shadow-sm transition hover:bg-accent-hover"
            >
              <span>{o.next}</span>
              <NextArrow className="h-3.5 w-3.5" />
            </button>
          </>
        )}

        {step === 2 && (
          <>
            <button
              type="button"
              onClick={() => {
                testAbortRef.current?.abort();
                setTesting(false);
                setTestingStatus(null);
                setTestResult(null);
                setStep(1);
              }}
              className="inline-flex items-center gap-1 text-ink-secondary transition hover:text-ink"
            >
              <BackArrow className="h-3.5 w-3.5" />
              <span>{o.back}</span>
            </button>
            <div className="flex items-center gap-2">
              {testing && (
                <button
                  type="button"
                  onClick={handleCancelTest}
                  className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-2 font-medium text-rose-300 transition hover:bg-rose-500 hover:text-white"
                >
                  {settings.language === 'he' ? 'ביטול' : 'Cancel'}
                </button>
              )}
              <button
                type="button"
                disabled={testing}
                onClick={handleConnectAndVerify}
                className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-5 py-2 font-medium text-white shadow-sm transition hover:bg-accent-hover disabled:opacity-50"
              >
                {testing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                <span>
                  {choice === 'google' && googleMode !== 'apikey'
                    ? o.signInGoogleBtn
                    : o.verifyAndContinue}
                </span>
              </button>
            </div>
          </>
        )}

        {step === 3 && (
          <>
            <button
              type="button"
              onClick={() => setStep(2)}
              className="inline-flex items-center gap-1 text-ink-secondary transition hover:text-ink"
            >
              <BackArrow className="h-3.5 w-3.5" />
              <span>{o.back}</span>
            </button>
            <button
              type="button"
              onClick={finishOnboarding}
              className="rounded-xl bg-accent px-5 py-2 font-medium text-white shadow-sm transition hover:bg-accent-hover"
            >
              {o.finishBtn}
            </button>
          </>
        )}
      </div>
    </div>
  );
};
