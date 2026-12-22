export type ProviderId =
  | 'gemini_oauth'
  | 'gemini_apikey'
  | 'openai'
  | 'anthropic'
  | 'openrouter'
  | 'deepseek'
  | 'ollama'
  | 'lmstudio'
  | 'claude_cli'
  | 'codex_cli'
  | 'gemini_cli';

export type CompanionPcBehavior = 'both' | 'companion_only' | 'ask';
/** Resolution of captures sent to the AI (see CaptureQuality in capture.rs). */
export type CaptureQuality = 'economy' | 'balanced' | 'high' | 'original';
export type PanelDockPosition = 'left' | 'center' | 'right';
export type AppLanguage = 'he' | 'en';
export type ChatFontFamily = 'system' | 'segoe' | 'heebo' | 'arial' | 'mono';
export type UiStyle = 'glass' | 'classic';
export type ThinkingLevel = 'auto' | 'low' | 'medium' | 'high' | 'xhigh';

export interface QuickActionItem {
  id: string;
  label: string;
  prompt: string;
  icon: 'sparkles' | 'list' | 'file' | 'lightbulb' | 'message';
  isCustom?: boolean;
}

export interface AttachmentRecord {
  id: string;
  mimeType: string;
  dataBase64: string;
  width: number;
  height: number;
}

export interface MessageRecord {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  modelUsed?: string | null;
  providerUsed?: string | null;
  attachments: AttachmentRecord[];
  createdAt: number;
}

export interface ConversationRecord {
  id: string;
  title: string;
  topic: string;
  summary: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
}

export interface VirtualScreenBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MonitorRect {
  id: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor: number;
  isPrimary: boolean;
}

export interface CaptureSessionPayload {
  previewBase64?: string | null;
  previewMime?: string | null;
  frozen: boolean;
  bounds: VirtualScreenBounds;
  monitors: MonitorRect[];
  /** Matches a late-arriving backdrop (capture-preview-ready) to its capture. */
  sessionId?: number;
  /** Pointer position (physical px, virtual-screen coordinates) at capture start. */
  cursor?: [number, number] | null;
}

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  notes: string;
  date?: string | null;
  /** installer = NSIS/MSI in-place update, portable = files swapped inside the app folder */
  mode: 'installer' | 'portable';
}

export interface UpdateProgressPayload {
  phase: 'download' | 'install';
  downloaded: number;
  total?: number | null;
}

export interface CapturePreviewPayload {
  sessionId: number;
  previewBase64: string;
  previewMime: string;
}

export interface ProcessedScreenshot {
  mimeType: string;
  dataBase64: string;
  width: number;
  height: number;
}

export interface NormalizedRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface QuickActionCaptureEvent {
  screenshot: ProcessedScreenshot;
  prompt?: string | null;
  actionLabel?: string | null;
  customMode: boolean;
  openPcPanel: boolean;
}

export interface GoogleAuthStatus {
  signedIn: boolean;
  email?: string | null;
  expiresAt?: number | null;
}

export interface CompanionStatus {
  running: boolean;
  port: number;
  lanIp: string;
  url: string;
  /** Stable address by computer name (does not change with the network), when available */
  localUrl?: string | null;
  /** Short-lived single-use QR pairing URL (`/?pair=<code>`) */
  pairingUrl: string;
  /** Short-lived 6-digit single-use pairing code for manual entry (e.g., iOS Home Screen PWA) */
  pairingCode?: string | null;
  pairingExpiresAt?: number | null;
  connectedClients: number;
  pairedDevicesCount: number;
  pinEnabled: boolean;
  pin?: string | null;
}

export interface CompanionSessionRecord {
  id: string;
  deviceLabel: string;
  createdAt: number;
  expiresAt: number;
  lastSeenAt: number;
}

export interface DiagnosticExport {
  app: string;
  version: string;
  os: string;
  arch: string;
  isPortable: boolean;
  exportedAt: string;
  dbIntegrityOk: boolean;
  entries: Array<{
    timestamp: string;
    level: string;
    category: string;
    message: string;
  }>;
}

export interface AppRuntimeInfo {
  isPortable: boolean;
  dataDir: string;
  version: string;
}

export interface PenHardwareInfo {
  detected: boolean;
  isIntegrated: boolean;
  isExternal: boolean;
  deviceNames: string[];
  captureHelperPath?: string | null;
  openHelperPath?: string | null;
  startMenuShortcutPath?: string | null;
}

export interface PenSetupResult {
  helperPath: string;
  openHelperPath?: string | null;
  shortcutPath: string;
  openedWindowsSettings: boolean;
}

export interface AppSettings {
  onboardingCompleted: boolean;
  language: AppLanguage;
  theme: 'dark' | 'light';
  uiStyle: UiStyle;
  chatFontFamily: ChatFontFamily;
  chatFontSize: number;
  panelDock: PanelDockPosition;
  activeProvider: ProviderId;
  activeModel: string;
  thinkingLevel: ThinkingLevel;
  diagramPromptEnabled: boolean;
  budgetCapEnabled: boolean;
  monthlyBudgetUsd: number;
  budgetWarnPercent: number;
  budgetHardStop: boolean;
  googleOAuthClientId: string;
  ollamaBaseUrl: string;
  lmStudioBaseUrl: string;
  hotkey: string;
  toggleHotkey: string;
  autoHideEnabled: boolean;
  autoHideSeconds: number;
  excludeFromCapture: boolean;
  autoStartEnabled: boolean;
  /** Quietly look for a newer release on GitHub at start-up (the user still decides to install). */
  autoCheckUpdates: boolean;
  smartTopicRouting: boolean;
  freezeScreenOnCapture: boolean;
  captureQuality: CaptureQuality;
  /** 'menu' shows the cursor-anchored quick menu; any quickAction id auto-runs that action on pen/mouse release */
  defaultCaptureAction: string;
  systemPrompt: string;
  quickActions: QuickActionItem[];
  followUpChips: string[];
  showFollowUpChips: boolean;
  companionEnabled: boolean;
  companionPort: number;
  companionPin: string;
  /** Decision when Companion app is connected: open PC overlay too, Companion-only, or ask per capture */
  companionPcBehavior: CompanionPcBehavior;
}

