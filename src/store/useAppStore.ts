import { create } from 'zustand';
import {
  DEFAULT_FOLLOWUP_CHIPS_EN,
  DEFAULT_FOLLOWUP_CHIPS_HE,
  DEFAULT_QUICK_ACTIONS,
  DEFAULT_QUICK_ACTIONS_EN,
  DEFAULT_SETTINGS,
  DEFAULT_SYSTEM_PROMPT_EN,
  DEFAULT_SYSTEM_PROMPT_HE,
  type AppRuntimeInfo,
  type AppSettings,
  type AttachmentRecord,
  type ChatFontFamily,
  type CompanionStatus,
  type ConversationRecord,
  type GoogleAuthStatus,
  type MessageRecord,
  type ProcessedScreenshot,
  type ProviderId,
  type QuickActionCaptureEvent,
} from '@shared/types';

const FONT_STACKS: Record<ChatFontFamily, string> = {
  system: "'Inter', 'Heebo', 'Segoe UI', system-ui, -apple-system, sans-serif",
  segoe: "'Segoe UI', system-ui, sans-serif",
  heebo: "'Heebo', 'Segoe UI', Arial, sans-serif",
  arial: "Arial, 'Helvetica Neue', sans-serif",
  mono: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
};

function applyTypography(fontFamily: ChatFontFamily, fontSize: number) {
  if (typeof document === 'undefined') return;
  const clamped = Math.max(11, Math.min(18, Math.round(fontSize || 13)));
  document.documentElement.style.setProperty('--chat-font-size', `${clamped}px`);
  document.documentElement.style.setProperty(
    '--chat-font-family',
    FONT_STACKS[fontFamily] ?? FONT_STACKS.system
  );
}
import { applyDocumentLanguage } from '@shared/i18n';
import { tauriApi } from '@/lib/tauri';
import {
  discoverAllConfiguredModels,
  discoverModelsForProvider,
  getEffectiveModels,
  type DynamicModelMap,
} from '@/services/ai/modelDiscovery';
import { createAIProvider, streamWithPriorityFallback } from '@/services/ai/registry';
import { classifyCompletedExchange } from '@/services/ai/router';
import {
  classifyFailureCategory,
  estimateCostUsd,
  estimateTokens,
  evaluateBudgetStatus,
  isFreeOrLocalModel,
  loadUsageEntries,
  recordUsageEntry,
  summarizeUsage,
} from '@/services/ai/usageTracker';
import { PROVIDER_CATALOG, type ModelOption } from '@/services/ai/types';

export interface RoutingNotice {
  conversationId: string;
  title: string;
  topic: string;
  action: 'append' | 'create';
  messageIds: string[];
}

interface AppStoreState {
  initialized: boolean;
  runtimeInfo: AppRuntimeInfo;
  settings: AppSettings;
  dynamicModels: DynamicModelMap;
  configuredProviders: ProviderId[];
  verifiedModels: Partial<Record<ProviderId, string[]>>;
  unavailableModels: Partial<Record<ProviderId, string[]>>;
  modelsSyncing: boolean;
  googleAuth: GoogleAuthStatus;
  companionStatus: CompanionStatus;

  // Panel & modal state
  isPinned: boolean;
  historyOpen: boolean;
  settingsOpen: boolean;
  settingsInitialTab: 'providers' | 'companion' | 'capture' | 'general';
  lightboxImage: string | null;

  // Conversations & chat state
  conversations: ConversationRecord[];
  activeConversationId: string | null;
  messages: MessageRecord[];
  pendingAttachments: AttachmentRecord[];
  focusInputTrigger: number;
  /** Bumped to tell the composer to discard its unsent draft. */
  composerResetSignal: number;
  /** Saved data could not be read; nothing may be written until it loads. */
  loadFailed: boolean;

  // Streaming state
  isStreaming: boolean;
  streamingMessageId: string | null;
  streamError: string | null;
  fallbackNotice: string | null;
  routingNotice: RoutingNotice | null;
  abortController: AbortController | null;

  // Actions
  init: () => Promise<void>;
  syncModels: (providerId?: ProviderId) => Promise<void>;
  refreshConfiguredProviders: () => Promise<void>;
  recordModelProbeResults: (
    providerId: ProviderId,
    working?: string[],
    unavailable?: string[]
  ) => Promise<void>;
  setProviderDiscoveredModels: (providerId: ProviderId, models: ModelOption[]) => Promise<void>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  setProviderAndModel: (provider: ProviderId, model?: string) => Promise<void>;
  refreshGoogleAuth: () => Promise<void>;
  refreshCompanionStatus: () => Promise<void>;
  setCompanionStatus: (status: CompanionStatus) => void;
  togglePin: () => void;
  setHistoryOpen: (open: boolean) => void;
  openSettings: (tab?: 'providers' | 'companion' | 'capture' | 'general') => void;
  closeSettings: () => void;
  setLightboxImage: (src: string | null) => void;
  requestInputFocus: () => void;

  // Conversations
  refreshConversations: () => Promise<void>;
  selectConversation: (id: string) => Promise<void>;
  startNewConversation: () => void;
  renameConversation: (id: string, title: string, topic?: string) => Promise<void>;
  renameTopicFolder: (ids: string[], newTopic: string) => Promise<void>;
  deleteConversation: (id: string) => Promise<void>;
  deleteConversations: (ids: string[]) => Promise<void>;
  moveRoutedMessagesToNewChat: () => Promise<void>;
  dismissRoutingNotice: () => void;

  // Attachments & Sending
  addPendingScreenshot: (shot: ProcessedScreenshot) => void;
  removePendingAttachment: (id: string) => void;
  clearPendingAttachments: () => void;
  sendMessage: (
    prompt: string,
    opts?: {
      attachments?: AttachmentRecord[];
      useSmartRouting?: boolean;
      targetConversationId?: string;
    }
  ) => Promise<void>;
  handleCaptureCompleted: (evt: QuickActionCaptureEvent) => Promise<void>;
  regenerateResponse: (assistantMessageId: string) => Promise<void>;
  stopStreaming: () => void;
  shouldOpenPcPanelNow: () => boolean;
}

const SETTINGS_KEY = 'app_settings_v1';
const CACHED_MODELS_KEY = 'cached_models_v3';
const MODEL_ACCESS_KEY = 'model_access_v1';

