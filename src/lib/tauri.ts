import { invoke } from '@tauri-apps/api/core';
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  AppRuntimeInfo,
  AttachmentRecord,
  CompanionSessionRecord,
  CompanionStatus,
  ConversationRecord,
  DiagnosticExport,
  GoogleAuthStatus,
  MessageRecord,
  NormalizedRegion,
  PenHardwareInfo,
  PenSetupResult,
  ProcessedScreenshot,
  UpdateInfo,
} from '@shared/types';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export interface ProxyRequestPayload {
  requestId: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
  googleOAuthClientId?: string;
  timeoutMs?: number;
  idleTimeoutMs?: number;
}

export interface ProxySimpleResponse {
  status: number;
  body: string;
}

export interface StreamChunkEvent {
  requestId: string;
  chunk: string | null;
  done: boolean;
  status: number | null;
  error: string | null;
}

type CliDetectResult = {
  found: boolean;
  path: string | null;
  version: string | null;
  loggedIn: boolean | null;
};
const CLI_DETECT_TTL_MS = 15_000;
const AGY_STATUS_KEY = 'sunsync.agy.status';
const cliDetectCache = new Map<string, { at: number; promise: Promise<CliDetectResult> }>();

export const tauriApi = {
  // Runtime
  getRuntimeInfo: (): Promise<AppRuntimeInfo> =>
    isTauriRuntime()
      ? invoke('get_app_runtime_info')
      : Promise.resolve({ isPortable: false, dataDir: 'browser-preview', version: '1.1.3' }),

  // Window control
  showMainPanel: (stealFocus?: boolean) =>
    isTauriRuntime()
      ? invoke<void>('show_main_panel', { stealFocus: stealFocus ?? true })
      : Promise.resolve(),
  hideMainPanel: () => (isTauriRuntime() ? invoke<void>('hide_main_panel') : Promise.resolve()),
  /** `auto` = programmatic focus, which must never pull focus from a fullscreen app. */
  activateMainPanelForInput: (auto = false) =>
    isTauriRuntime() ? invoke<void>('activate_main_panel_for_input', { auto }) : Promise.resolve(),
  returnToFullscreenHud: () =>
    isTauriRuntime() ? invoke<void>('return_to_fullscreen_hud') : Promise.resolve(),
  getKeyboardLanguage: (): Promise<{ code: string; label: string }> =>
    isTauriRuntime()
      ? invoke<{ code: string; label: string }>('get_keyboard_language')
      : Promise.resolve({ code: 'he', label: 'עב' }),
  cycleKeyboardLanguage: (): Promise<{ code: string; label: string }> =>
    isTauriRuntime()
      ? invoke<{ code: string; label: string }>('cycle_keyboard_language')
      : Promise.resolve({ code: 'en', label: 'EN' }),
  startWindowsVoiceTyping: () =>
    isTauriRuntime() ? invoke<void>('start_windows_voice_typing') : Promise.resolve(),
  minimizeMainPanel: () => (isTauriRuntime() ? invoke<void>('minimize_main_panel') : Promise.resolve()),
  toggleMainPanel: () => (isTauriRuntime() ? invoke<void>('toggle_main_panel') : Promise.resolve()),
  setExcludeFromCapture: (exclude: boolean) =>
    isTauriRuntime() ? invoke<void>('set_exclude_from_capture', { exclude }) : Promise.resolve(),
  setPanelDockPosition: (dock: 'left' | 'center' | 'right') =>
    isTauriRuntime() ? invoke<void>('set_panel_dock_position', { dock }) : Promise.resolve(),
  startResizeWindow: (direction: 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw') =>
    isTauriRuntime() ? invoke<void>('start_resize_window', { direction }) : Promise.resolve(),
  startMoveWindow: () =>
    isTauriRuntime() ? invoke<void>('start_resize_window', { direction: 'move' }) : Promise.resolve(),
  openImageViewer: (params: {
    src: string;
    title?: string;
    theme?: 'dark' | 'light';
    dock?: 'left' | 'center' | 'right';
    /** Markdown to preview as a document instead of a picture. */
    document?: string;
  }) =>
    isTauriRuntime()
      ? invoke<void>('open_image_viewer', {
          src: params.src,
          title: params.title ?? null,
          theme: params.theme ?? 'dark',
          dock: params.dock ?? 'left',
          document: params.document ?? null,
        })
      : Promise.resolve(),
  closeImageViewer: () =>
    isTauriRuntime() ? invoke<void>('close_image_viewer') : Promise.resolve(),

  /** Brings the touched floating window (chat or pinned image) to the front. */
  raisePanel: () => (isTauriRuntime() ? invoke<void>('raise_panel') : Promise.resolve()),

  // Saving, clipboard & documents
  saveFile: (dataBase64: string, suggestedName: string) =>
    isTauriRuntime()
      ? invoke<string | null>('save_file_with_dialog', { dataBase64, suggestedName })
      : Promise.resolve(null),
  copyImageToClipboard: (pngBase64: string) => invoke<void>('copy_image_to_clipboard', { pngBase64 }),
  exportPdf: (markdown: string, title: string, rtl: boolean) =>
    invoke<string | null>('export_pdf', { markdown, title, rtl }),
  emit: (event: string, payload?: unknown) =>
    isTauriRuntime() ? emit(event, payload) : Promise.resolve(),

  // Screen capture
  startRegionCapture: (freeze?: boolean) =>
    isTauriRuntime()
      ? invoke<void>('start_region_capture', { freeze: freeze ?? null })
      : Promise.resolve(),
  captureFullVirtualScreen: (openPcPanel: boolean) =>
    invoke<ProcessedScreenshot>('capture_full_virtual_screen', { openPcPanel }),
  completeRegionCapture: (params: {
    region: NormalizedRegion;
    prompt?: string | null;
    actionLabel?: string | null;
    customMode: boolean;
    openPcPanel: boolean;
  }) => invoke<void>('complete_region_capture', params),
  copyRegionToClipboard: (region: NormalizedRegion) =>
    invoke<void>('copy_region_to_clipboard', { region }),
  saveRegionToFile: (region: NormalizedRegion) =>
    invoke<string | null>('save_region_to_file', { region }),
  cancelRegionCapture: () =>
    isTauriRuntime() ? invoke<void>('cancel_region_capture') : Promise.resolve(),

  // Secrets (Windows Credential Manager)
  saveSecret: (key: string, value: string) =>
    isTauriRuntime()
      ? invoke<void>('save_secret', { key, value })
      : Promise.resolve(localStorage.setItem(`dev_secret_${key}`, value)),
  deleteSecret: (key: string) =>
    isTauriRuntime()
      ? invoke<void>('delete_secret', { key })
      : Promise.resolve(localStorage.removeItem(`dev_secret_${key}`)),
  hasSecret: (key: string) =>
    isTauriRuntime()
      ? invoke<boolean>('has_secret', { key })
      : Promise.resolve(Boolean(localStorage.getItem(`dev_secret_${key}`))),

  // Google OAuth PKCE
  googleOAuthSignIn: (clientId: string, clientSecret?: string) =>
    invoke<GoogleAuthStatus>('google_oauth_sign_in', {
      clientId,
      clientSecret: clientSecret || null,
    }),
  googleOAuthStatus: (): Promise<GoogleAuthStatus> =>
    isTauriRuntime()
      ? invoke('google_oauth_status')
      : Promise.resolve({ signedIn: false, email: null, expiresAt: null }),
  googleOAuthSignOut: () =>
    isTauriRuntime() ? invoke<void>('google_oauth_sign_out') : Promise.resolve(),
  openRouterOAuthSignIn: () =>
    isTauriRuntime() ? invoke<boolean>('openrouter_oauth_sign_in') : Promise.resolve(false),

  // CORS-free AI proxy
  aiProxyRequest: (req: ProxyRequestPayload) => invoke<ProxySimpleResponse>('ai_proxy_request', { req }),
  aiProxyStream: (req: ProxyRequestPayload) => invoke<void>('ai_proxy_stream', { req }),
  runPlatformSelftest: (full: boolean): Promise<string[]> =>
    isTauriRuntime() ? invoke<string[]>('run_platform_selftest', { full }) : Promise.resolve([]),
  cliListModels: (
    cli: string
  ): Promise<Array<{ id: string; label: string; supportsVision: boolean }>> =>
    isTauriRuntime() ? invoke('cli_list_models', { cli }) : Promise.resolve([]),
  updateCheck: (): Promise<UpdateInfo | null> =>
    isTauriRuntime() ? invoke<UpdateInfo | null>('update_check') : Promise.resolve(null),
  updateInstall: (): Promise<void> => invoke<void>('update_install'),
  cliLogout: (cli: string): Promise<void> =>
    invoke<void>('cli_logout', { cli }).finally(() => cliDetectCache.delete(cli)),
  /**
   * Background callers share one result for a few seconds (several parts of the app ask at start-up,
   * and every ask launches real processes). Pass fresh=true for explicit user checks.
   */
  cliDetect: (cli: string, fresh = false): Promise<CliDetectResult> => {
    if (!isTauriRuntime()) {
      return Promise.resolve({ found: false, path: null, version: null, loggedIn: null });
    }
    // agy (Gemini CLI) starts its own background updater in a new console, which makes Windows
    // Terminal flash a window. So background callers never launch it: they get the last result an
    // explicit check ("test connection") stored. Only fresh=true actually runs it.
    if (cli === 'agy' && !fresh) {
      try {
        const saved = localStorage.getItem(AGY_STATUS_KEY);
        if (saved) return Promise.resolve(JSON.parse(saved) as CliDetectResult);
      } catch {
        /* no saved status */
      }
      return Promise.resolve({ found: false, path: null, version: null, loggedIn: null });
    }
    const hit = cliDetectCache.get(cli);
    if (!fresh && hit && Date.now() - hit.at < CLI_DETECT_TTL_MS) return hit.promise;
    const promise = invoke<CliDetectResult>('cli_detect', { cli });
    if (cli === 'agy') {
      promise
        .then((r) => localStorage.setItem(AGY_STATUS_KEY, JSON.stringify(r)))
        .catch(() => {});
    }
    cliDetectCache.set(cli, { at: Date.now(), promise });
    promise.catch(() => cliDetectCache.delete(cli));
    return promise;
  },
  cliChatStream: (req: {
    requestId: string;
    cli: string;
    model?: string;
    systemPrompt: string;
    prompt: string;
    images: Array<{ mimeType: string; dataBase64: string }>;
    timeoutMs?: number;
    effort?: string;
  }) => invoke<void>('cli_chat_stream', { req }),
  aiProxyCancel: (requestId: string) => invoke<void>('ai_proxy_cancel', { requestId }),

  // SQLite DB
  dbGetSetting: (key: string): Promise<string | null> =>
    isTauriRuntime()
      ? invoke('db_get_setting', { key })
      : Promise.resolve(localStorage.getItem(`studylens_setting_${key}`)),
  dbSetSetting: (key: string, value: string): Promise<void> =>
    isTauriRuntime()
      ? invoke('db_set_setting', { key, value })
      : Promise.resolve(localStorage.setItem(`studylens_setting_${key}`, value)),
  dbListConversations: (limit = 100): Promise<ConversationRecord[]> =>
    isTauriRuntime() ? invoke('db_list_conversations', { limit }) : Promise.resolve([]),
  dbCreateConversation: (title: string, topic: string, summary = ''): Promise<ConversationRecord> =>
    isTauriRuntime()
      ? invoke('db_create_conversation', { title, topic, summary })
      : Promise.resolve({
          id: crypto.randomUUID(),
          title,
          topic,
          summary,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          messageCount: 0,
        }),
  dbUpdateConversation: (id: string, fields: { title?: string; topic?: string; summary?: string }) =>
    isTauriRuntime()
      ? invoke<void>('db_update_conversation', {
          id,
          title: fields.title ?? null,
          topic: fields.topic ?? null,
          summary: fields.summary ?? null,
        })
      : Promise.resolve(),
  dbDeleteConversation: (id: string) =>
    isTauriRuntime() ? invoke<void>('db_delete_conversation', { id }) : Promise.resolve(),
  dbGetMessages: (conversationId: string): Promise<MessageRecord[]> =>
    isTauriRuntime() ? invoke('db_get_messages', { conversationId }) : Promise.resolve([]),
  dbAddMessage: (params: {
    conversationId: string;
    role: string;
    content: string;
    modelUsed?: string | null;
    providerUsed?: string | null;
    attachments?: AttachmentRecord[];
  }): Promise<MessageRecord> =>
    isTauriRuntime()
      ? invoke('db_add_message', {
          conversationId: params.conversationId,
          role: params.role,
          content: params.content,
          modelUsed: params.modelUsed ?? null,
          providerUsed: params.providerUsed ?? null,
          attachments: params.attachments ?? [],
        })
      : Promise.resolve({
          id: crypto.randomUUID(),
          conversationId: params.conversationId,
          role: params.role as MessageRecord['role'],
          content: params.content,
          modelUsed: params.modelUsed ?? null,
          providerUsed: params.providerUsed ?? null,
          attachments: params.attachments ?? [],
          createdAt: Date.now(),
        }),
  dbUpdateMessageContent: (messageId: string, content: string) =>
    isTauriRuntime()
      ? invoke<void>('db_update_message_content', { messageId, content })
      : Promise.resolve(),
  dbMoveMessagesToNewChat: (messageIds: string[], newTitle: string, newTopic: string) =>
    invoke<ConversationRecord>('db_move_messages_to_new_chat', {
      messageIds,
      newTitle,
      newTopic,
    }),

  // Companion LAN Server
  companionGetStatus: (): Promise<CompanionStatus> =>
    isTauriRuntime()
      ? invoke('companion_get_status')
      : Promise.resolve({
          running: false,
          port: 17842,
          lanIp: '127.0.0.1',
          url: 'http://127.0.0.1:17842',
          pairingUrl: 'http://127.0.0.1:17842',
          pairingCode: null,
          pairingExpiresAt: null,
          connectedClients: 0,
          pairedDevicesCount: 0,
          pinEnabled: false,
          pin: null,
        }),
  companionStart: (port: number, pin?: string): Promise<CompanionStatus> =>
    invoke('companion_start', { port, pin: pin || null }),
  companionStop: (): Promise<CompanionStatus> => invoke('companion_stop'),
  companionRefreshNetwork: (): Promise<CompanionStatus> => invoke('companion_refresh_network'),
  companionListSessions: (): Promise<CompanionSessionRecord[]> =>
    isTauriRuntime() ? invoke('companion_list_sessions') : Promise.resolve([]),
  companionRevokeSession: (sessionId: string): Promise<boolean> =>
    invoke('companion_revoke_session', { sessionId }),
  companionRevokeAllSessions: (): Promise<number> => invoke('companion_revoke_all_sessions'),
  companionBroadcast: (event: Record<string, unknown>) =>
    isTauriRuntime() ? invoke<void>('companion_broadcast_stream', { event }) : Promise.resolve(),

  // Diagnostics & DB Maintenance
  diagnosticsExport: (): Promise<DiagnosticExport> => invoke('diagnostics_export'),
  dbExportConversations: (): Promise<string> => invoke('db_export_conversations'),
  dbImportConversations: (
    json: string
  ): Promise<{ conversations: number; messages: number; skippedConversations: number; invalid: number }> =>
    invoke('db_import_conversations', { json }),
  dbCheckIntegrity: (): Promise<boolean> =>
    isTauriRuntime() ? invoke('db_check_integrity') : Promise.resolve(true),

  // Autostart & Hotkey
  getAutostartEnabled: () =>
    isTauriRuntime() ? invoke<boolean>('get_autostart_enabled') : Promise.resolve(true),
  setAutostartEnabled: (enabled: boolean) =>
    isTauriRuntime() ? invoke<void>('set_autostart_enabled', { enabled }) : Promise.resolve(),
  registerCaptureHotkey: (shortcut: string) =>
    isTauriRuntime() ? invoke<void>('register_capture_hotkey', { shortcut }) : Promise.resolve(),
  registerToggleHotkey: (shortcut: string) =>
    isTauriRuntime() ? invoke<void>('register_toggle_hotkey', { shortcut }) : Promise.resolve(),

  // Windows Pen & Stylus
  detectPenHardware: (): Promise<PenHardwareInfo> =>
    isTauriRuntime()
      ? invoke('detect_pen_hardware')
      : Promise.resolve({
          detected: false,
          isIntegrated: false,
          isExternal: false,
          deviceNames: [],
          captureHelperPath: null,
          openHelperPath: null,
          startMenuShortcutPath: null,
        }),
  setupWindowsPenCapture: (openSettings = true): Promise<PenSetupResult> =>
    invoke('setup_windows_pen_capture', { openSettings }),
  openWindowsPenSettings: () =>
    isTauriRuntime() ? invoke<void>('open_windows_pen_settings') : Promise.resolve(),
  revealCaptureHelper: () =>
    isTauriRuntime() ? invoke<void>('reveal_capture_helper') : Promise.resolve(),

  // Events
  listen: <T>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> => {
    if (!isTauriRuntime()) {
      return Promise.resolve(() => {});
    }
    return listen<T>(event, (e) => cb(e.payload));
  },
};