export const DEFAULT_QUICK_ACTIONS: QuickActionItem[] = [
  {
    id: 'explain',
    label: 'הסבר בפשטות',
    prompt: 'הסבר את מה שמופיע בצילום המסך בצורה פשוטה, ברורה ואינטואיטיבית עם דגש על הרעיון המרכזי.',
    icon: 'sparkles',
  },
  {
    id: 'solve',
    label: 'פתור צעד-אחר-צעד',
    prompt: 'פתור את התרגיל/השאלה בצילום המסך צעד-אחר-צעד בצורה מסודרת, כולל כל הנוסחאות והנימוקים ב-LaTeX.',
    icon: 'list',
  },
  {
    id: 'summarize',
    label: 'סכם נקודות עיקריות',
    prompt: 'סכם את הנקודות העיקריות וההגדרות החשובות מתוך השקף/צילום המסך בנקודות קצרות וברורות.',
    icon: 'file',
  },
  {
    id: 'custom',
    label: 'שאלה חופשית...',
    prompt: '',
    icon: 'message',
    isCustom: true,
  },
];

export const DEFAULT_QUICK_ACTIONS_EN: QuickActionItem[] = [
  {
    id: 'explain',
    label: 'Explain simply',
    prompt: 'Explain what is shown in this screenshot clearly, intuitively, and concisely, highlighting the core idea.',
    icon: 'sparkles',
  },
  {
    id: 'solve',
    label: 'Solve step-by-step',
    prompt: 'Solve the problem/exercise in this screenshot step-by-step with clear reasoning and properly formatted LaTeX formulas.',
    icon: 'list',
  },
  {
    id: 'summarize',
    label: 'Summarize key points',
    prompt: 'Summarize the key points and important definitions from this slide/screenshot in clear bullet points.',
    icon: 'file',
  },
  {
    id: 'custom',
    label: 'Custom question...',
    prompt: '',
    icon: 'message',
    isCustom: true,
  },
];

export const DEFAULT_SYSTEM_PROMPT_HE =
  'אתה עוזר למידה אקדמי חד, סבלני וברור. ענה בשפת השאלה (בעברית כברירת מחדל אם השאלה בעברית). השתמש ב-LaTeX תקין ($...$ לנוסחה בתוך שורה ו-$$...$$ לנוסחה מרכזית) ובבלוקי קוד מסודרים כשצריך. שמור על תשובות ממוקדות ונוחות לקריאה בזמן הרצאה.';

export const DEFAULT_SYSTEM_PROMPT_EN =
  'You are a sharp, patient academic study assistant. Answer in the language of the question (English by default). Use clean LaTeX ($...$ for inline math, $$...$$ for display math) and well-formatted code blocks when needed. Keep explanations focused and easy to read during a live lecture.';

export const DEFAULT_FOLLOWUP_CHIPS_HE = [
  'הסבר שוב אחרת',
  'תן דוגמה מספרית',
  'קצר יותר',
  'איך זה קשור למבחן?',
];

export const DEFAULT_FOLLOWUP_CHIPS_EN = [
  'Explain another way',
  'Give a numeric example',
  'Make it shorter',
  'Exam takeaway?',
];

export const DEFAULT_SETTINGS: AppSettings = {
  onboardingCompleted: false,
  language: 'he',
  theme: 'dark',
  uiStyle: 'glass',
  chatFontFamily: 'system',
  chatFontSize: 13,
  panelDock: 'left',
  activeProvider: 'gemini_apikey',
  activeModel: 'gemini-4-carbon',
  thinkingLevel: 'auto',
  diagramPromptEnabled: false,
  budgetCapEnabled: false,
  monthlyBudgetUsd: 10,
  budgetWarnPercent: 80,
  budgetHardStop: true,
  googleOAuthClientId: '',
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  lmStudioBaseUrl: 'http://127.0.0.1:1234',
  hotkey: 'CommandOrControl+Shift+Backquote',
  toggleHotkey: 'CommandOrControl+Shift+Tab',
  autoHideEnabled: true,
  autoHideSeconds: 12,
  excludeFromCapture: false,
  autoStartEnabled: true,
  autoCheckUpdates: true,
  smartTopicRouting: true,
  freezeScreenOnCapture: true,
  captureQuality: 'balanced',
  defaultCaptureAction: 'menu',
  systemPrompt: DEFAULT_SYSTEM_PROMPT_HE,
  quickActions: DEFAULT_QUICK_ACTIONS,
  followUpChips: DEFAULT_FOLLOWUP_CHIPS_HE,
  showFollowUpChips: true,
  // Secure-by-default: Companion LAN exposure is opt-in on brand-new installations
  companionEnabled: false,
  companionPort: 17842,
  companionPin: '',
  companionPcBehavior: 'both',
};

export interface CompanionWsMessage {
  type:
    | 'connected'
    | 'conversations_updated'
    | 'conversation_changed'
    | 'message_added'
    | 'stream_start'
    | 'stream_delta'
    | 'stream_end'
    | 'settings_sync';
  conversation_id?: string;
  message_id?: string;
  message?: MessageRecord;
  delta?: string;
  content?: string;
  error?: string | null;
  open_pc_when_companion_active?: CompanionPcBehavior;
}