const DIAGRAM_CAPABILITY_SUFFIX =
  '\n\n[UI VISUALIZATION CAPABILITY] This app natively renders ```svg and ```mermaid code blocks as crisp interactive vector graphics. NEVER draw ASCII art (no | / \\ --- text drawings). Whenever the user asks for a graph of a function/equation, coordinate plot, geometry, circuit, or illustration — output a clean, well-labeled ```svg block (with viewBox, axes, labels, and clear colors legible on dark backgrounds). Whenever the user asks for a flowchart, tree, algorithm diagram, sequence, class, or state diagram — output a valid ```mermaid block.';

const PDF_CAPABILITY_SUFFIX =
  '\n\n[PDF CAPABILITY] This app can turn your answer into a real downloadable PDF file. ONLY when the user explicitly asks for a PDF (or a file to download): reply with one very short line in the user\'s language (e.g. "קח 📄" / "Here you go 📄"), then the complete document as Markdown inside a fence of FOUR backticks tagged pdf (````pdf ... ````). Start the document with a "# Title" heading. Never say you cannot create or send files, and do not repeat the document outside the fence.';

function buildEffectiveSystemPrompt(basePrompt: string, diagramPromptEnabled: boolean): string {
  let prompt = (basePrompt || '').trim();
  if (diagramPromptEnabled && !prompt.includes('[UI VISUALIZATION CAPABILITY]')) {
    prompt += DIAGRAM_CAPABILITY_SUFFIX;
  }
  return prompt + PDF_CAPABILITY_SUFFIX;
}

/** Explains why a paid request is blocked by the monthly hard cap, or null when it may run. */
async function budgetBlockMessage(settings: AppSettings, model: string): Promise<string | null> {
  if (
    !settings.budgetCapEnabled ||
    !settings.budgetHardStop ||
    settings.monthlyBudgetUsd <= 0 ||
    isFreeOrLocalModel(settings.activeProvider, model)
  ) {
    return null;
  }
  const budget = evaluateBudgetStatus(summarizeUsage(await loadUsageEntries()), settings);
  if (!budget.shouldBlock) return null;
  const spent = budget.spentUsd.toFixed(2);
  const cap = budget.capUsd.toFixed(2);
  return settings.language === 'he'
    ? `⚠️ הגעת לתקרת ההוצאה החודשית שהגדרת ($${spent} מתוך $${cap}). הבקשה נחסמה מקומית להגנה על התקציב — ניתן לעדכן או לאפס את התקרה בהגדרות ← ספקי AI.`
    : `⚠️ Monthly spending cap reached ($${spent} of $${cap}). Request blocked locally to protect your budget — adjust or reset the cap in Settings → AI Providers.`;
}

interface StoredModelAccess {
  verified: Partial<Record<ProviderId, string[]>>;
  unavailable: Partial<Record<ProviderId, string[]>>;
}

export const useAppStore = create<AppStoreState>((set, get) => ({
  initialized: false,
  runtimeInfo: { isPortable: false, dataDir: '', version: '1.1.2' },
  settings: DEFAULT_SETTINGS,
  dynamicModels: {},
  configuredProviders: [],
  verifiedModels: {},
  unavailableModels: {},
  modelsSyncing: false,
  googleAuth: { signedIn: false, email: null, expiresAt: null },
  companionStatus: {
    running: false,
    port: 17842,
    lanIp: '127.0.0.1',
    url: 'http://127.0.0.1:17842',
    pairingUrl: 'http://127.0.0.1:17842',
    pairingExpiresAt: null,
    connectedClients: 0,
    pairedDevicesCount: 0,
    pinEnabled: false,
    pin: null,
  },

  isPinned: false,
  historyOpen: false,
  settingsOpen: false,
  settingsInitialTab: 'providers',
  lightboxImage: null,

  conversations: [],
  activeConversationId: null,
  messages: [],
  pendingAttachments: [],
  focusInputTrigger: 0,
  composerResetSignal: 0,
  loadFailed: false,

  isStreaming: false,
  streamingMessageId: null,
  streamError: null,
  fallbackNotice: null,
  routingNotice: null,
  abortController: null,

  init: async () => {
    set({ loadFailed: false });
    // A transient failure must never look like a fresh install, so retry before giving up
    const retry = async <T,>(read: () => Promise<T>): Promise<T> => {
      for (let attempt = 1; ; attempt += 1) {
        try {
          return await read();
        } catch (e) {
          if (attempt >= 4) throw e;
          await new Promise((r) => window.setTimeout(r, attempt * 400));
        }
      }
    };
    try {
      const [
        rawSettings,
        rawCachedModels,
        rawModelAccess,
        runtimeInfo,
        googleAuth,
        companionStatus,
        conversations,
      ] = await Promise.all([
        retry(() => tauriApi.dbGetSetting(SETTINGS_KEY)),
        tauriApi.dbGetSetting(CACHED_MODELS_KEY).catch(() => null),
        tauriApi.dbGetSetting(MODEL_ACCESS_KEY).catch(() => null),
        tauriApi.getRuntimeInfo().catch(() => get().runtimeInfo),
        tauriApi.googleOAuthStatus().catch(() => get().googleAuth),
        tauriApi.companionGetStatus().catch(() => get().companionStatus),
        retry(() => tauriApi.dbListConversations(100)),
      ]);

      let mergedSettings: AppSettings = { ...DEFAULT_SETTINGS };
      if (rawSettings) {
        try {
          const parsed = JSON.parse(rawSettings);
          mergedSettings = { ...DEFAULT_SETTINGS, ...parsed };
        } catch {
          // ignore malformed stored settings
        }
      }

      let cachedModels: DynamicModelMap = {};
      if (rawCachedModels) {
        try {
          cachedModels = JSON.parse(rawCachedModels) as DynamicModelMap;
        } catch {
          // ignore
        }
      }

      let verifiedModels: Partial<Record<ProviderId, string[]>> = {};
      let unavailableModels: Partial<Record<ProviderId, string[]>> = {};
      if (rawModelAccess) {
        try {
          const parsedAccess = JSON.parse(rawModelAccess) as Partial<StoredModelAccess>;
          if (parsedAccess.verified) verifiedModels = parsedAccess.verified;
          if (parsedAccess.unavailable) unavailableModels = parsedAccess.unavailable;
        } catch {
          // ignore
        }
      }

      // Migrate legacy Ctrl+Shift+Space hotkey to Ctrl+Shift+Backquote (avoids video player conflicts)
      if (mergedSettings.hotkey === 'CommandOrControl+Shift+Space') {
        mergedSettings.hotkey = 'CommandOrControl+Shift+Backquote';
        await tauriApi.dbSetSetting(SETTINGS_KEY, JSON.stringify(mergedSettings)).catch(() => {});
        await tauriApi.dbSetSetting('hotkey', mergedSettings.hotkey).catch(() => {});
        await tauriApi.registerCaptureHotkey(mergedSettings.hotkey).catch(() => {});
      }

      // Before onboarding is completed (initial launch), always show the #1 priority model for aesthetics.
      // Once the user finishes onboarding or explicitly chooses a model, their selection is preserved.
      if (!mergedSettings.onboardingCompleted) {
        const topModel = getEffectiveModels(mergedSettings.activeProvider, cachedModels)[0]?.id;
        if (topModel && mergedSettings.activeModel !== topModel) {
          mergedSettings.activeModel = topModel;
          await tauriApi.dbSetSetting(SETTINGS_KEY, JSON.stringify(mergedSettings)).catch(() => {});
        }
      }

      // Apply theme, UI style, typography & document language/direction immediately
      document.documentElement.classList.toggle('dark', mergedSettings.theme === 'dark');
      document.documentElement.dataset.uiStyle =
        mergedSettings.uiStyle === 'classic' ? 'classic' : 'glass';
      applyDocumentLanguage(mergedSettings.language);
      applyTypography(mergedSettings.chatFontFamily, mergedSettings.chatFontSize);

      // Apply exclude-from-capture window affinity
      await tauriApi.setExcludeFromCapture(mergedSettings.excludeFromCapture).catch(() => {});

      // Always start on a clean New Chat when launching the app (previous chats stay in History!)
      const activeConversationId: string | null = null;
      const messages: MessageRecord[] = [];

      set({
        initialized: true,
        runtimeInfo,
        settings: mergedSettings,
        dynamicModels: cachedModels,
        verifiedModels,
        unavailableModels,
        googleAuth,
        companionStatus,
        conversations,
        activeConversationId,
        messages,
      });

      // Detect configured providers immediately & refresh live models in background
      get()
        .refreshConfiguredProviders()
        .catch(() => {});
      get()
        .syncModels()
        .then(() => get().refreshConfiguredProviders())
        .catch(() => {});
    } catch (e) {
      console.error('Init failed:', e);
      set({ loadFailed: true });
    }
  },

  syncModels: async (providerId) => {
    set({ modelsSyncing: true });
    try {
      const { settings, dynamicModels } = get();
      let updated: DynamicModelMap = { ...dynamicModels };

      if (providerId) {
        const list = await discoverModelsForProvider(providerId, settings);
        if (list.length > 0) {
          updated[providerId] = list;
        }
      } else {
        const fresh = await discoverAllConfiguredModels(settings);
        updated = { ...updated, ...fresh };
      }

      set({ dynamicModels: updated });
      await tauriApi.dbSetSetting(CACHED_MODELS_KEY, JSON.stringify(updated)).catch(() => {});

      // Keep #1 model selected on initial launch before onboarding finishes
      const freshSettings = get().settings;
      if (!freshSettings.onboardingCompleted) {
        const topModel = getEffectiveModels(freshSettings.activeProvider, updated)[0]?.id;
        if (topModel && freshSettings.activeModel !== topModel) {
          await get().updateSettings({ activeModel: topModel });
        }
      }
    } finally {
      set({ modelsSyncing: false });
    }
  },

  refreshConfiguredProviders: async () => {
    const [hasGemini, hasOpenAI, hasAnthropic, hasOpenRouter, hasDeepSeek, googleAuth, claudeCli, codexCli, agyCli] =
      await Promise.all([
        tauriApi.hasSecret('gemini_api_key').catch(() => false),
        tauriApi.hasSecret('openai_api_key').catch(() => false),
        tauriApi.hasSecret('anthropic_api_key').catch(() => false),
        tauriApi.hasSecret('openrouter_api_key').catch(() => false),
        tauriApi.hasSecret('deepseek_api_key').catch(() => false),
        tauriApi.googleOAuthStatus().catch(() => get().googleAuth),
        tauriApi.cliDetect('claude').catch(() => ({ found: false })),
        tauriApi.cliDetect('codex').catch(() => ({ found: false })),
        tauriApi.cliDetect('agy').catch(() => ({ found: false })),
      ]);

    const dyn = get().dynamicModels;
    const configured: ProviderId[] = [];
    if (hasGemini) configured.push('gemini_apikey');
    if (googleAuth.signedIn) configured.push('gemini_oauth');
    if (hasOpenAI) configured.push('openai');
    if (hasAnthropic) configured.push('anthropic');
    if (hasOpenRouter) configured.push('openrouter');
    if (hasDeepSeek) configured.push('deepseek');
    if ((dyn.ollama?.length ?? 0) > 0) configured.push('ollama');
    if ((dyn.lmstudio?.length ?? 0) > 0) configured.push('lmstudio');
    // installed AND not known to be signed out
    const cliReady = (c: { found: boolean; loggedIn?: boolean | null }) => c.found && c.loggedIn !== false;
    if (cliReady(claudeCli)) configured.push('claude_cli');
    if (cliReady(codexCli)) configured.push('codex_cli');
    if (cliReady(agyCli)) configured.push('gemini_cli');

    set({ configuredProviders: configured, googleAuth });
  },

  recordModelProbeResults: async (providerId, working = [], unavailable = []) => {
    // Subscription CLIs: never remember models as unavailable (a quota hit is temporary)
    if (PROVIDER_CATALOG[providerId].cli) unavailable = [];
    const prevVerified = get().verifiedModels[providerId] ?? [];
    const prevUnavail = get().unavailableModels[providerId] ?? [];

    const workingSet = new Set(working);
    const unavailSet = new Set(unavailable);

    // Verified wins over unavailable; new working models go to the front
    const nextVerified: string[] = [];
    for (const id of [...working, ...prevVerified]) {
      if (id && !unavailSet.has(id) && !nextVerified.includes(id)) {
        nextVerified.push(id);
      }
    }
    const nextUnavail: string[] = [];
    for (const id of [...unavailable, ...prevUnavail]) {
      if (id && !workingSet.has(id) && !nextVerified.includes(id) && !nextUnavail.includes(id)) {
        nextUnavail.push(id);
      }
    }

    const verifiedModels = { ...get().verifiedModels, [providerId]: nextVerified };
    const unavailableModels = { ...get().unavailableModels, [providerId]: nextUnavail };
    set({ verifiedModels, unavailableModels });

    const payload: StoredModelAccess = { verified: verifiedModels, unavailable: unavailableModels };
    await tauriApi.dbSetSetting(MODEL_ACCESS_KEY, JSON.stringify(payload)).catch(() => {});
  },

  setProviderDiscoveredModels: async (providerId, models) => {
    if (!models.length) return;
    const updated: DynamicModelMap = { ...get().dynamicModels, [providerId]: models };
    set({ dynamicModels: updated });
    await tauriApi.dbSetSetting(CACHED_MODELS_KEY, JSON.stringify(updated)).catch(() => {});
  },

  updateSettings: async (patch) => {
    // Until saved settings are loaded, writing would overwrite them with defaults
    if (!get().initialized) return;
    const prev = get().settings;
    const next: AppSettings = { ...prev, ...patch };

    // When switching language, automatically swap default Quick Actions / Chips / System Prompt if unmodified
    if (patch.language && patch.language !== prev.language) {
      const toEn = patch.language === 'en';
      if (
        JSON.stringify(prev.quickActions) ===
        JSON.stringify(toEn ? DEFAULT_QUICK_ACTIONS : DEFAULT_QUICK_ACTIONS_EN)
      ) {
        next.quickActions = toEn ? DEFAULT_QUICK_ACTIONS_EN : DEFAULT_QUICK_ACTIONS;
      }
      if (
        JSON.stringify(prev.followUpChips) ===
        JSON.stringify(toEn ? DEFAULT_FOLLOWUP_CHIPS_HE : DEFAULT_FOLLOWUP_CHIPS_EN)
      ) {
        next.followUpChips = toEn ? DEFAULT_FOLLOWUP_CHIPS_EN : DEFAULT_FOLLOWUP_CHIPS_HE;
      }
      if (
        prev.systemPrompt === (toEn ? DEFAULT_SYSTEM_PROMPT_HE : DEFAULT_SYSTEM_PROMPT_EN)
      ) {
        next.systemPrompt = toEn ? DEFAULT_SYSTEM_PROMPT_EN : DEFAULT_SYSTEM_PROMPT_HE;
      }
    }

    set({ settings: next });

    document.documentElement.classList.toggle('dark', next.theme === 'dark');
    document.documentElement.dataset.uiStyle = next.uiStyle === 'classic' ? 'classic' : 'glass';
    applyDocumentLanguage(next.language);
    applyTypography(next.chatFontFamily, next.chatFontSize);

    await tauriApi.dbSetSetting(SETTINGS_KEY, JSON.stringify(next));

    // Persist key individual settings read directly by Rust startup
    if (patch.hotkey !== undefined && patch.hotkey !== prev.hotkey) {
      await tauriApi.registerCaptureHotkey(next.hotkey).catch((e) => console.error(e));
      await tauriApi.dbSetSetting('hotkey', next.hotkey);
    }
    if (patch.toggleHotkey !== undefined && patch.toggleHotkey !== prev.toggleHotkey) {
      await tauriApi.registerToggleHotkey(next.toggleHotkey).catch((e) => console.error(e));
      await tauriApi.dbSetSetting('toggle_hotkey', next.toggleHotkey);
    }
    if (patch.excludeFromCapture !== undefined) {
      await tauriApi.setExcludeFromCapture(next.excludeFromCapture).catch(() => {});
    }
    if (patch.freezeScreenOnCapture !== undefined) {
      await tauriApi.dbSetSetting('freeze_screen_on_capture', String(next.freezeScreenOnCapture));
    }
    if (patch.captureQuality !== undefined) {
      await tauriApi.dbSetSetting('capture_quality', next.captureQuality);
    }
    if (patch.panelDock !== undefined) {
      await tauriApi.dbSetSetting('panel_dock', next.panelDock);
      await tauriApi.setPanelDockPosition(next.panelDock).catch(() => {});
    }
    if (patch.autoStartEnabled !== undefined) {
      await tauriApi.setAutostartEnabled(next.autoStartEnabled).catch(() => {});
    }
    if (
      patch.companionEnabled !== undefined ||
      patch.companionPort !== undefined ||
      patch.companionPin !== undefined
    ) {
      await tauriApi.dbSetSetting('companion_enabled', String(next.companionEnabled));
      await tauriApi.dbSetSetting('companion_port', String(next.companionPort));
      await tauriApi.dbSetSetting('companion_pin', next.companionPin);

      if (next.companionEnabled) {
        const status = await tauriApi
          .companionStart(next.companionPort, next.companionPin)
          .catch(() => get().companionStatus);
        set({ companionStatus: status });
      } else {
        const status = await tauriApi.companionStop().catch(() => get().companionStatus);
        set({ companionStatus: status });
      }
    }
    if (patch.companionPcBehavior !== undefined) {
      await tauriApi.dbSetSetting('companion_pc_behavior', next.companionPcBehavior);
      await tauriApi
        .companionBroadcast({
          type: 'settings_sync',
          open_pc_when_companion_active: next.companionPcBehavior,
        })
        .catch(() => {});
    }
  },

  setProviderAndModel: async (provider, model) => {
    const models = getEffectiveModels(provider, get().dynamicModels);
    const resolvedModel = model ?? models[0]?.id ?? '';
    await get().updateSettings({
      activeProvider: provider,
      activeModel: resolvedModel,
    });
  },

  refreshGoogleAuth: async () => {
    const googleAuth = await tauriApi.googleOAuthStatus();
    set({ googleAuth });
  },

  refreshCompanionStatus: async () => {
    const companionStatus = await tauriApi.companionGetStatus();
    set({ companionStatus });
  },

  setCompanionStatus: (companionStatus) => set({ companionStatus }),

  togglePin: () => set((s) => ({ isPinned: !s.isPinned })),
  setHistoryOpen: (open) => set({ historyOpen: open }),
  openSettings: (tab = 'providers') => set({ settingsOpen: true, settingsInitialTab: tab }),
  closeSettings: () => set({ settingsOpen: false }),
  setLightboxImage: (src) => set({ lightboxImage: src }),
  requestInputFocus: () => set((s) => ({ focusInputTrigger: s.focusInputTrigger + 1 })),

  refreshConversations: async () => {
    const conversations = await tauriApi.dbListConversations(100);
    set({ conversations });
  },

  selectConversation: async (id) => {
    const messages = await tauriApi.dbGetMessages(id);
    set({
      activeConversationId: id,
      messages,
      historyOpen: false,
      streamError: null,
      routingNotice: null,
    });
  },

  startNewConversation: () => {
    set({
      activeConversationId: null,
      messages: [],
      streamError: null,
      routingNotice: null,
      historyOpen: false,
      focusInputTrigger: get().focusInputTrigger + 1,
    });
  },

  renameConversation: async (id, title, topic) => {
    await tauriApi.dbUpdateConversation(id, { title, topic });
    await get().refreshConversations();
    await tauriApi.companionBroadcast({ type: 'conversations_updated' }).catch(() => {});
  },

  renameTopicFolder: async (ids, newTopic) => {
    const clean = newTopic.trim();
    if (!clean || ids.length === 0) return;
    for (const id of ids) {
      await tauriApi.dbUpdateConversation(id, { topic: clean });
    }
    await get().refreshConversations();
    await tauriApi.companionBroadcast({ type: 'conversations_updated' }).catch(() => {});
  },

  deleteConversation: async (id) => {
    await get().deleteConversations([id]);
  },

  deleteConversations: async (ids) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    for (const id of ids) {
      await tauriApi.dbDeleteConversation(id);
    }
    const conversations = await tauriApi.dbListConversations(100);
    const active = get().activeConversationId;
    if (active && idSet.has(active)) {
      if (conversations.length > 0) {
        const msgs = await tauriApi.dbGetMessages(conversations[0].id);
        set({ conversations, activeConversationId: conversations[0].id, messages: msgs });
      } else {
        set({ conversations, activeConversationId: null, messages: [] });
      }
    } else {
      set({ conversations });
    }
    await tauriApi.companionBroadcast({ type: 'conversations_updated' }).catch(() => {});
  },

  moveRoutedMessagesToNewChat: async () => {
    const notice = get().routingNotice;
    if (!notice || notice.messageIds.length === 0) return;
    const isEn = get().settings.language === 'en';
    const conv = await tauriApi.dbMoveMessagesToNewChat(
      notice.messageIds,
      isEn ? 'New Chat' : 'שיחה חדשה',
      isEn ? 'General' : 'כללי'
    );
    const [conversations, messages] = await Promise.all([
      tauriApi.dbListConversations(100),
      tauriApi.dbGetMessages(conv.id),
    ]);
    set({
      conversations,
      activeConversationId: conv.id,
      messages,
      routingNotice: null,
    });
  },

  dismissRoutingNotice: () => set({ routingNotice: null }),

  addPendingScreenshot: (shot) => {
    const att: AttachmentRecord = {
      id: crypto.randomUUID(),
      mimeType: shot.mimeType,
      dataBase64: shot.dataBase64,
      width: shot.width,
      height: shot.height,
    };
    set((s) => ({ pendingAttachments: [...s.pendingAttachments, att] }));
  },

  removePendingAttachment: (id) =>
    set((s) => ({
      pendingAttachments: s.pendingAttachments.filter((a) => a.id !== id),
    })),

  clearPendingAttachments: () => set({ pendingAttachments: [] }),

  shouldOpenPcPanelNow: () => {
    const { settings, companionStatus } = get();
    const companionActive = companionStatus.running && companionStatus.connectedClients > 0;
    if (!companionActive) return true;
    return settings.companionPcBehavior !== 'companion_only';
  },

  handleCaptureCompleted: async (evt) => {
    // Ensure chat view is visible if user triggered capture before completing onboarding
    if (!get().settings.onboardingCompleted) {
      await get().updateSettings({ onboardingCompleted: true });
    }
    // Close settings/history overlays so the user immediately sees the captured screenshot & response
    set({ settingsOpen: false, historyOpen: false });

    const att: AttachmentRecord = {
      id: crypto.randomUUID(),
      mimeType: evt.screenshot.mimeType,
      dataBase64: evt.screenshot.dataBase64,
      width: evt.screenshot.width,
      height: evt.screenshot.height,
    };

    if (evt.customMode || !evt.prompt) {
      set((s) => ({
        pendingAttachments: [...s.pendingAttachments, att],
        focusInputTrigger: s.focusInputTrigger + 1,
      }));
      return;
    }

    // A quick action replaces whatever was half-typed
    set((s) => ({ composerResetSignal: s.composerResetSignal + 1 }));

    if (evt.openPcPanel) {
      set((s) => ({ focusInputTrigger: s.focusInputTrigger + 1 }));
    }

    await get().sendMessage(evt.prompt, {
      attachments: [att],
      useSmartRouting: get().settings.smartTopicRouting,
    });
  },

  sendMessage: async (prompt, opts) => {
    const trimmed = prompt.trim();
    const attachments = opts?.attachments ?? get().pendingAttachments;
    if (!trimmed && attachments.length === 0) return;

    // Cancel any previous in-flight stream
    get().stopStreaming();

    const { settings } = get();
    const provider = createAIProvider(settings.activeProvider, settings);
    const model = settings.activeModel;

    const capMsg = await budgetBlockMessage(settings, model);
    if (capMsg) {
      set((s) => ({
        streamError: capMsg,
        fallbackNotice: capMsg,
        messages: [
          ...s.messages,
          {
            id: `cap-${Date.now()}`,
            conversationId: s.activeConversationId ?? 'pending',
            role: 'assistant',
            content: capMsg,
            attachments: [],
            createdAt: Date.now(),
          },
        ],
      }));
      // A phone that asked must not keep waiting for an answer that will not come
      if (opts?.targetConversationId) {
        await tauriApi
          .companionBroadcast({
            type: 'stream_end',
            conversation_id: opts.targetConversationId,
            message_id: '',
            content: '',
            error: capMsg,
          })
          .catch(() => {});
      }
      return;
    }

    const displayContent = trimmed || (settings.language === 'en' ? 'Explain the attached image.' : 'הסבר את התמונה המצורפת.');
    const initialActiveId = opts?.targetConversationId ?? get().activeConversationId;
    const baseMessages =
      initialActiveId && initialActiveId === get().activeConversationId ? get().messages : [];

    // 0ms Optimistic UI update: show captured screenshot + prompt + thinking dots IMMEDIATELY
    // before any DB or topic-routing calls so the chat feels 100% instant!
    const tempUserId = `opt-u-${Date.now()}`;
    const tempAssistantId = `opt-a-${Date.now()}`;
    const nowTs = Date.now();
    const optimisticUser: MessageRecord = {
      id: tempUserId,
      conversationId: initialActiveId ?? 'pending',
      role: 'user',
      content: displayContent,
      attachments,
      createdAt: nowTs,
    };
    const optimisticAssistant: MessageRecord = {
      id: tempAssistantId,
      conversationId: initialActiveId ?? 'pending',
      role: 'assistant',
      content: '',
      modelUsed: model,
      providerUsed: settings.activeProvider,
      attachments: [],
      createdAt: nowTs + 1,
    };

    const abortController = new AbortController();

    set({
      streamError: null,
      fallbackNotice: null,
      pendingAttachments: opts?.attachments ? get().pendingAttachments : [],
      messages: [...baseMessages, optimisticUser, optimisticAssistant],
      isStreaming: true,
      streamingMessageId: tempAssistantId,
      abortController,
    });

    // 1. Resolve target conversation IMMEDIATELY (0ms pre-routing delay! Topic routing runs AFTER completion!)
    let conversationId = initialActiveId;
    let historyMessages: MessageRecord[] = [];

    if (!conversationId) {
      const fallbackTitle = (trimmed || (settings.language === 'en' ? 'New Study Chat' : 'שיחת למידה')).slice(0, 42);
      const created = await tauriApi.dbCreateConversation(
        fallbackTitle,
        settings.language === 'en' ? 'General' : 'כללי',
        ''
      );
      if (abortController.signal.aborted) return;
      conversationId = created.id;
      historyMessages = [];
    } else {
      historyMessages =
        conversationId === get().activeConversationId
          ? baseMessages
          : await tauriApi.dbGetMessages(conversationId);
      if (abortController.signal.aborted) return;
    }

    // 2. Persist user message
    const userMsg = await tauriApi.dbAddMessage({
      conversationId,
      role: 'user',
      content: displayContent,
      attachments,
    });
    if (abortController.signal.aborted) return;

    // 3. Create placeholder assistant message in DB & UI
    const assistantMsg = await tauriApi.dbAddMessage({
      conversationId,
      role: 'assistant',
      content: '',
      modelUsed: model,
      providerUsed: settings.activeProvider,
    });
    if (abortController.signal.aborted) return;

    const updatedMessages = [...historyMessages, userMsg, assistantMsg];
    const conversations = await tauriApi.dbListConversations(100);
    if (abortController.signal.aborted) return;

    set({
      conversations,
      activeConversationId: conversationId,
      messages: updatedMessages,
      isStreaming: true,
      streamingMessageId: assistantMsg.id,
      routingNotice: null,
      abortController,
    });

    // Notify Companion clients that streaming started
    await tauriApi
      .companionBroadcast({
        type: 'stream_start',
        conversation_id: conversationId,
        message_id: assistantMsg.id,
      })
      .catch(() => {});

    // 4. Stream AI response
    const streamStartedAt = performance.now();
    let accumulated = '';
    let lastBroadcastAt = 0;
    let pendingDelta = '';

    const flushCompanionDelta = () => {
      if (!pendingDelta) return;
      const chunk = pendingDelta;
      pendingDelta = '';
      lastBroadcastAt = performance.now();
      tauriApi
        .companionBroadcast({
          type: 'stream_delta',
          conversation_id: conversationId!,
          message_id: assistantMsg.id,
          delta: chunk,
        })
        .catch(() => {});
    };

    try {
      const contextWindow = [...historyMessages.slice(-12), userMsg].map((m) => ({
        role: m.role,
        content: m.content,
        attachments: m.attachments,
      }));

      const result = await streamWithPriorityFallback(
        settings.activeProvider,
        settings,
        {
          model,
          systemPrompt: buildEffectiveSystemPrompt(
            settings.systemPrompt,
            Boolean(settings.diagramPromptEnabled)
          ),
          messages: contextWindow,
          thinkingLevel: settings.thinkingLevel,
          signal: abortController.signal,
          onModelFallback: (fromModel, toModel) => {
            accumulated = '';
            pendingDelta = '';
            // Reset Companion message buffer so a mid-stream retry/fallback never concatenates onto stale partial text
            tauriApi
              .companionBroadcast({
                type: 'stream_start',
                conversation_id: conversationId,
                message_id: assistantMsg.id,
              })
              .catch(() => {});
            const isSameModelRetry = fromModel === toModel;
            set((s) => ({
              messages: s.messages.map((m) =>
                m.id === assistantMsg.id ? { ...m, content: '' } : m
              ),
              fallbackNotice: isSameModelRetry
                ? settings.language === 'he'
                  ? 'התשובה נתקעה באמצע — מנסה שוב אוטומטית...'
                  : 'Response stalled mid-stream — retrying automatically...'
                : settings.language === 'he'
                  ? `עומס/מגבלה ב-${fromModel} — עבר אוטומטית ל-${toModel}`
                  : `${fromModel} busy/restricted — switched automatically to ${toModel}`,
            }));
          },
          onToken: (delta) => {
            accumulated += delta;
            pendingDelta += delta;

            set((s) => ({
              messages: s.messages.map((m) =>
                m.id === assistantMsg.id ? { ...m, content: accumulated } : m
              ),
            }));

            // Batch Companion WebSocket broadcasts every ~40ms for smooth, ultra-light LAN sync
            if (performance.now() - lastBroadcastAt >= 40) {
              flushCompanionDelta();
            }
          },
        },
        get().dynamicModels,
        {
          verifiedModels: get().verifiedModels[settings.activeProvider],
          unavailableModels: get().unavailableModels[settings.activeProvider],
          onModelVerified: (okModel) => {
            void get().recordModelProbeResults(settings.activeProvider, [okModel], []);
          },
          onModelUnavailable: (badModel) => {
            void get().recordModelProbeResults(settings.activeProvider, [], [badModel]);
          },
        }
      );

      // Record actual provider token usage when available, falling back to local estimation
      const inputToks = result.usage?.measured
        ? result.usage.inputTokens
        : estimateTokens(displayContent) + attachments.length * 260;
      const outputToks = result.usage?.measured
        ? result.usage.outputTokens
        : estimateTokens(result.text);
      const thoughtsToks = result.usage?.thoughtsTokens ?? 0;
      void recordUsageEntry({
        timestamp: Date.now(),
        providerId: settings.activeProvider,
        model: result.modelUsed || model,
        latencyMs: Math.round(performance.now() - streamStartedAt),
        measured: Boolean(result.usage?.measured),
        inputTokens: inputToks,
        outputTokens: outputToks,
        thoughtsTokens: thoughtsToks,
        estimatedCostUsd: estimateCostUsd(
          settings.activeProvider,
          result.modelUsed || model,
          inputToks,
          outputToks,
          thoughtsToks
        ),
        failureCategory: 'none',
      });

      // If fallback succeeded on a working model, switch activeModel to it automatically!
      if (result.modelUsed && result.modelUsed !== settings.activeModel) {
        void get().updateSettings({ activeModel: result.modelUsed });
      }

      flushCompanionDelta();
      await tauriApi.dbUpdateMessageContent(assistantMsg.id, result.text);
      await tauriApi
        .companionBroadcast({
          type: 'stream_end',
          conversation_id: conversationId,
          message_id: assistantMsg.id,
          content: result.text,
          error: null,
        })
        .catch(() => {});

      set((s) => {
        const stillActive = s.abortController === abortController;
        return {
          ...(stillActive
            ? { isStreaming: false, streamingMessageId: null, abortController: null }
            : {}),
          messages: s.messages.map((m) =>
            m.id === assistantMsg.id
              ? { ...m, content: result.text, modelUsed: result.modelUsed }
              : m
          ),
        };
      });

      // 5. Post-Completion Smart Topic Routing (runs AFTER the answer finishes -> 0ms capture delay & far higher accuracy!)
      const shouldClassifyPost =
        !opts?.targetConversationId &&
        settings.smartTopicRouting &&
        result.text.trim().length > 12 &&
        (historyMessages.length === 0 || Boolean(opts?.useSmartRouting) || attachments.length > 0);

      if (shouldClassifyPost) {
        const originConvId = conversationId;
        const currentConvMeta =
          get().conversations.find((c) => c.id === originConvId) ?? null;

        void classifyCompletedExchange({
          provider,
          model: result.modelUsed || model,
          userPrompt: displayContent,
          assistantAnswer: result.text,
          currentConversation: currentConvMeta,
          previousMessages: historyMessages,
          language: settings.language,
        })
          .then(async (decision) => {
            if (historyMessages.length === 0) {
              // First turn in a brand-new chat: label it with its detected academic subject & title
              await tauriApi.dbUpdateConversation(originConvId, {
                title: decision.title,
                topic: decision.topic,
                summary: decision.summary,
              });
              const refreshed = await tauriApi.dbListConversations(100);
              set({ conversations: refreshed });
              await tauriApi
                .companionBroadcast({ type: 'conversations_updated' })
                .catch(() => {});
            } else if (decision.action === 'create') {
              // Different subject detected! Move this completed Q&A cleanly into a new titled chat
              // while keeping the previous chat safely archived in History!
              const newConv = await tauriApi.dbMoveMessagesToNewChat(
                [userMsg.id, assistantMsg.id],
                decision.title,
                decision.topic
              );
              if (decision.summary) {
                await tauriApi
                  .dbUpdateConversation(newConv.id, { summary: decision.summary })
                  .catch(() => {});
              }
              const [refreshed, newMsgs] = await Promise.all([
                tauriApi.dbListConversations(100),
                tauriApi.dbGetMessages(newConv.id),
              ]);
              if (get().activeConversationId === originConvId) {
                set({
                  conversations: refreshed,
                  activeConversationId: newConv.id,
                  messages: newMsgs,
                  routingNotice: {
                    conversationId: newConv.id,
                    title: newConv.title,
                    topic: newConv.topic,
                    action: 'create',
                    messageIds: [userMsg.id, assistantMsg.id],
                  },
                });
              } else {
                set({ conversations: refreshed });
              }
              await tauriApi
                .companionBroadcast({
                  type: 'conversation_changed',
                  conversation_id: newConv.id,
                })
                .catch(() => {});
            } else if (decision.shouldUpdateExistingMeta) {
              await tauriApi.dbUpdateConversation(originConvId, {
                title: decision.title,
                topic: decision.topic,
                summary: decision.summary,
              });
              const refreshed = await tauriApi.dbListConversations(100);
              set({ conversations: refreshed });
              await tauriApi
                .companionBroadcast({ type: 'conversations_updated' })
                .catch(() => {});
            }
          })
          .catch(() => {});
      }
    } catch (err) {
      flushCompanionDelta();
      const isAbort = err instanceof DOMException && err.name === 'AbortError';
      const errMsg = isAbort
        ? null
        : err instanceof Error
          ? err.message
          : settings.language === 'he'
            ? 'אירעה שגיאה בלתי צפויה בעת קבלת תשובה.'
            : 'An unexpected error occurred while receiving the response.';

      void recordUsageEntry({
        timestamp: Date.now(),
        providerId: settings.activeProvider,
        model,
        latencyMs: Math.round(performance.now() - streamStartedAt),
        measured: false,
        inputTokens: estimateTokens(displayContent),
        outputTokens: estimateTokens(accumulated),
        estimatedCostUsd: 0,
        failureCategory: isAbort ? 'cancelled' : classifyFailureCategory(0, errMsg || ''),
      });

      const stoppedLabel = settings.language === 'he' ? '*(בוטל)*' : '*(Cancelled)*';
      const finalText = accumulated || (errMsg ? `⚠️ ${errMsg}` : stoppedLabel);
      await tauriApi.dbUpdateMessageContent(assistantMsg.id, finalText).catch(() => {});
      await tauriApi
        .companionBroadcast({
          type: 'stream_end',
          conversation_id: conversationId,
          message_id: assistantMsg.id,
          content: finalText,
          error: errMsg,
        })
        .catch(() => {});

      set((s) => {
        const stillActive = s.abortController === abortController;
        return {
          ...(stillActive
            ? {
                isStreaming: false,
                streamingMessageId: null,
                abortController: null,
                streamError: errMsg,
              }
            : {}),
          messages: s.messages.map((m) =>
            m.id === assistantMsg.id ? { ...m, content: finalText } : m
          ),
        };
      });
    }
  },

  regenerateResponse: async (assistantMessageId) => {
    const state = get();
    const convId = state.activeConversationId;
    if (!convId) return;

    const idx = state.messages.findIndex((m) => m.id === assistantMessageId);
    if (idx <= 0) return;

    // Cancel any running stream first
    state.stopStreaming();

    const { settings } = get();
    const model = settings.activeModel;
    const contextMessages = state.messages.slice(0, idx).slice(-13);

    // Keep the existing answer on screen when the cap forbids generating a new one
    const capMsg = await budgetBlockMessage(settings, model);
    if (capMsg) {
      set({ streamError: capMsg, fallbackNotice: capMsg });
      return;
    }
    const abortController = new AbortController();

    set((s) => ({
      streamError: null,
      fallbackNotice: null,
      isStreaming: true,
      streamingMessageId: assistantMessageId,
      abortController,
      messages: s.messages.map((m) =>
        m.id === assistantMessageId
          ? { ...m, content: '', modelUsed: model, providerUsed: settings.activeProvider }
          : m
      ),
    }));

    await tauriApi.dbUpdateMessageContent(assistantMessageId, '').catch(() => {});
    await tauriApi
      .companionBroadcast({
        type: 'stream_start',
        conversation_id: convId,
        message_id: assistantMessageId,
      })
      .catch(() => {});

    let accumulated = '';
    let lastBroadcastAt = 0;
    let pendingDelta = '';

    const flushCompanionDelta = () => {
      if (!pendingDelta) return;
      const chunk = pendingDelta;
      pendingDelta = '';
      lastBroadcastAt = performance.now();
      tauriApi
        .companionBroadcast({
          type: 'stream_delta',
          conversation_id: convId,
          message_id: assistantMessageId,
          delta: chunk,
        })
        .catch(() => {});
    };

    try {
      const result = await streamWithPriorityFallback(
        settings.activeProvider,
        settings,
        {
          model,
          systemPrompt: buildEffectiveSystemPrompt(
            settings.systemPrompt,
            Boolean(settings.diagramPromptEnabled)
          ),
          thinkingLevel: settings.thinkingLevel,
          messages: contextMessages.map((m) => ({
            role: m.role,
            content: m.content,
            attachments: m.attachments,
          })),
          signal: abortController.signal,
          onModelFallback: (fromModel, toModel) => {
            accumulated = '';
            pendingDelta = '';
            // Reset Companion message buffer so a mid-stream retry/fallback never concatenates onto stale partial text
            tauriApi
              .companionBroadcast({
                type: 'stream_start',
                conversation_id: convId,
                message_id: assistantMessageId,
              })
              .catch(() => {});
            const isSameModelRetry = fromModel === toModel;
            set((s) => ({
              messages: s.messages.map((m) =>
                m.id === assistantMessageId ? { ...m, content: '' } : m
              ),
              fallbackNotice: isSameModelRetry
                ? settings.language === 'he'
                  ? 'התשובה נתקעה באמצע — מנסה שוב אוטומטית...'
                  : 'Response stalled mid-stream — retrying automatically...'
                : settings.language === 'he'
                  ? `עומס/מגבלה ב-${fromModel} — עבר אוטומטית ל-${toModel}`
                  : `${fromModel} busy/restricted — switched automatically to ${toModel}`,
            }));
          },
          onToken: (delta) => {
            accumulated += delta;
            pendingDelta += delta;
            set((s) => ({
              messages: s.messages.map((m) =>
                m.id === assistantMessageId ? { ...m, content: accumulated } : m
              ),
            }));
            if (performance.now() - lastBroadcastAt >= 40) {
              flushCompanionDelta();
            }
          },
        },
        get().dynamicModels,
        {
          verifiedModels: get().verifiedModels[settings.activeProvider],
          unavailableModels: get().unavailableModels[settings.activeProvider],
          onModelVerified: (okModel) => {
            void get().recordModelProbeResults(settings.activeProvider, [okModel], []);
          },
          onModelUnavailable: (badModel) => {
            void get().recordModelProbeResults(settings.activeProvider, [], [badModel]);
          },
        }
      );

      if (result.modelUsed && result.modelUsed !== settings.activeModel) {
        void get().updateSettings({ activeModel: result.modelUsed });
      }

      // Record usage for regenerated responses as well
      const regenIn = result.usage?.measured
        ? result.usage.inputTokens
        : estimateTokens(contextMessages.map((m) => m.content).join('\n'));
      const regenOut = result.usage?.measured
        ? result.usage.outputTokens
        : estimateTokens(result.text);
      const regenThoughts = result.usage?.thoughtsTokens ?? 0;
      void recordUsageEntry({
        timestamp: Date.now(),
        providerId: settings.activeProvider,
        model: result.modelUsed || model,
        latencyMs: 0,
        measured: Boolean(result.usage?.measured),
        inputTokens: regenIn,
        outputTokens: regenOut,
        thoughtsTokens: regenThoughts,
        estimatedCostUsd: estimateCostUsd(
          settings.activeProvider,
          result.modelUsed || model,
          regenIn,
          regenOut,
          regenThoughts
        ),
        failureCategory: 'none',
      });

      flushCompanionDelta();
      await tauriApi.dbUpdateMessageContent(assistantMessageId, result.text);
      await tauriApi
        .companionBroadcast({
          type: 'stream_end',
          conversation_id: convId,
          message_id: assistantMessageId,
          content: result.text,
          error: null,
        })
        .catch(() => {});

      set((s) => {
        const stillActive = s.abortController === abortController;
        return {
          ...(stillActive
            ? { isStreaming: false, streamingMessageId: null, abortController: null }
            : {}),
          messages: s.messages.map((m) =>
            m.id === assistantMessageId
              ? { ...m, content: result.text, modelUsed: result.modelUsed }
              : m
          ),
        };
      });
    } catch (err) {
      flushCompanionDelta();
      const isAbort = err instanceof DOMException && err.name === 'AbortError';
      const errMsg = isAbort
        ? null
        : err instanceof Error
          ? err.message
          : settings.language === 'he'
            ? 'אירעה שגיאה בעת יצירת תשובה מחדש.'
            : 'An error occurred while regenerating response.';

      const finalText =
        accumulated ||
        (errMsg ? `⚠️ ${errMsg}` : settings.language === 'he' ? '*(בוטל)*' : '*(Cancelled)*');
      await tauriApi.dbUpdateMessageContent(assistantMessageId, finalText).catch(() => {});
      await tauriApi
        .companionBroadcast({
          type: 'stream_end',
          conversation_id: convId,
          message_id: assistantMessageId,
          content: finalText,
          error: errMsg,
        })
        .catch(() => {});

      set((s) => {
        const stillActive = s.abortController === abortController;
        return {
          ...(stillActive
            ? {
                isStreaming: false,
                streamingMessageId: null,
                abortController: null,
                streamError: errMsg,
              }
            : {}),
          messages: s.messages.map((m) =>
            m.id === assistantMessageId ? { ...m, content: finalText } : m
          ),
        };
      });
    }
  },

  stopStreaming: () => {
    const { abortController: ac, streamingMessageId, settings } = get();
    if (ac) {
      ac.abort();
      const stoppedLabel = settings.language === 'he' ? '*(בוטל)*' : '*(Cancelled)*';
      set((s) => ({
        abortController: null,
        isStreaming: false,
        streamingMessageId: null,
        messages: streamingMessageId
          ? s.messages.map((m) =>
              m.id === streamingMessageId && !m.content.trim()
                ? { ...m, content: stoppedLabel }
                : m
            )
          : s.messages,
      }));
    }
  },
}));
