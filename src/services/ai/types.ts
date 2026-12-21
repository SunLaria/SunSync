import type { AppLanguage, AttachmentRecord, ProviderId, ThinkingLevel } from '@shared/types';

export interface AIMessageInput {
  role: 'user' | 'assistant' | 'system';
  content: string;
  attachments?: AttachmentRecord[];
}

/**
 * Providers require a conversation that starts with the user and has no empty turns
 * (a cancelled answer or a trimmed history window can produce both).
 */
export function trimToUserTurn(messages: AIMessageInput[]): AIMessageInput[] {
  const usable = messages.filter(
    (m) => m.role !== 'system' && (m.content.trim() || m.attachments?.length)
  );
  const start = usable.findIndex((m) => m.role === 'user');
  return start < 0 ? [] : usable.slice(start);
}

export interface AIStreamRequest {
  model: string;
  systemPrompt: string;
  messages: AIMessageInput[];
  temperature?: number;
  maxTokens?: number;
  thinkingLevel?: ThinkingLevel;
  timeoutMs?: number;
  signal?: AbortSignal;
  onToken: (delta: string) => void;
  onModelFallback?: (fromModel: string, toModel: string) => void;
}

export interface AIUsageMetadata {
  inputTokens: number;
  outputTokens: number;
  thoughtsTokens?: number;
  measured: boolean;
}

export interface AICompletionResult {
  text: string;
  modelUsed: string;
  usage?: AIUsageMetadata;
}

export interface ModelOption {
  id: string;
  label: string;
  supportsVision: boolean;
  badge?: string;
}

export interface ProviderMeta {
  id: ProviderId;
  name: string;
  shortName: string;
  secretKey?: string;
  requiresKey: boolean;
  usesGoogleOAuth?: boolean;
  isLocal?: boolean;
  /** Runs through the user's own signed-in CLI (subscription) instead of an HTTP API. */
  cli?: 'claude' | 'codex' | 'agy';
  /** One-line install/sign-in instructions shown in Settings. */
  cliSetup?: string;
  /** The same instructions as copyable commands. install may be absent (comes with another app). */
  cliCommands?: { install?: string; login: string };
  defaultModel: string;
  /** Ordered strictly by priority: index 0 = best/strongest, last = simplest/most available */
  models: ModelOption[];
  helpUrl?: string;
}

export interface TestConnectionResult {
  ok: boolean;
  message: string;
  status?: number;
  /** True when the error is an invalid API key / auth failure (do NOT retry other models) */
  isAuthError?: boolean;
}

export interface AIProvider {
  readonly id: ProviderId;
  streamChat(req: AIStreamRequest): Promise<AICompletionResult>;
  completeJSON(
    prompt: string,
    model: string,
    attachments?: AttachmentRecord[]
  ): Promise<string>;
  testConnection(model: string, signal?: AbortSignal): Promise<TestConnectionResult>;
}

/**
 * Gemini models ordered from strongest -> simplest/most available (no Live/TTS models).
 */
const GEMINI_PRIORITY_MODELS: ModelOption[] = [
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', supportsVision: true, badge: '#1 הכי חזק' },
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon', supportsVision: true, badge: '#2 חכם' },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', supportsVision: true, badge: '#3 מהיר' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', supportsVision: true, badge: '#4 מאוזן' },
  { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', supportsVision: true, badge: '#5 יעיל' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', supportsVision: true, badge: '#6 קל' },
];

export const PROVIDER_CATALOG: Record<ProviderId, ProviderMeta> = {
  gemini_apikey: {
    id: 'gemini_apikey',
    name: 'Google Gemini (API Key)',
    shortName: 'Gemini',
    secretKey: 'gemini_api_key',
    requiresKey: true,
    defaultModel: 'gemini-4-carbon',
    helpUrl: 'https://aistudio.google.com/apikey',
    models: GEMINI_PRIORITY_MODELS,
  },
  gemini_oauth: {
    id: 'gemini_oauth',
    name: 'Google Gemini (Sign in with Google)',
    shortName: 'Gemini OAuth',
    requiresKey: false,
    usesGoogleOAuth: true,
    defaultModel: 'gemini-4-carbon',
    models: GEMINI_PRIORITY_MODELS,
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    shortName: 'OpenAI',
    secretKey: 'openai_api_key',
    requiresKey: true,
    defaultModel: 'gpt-4o',
    helpUrl: 'https://platform.openai.com/api-keys',
    models: [
      { id: 'gpt-4o', label: 'GPT-4o', supportsVision: true, badge: '#1 הכי חזק' },
      { id: 'o3-mini', label: 'o3-mini', supportsVision: false, badge: '#2 חשיבה' },
      { id: 'gpt-4o-mini', label: 'GPT-4o Mini', supportsVision: true, badge: '#3 מהיר' },
    ],
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic Claude',
    shortName: 'Claude',
    secretKey: 'anthropic_api_key',
    requiresKey: true,
    defaultModel: 'claude-opus-5-5',
    helpUrl: 'https://console.anthropic.com/settings/keys',
    models: [
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', supportsVision: true, badge: '#1 הכי חזק' },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', supportsVision: true, badge: '#2 מאוזן' },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', supportsVision: true, badge: '#3 מהיר' },
    ],
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter (1-Click Google / Free + Pro)',
    shortName: 'OpenRouter',
    secretKey: 'openrouter_api_key',
    requiresKey: true,
    defaultModel: 'openrouter/free',
    helpUrl: 'https://openrouter.ai/keys',
    models: [
      { id: 'openrouter/free', label: 'OpenRouter Free Auto (Vision)', supportsVision: true, badge: 'חינם' },
      { id: 'google/gemma-3-27b-it:free', label: 'Gemma 3 27B (Free)', supportsVision: true, badge: 'חינם' },
      { id: 'qwen/qwen2.5-vl-72b-instruct:free', label: 'Qwen 2.5 VL 72B (Free)', supportsVision: true, badge: 'חינם' },
      { id: 'meta-llama/llama-4-maverick:free', label: 'Llama 4 Maverick (Free)', supportsVision: true, badge: 'חינם' },
      { id: 'google/gemini-3.8-flash', label: 'Gemini 3.8 Flash (OR)', supportsVision: true, badge: 'מהיר' },
      { id: 'anthropic/claude-sonnet-5.5', label: 'Claude Sonnet 5.5 (OR)', supportsVision: true, badge: 'Pro' },
      { id: 'openai/gpt-4o', label: 'GPT-4o (OR)', supportsVision: true, badge: 'Pro' },
      { id: 'deepseek/deepseek-r1', label: 'DeepSeek R1 (OR)', supportsVision: false, badge: 'חשיבה' },
    ],
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    shortName: 'DeepSeek',
    secretKey: 'deepseek_api_key',
    requiresKey: true,
    defaultModel: 'deepseek-reasoner',
    helpUrl: 'https://platform.deepseek.com/api_keys',
    models: [
      { id: 'deepseek-reasoner', label: 'DeepSeek R1', supportsVision: false, badge: '#1 הכי חזק' },
      { id: 'deepseek-chat', label: 'DeepSeek V3', supportsVision: false, badge: '#2 מהיר' },
    ],
  },
  ollama: {
    id: 'ollama',
    name: 'Ollama (Local Offline)',
    shortName: 'Ollama',
    requiresKey: false,
    isLocal: true,
    defaultModel: 'gemma3:12b',
    models: [
      { id: 'gemma3:12b', label: 'Gemma 3 12B', supportsVision: true, badge: '#1 הכי חזק' },
      { id: 'llama3.2-vision', label: 'Llama 3.2 Vision', supportsVision: true, badge: '#2 ראייה' },
      { id: 'qwen2.5vl:7b', label: 'Qwen 2.5 VL 7B', supportsVision: true, badge: '#3 מהיר' },
      { id: 'llama3.2', label: 'Llama 3.2', supportsVision: false, badge: '#4 קל' },
    ],
  },
  claude_cli: {
    id: 'claude_cli',
    name: 'Claude subscription (via Claude Code CLI)',
    shortName: 'Claude CLI',
    requiresKey: false,
    isLocal: false,
    cli: 'claude',
    cliCommands: { install: 'npm i -g @anthropic-ai/claude-code', login: 'claude' },
    cliSetup: 'npm i -g @anthropic-ai/claude-code  →  run: claude  (sign in once)',
    defaultModel: 'sonnet',
    models: [
      { id: 'opus', label: 'Claude Opus (latest)', supportsVision: true, badge: '#1 הכי חזק' },
      { id: 'sonnet', label: 'Claude Sonnet (latest)', supportsVision: true, badge: '#2 מאוזן' },
      { id: 'haiku', label: 'Claude Haiku (latest)', supportsVision: true, badge: '#3 מהיר' },
    ],
  },
  codex_cli: {
    id: 'codex_cli',
    name: 'ChatGPT subscription (via Codex CLI)',
    shortName: 'Codex CLI',
    requiresKey: false,
    isLocal: false,
    cli: 'codex',
    cliCommands: { install: 'npm i -g @openai/codex', login: 'codex login' },
    cliSetup: 'npm i -g @openai/codex  →  run: codex login  (sign in with ChatGPT)',
    defaultModel: 'default',
    models: [{ id: 'default', label: 'Codex default (your ChatGPT plan)', supportsVision: true, badge: '#1' }],
  },
  gemini_cli: {
    id: 'gemini_cli',
    name: 'Gemini — Google subscription (via CLI)',
    shortName: 'Gemini CLI',
    requiresKey: false,
    isLocal: false,
    cli: 'agy',
    // Google's own CLI for personal accounts is now `agy`; the old npm `gemini` is rejected for them
    cliCommands: { login: 'agy login' },
    cliSetup: 'Google CLI (agy, comes with Antigravity IDE)  →  run: agy login  (sign in with Google)',
    // Hydrogen is the fast "flash" tier; the full list (Neon, Carbon, Claude…) is read from the CLI
    defaultModel: 'gemini-4-hydrogen-medium',
    models: [
      { id: 'gemini-4-hydrogen-medium', label: 'Gemini Hydrogen (Medium)', supportsVision: true, badge: 'מהיר' },
      { id: 'gemini-4-hydrogen-low', label: 'Gemini Hydrogen (Low)', supportsVision: true, badge: 'מהיר' },
      { id: 'gemini-4-neon-medium', label: 'Gemini Neon (Medium)', supportsVision: true, badge: 'חכם' },
      { id: 'gemini-4-carbon-medium', label: 'Gemini Carbon (Medium)', supportsVision: true, badge: 'הכי חזק' },
    ],
  },
  lmstudio: {
    id: 'lmstudio',
    name: 'LM Studio (Local Offline)',
    shortName: 'LM Studio',
    requiresKey: false,
    isLocal: true,
    defaultModel: 'local-model',
    models: [{ id: 'local-model', label: 'Active LM Studio Model', supportsVision: true, badge: '#1' }],
  },
};

export function isAuthFailure(status: number, body: string): boolean {
  if (status === 401) return true;
  const lower = body.toLowerCase();
  return (
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid_api_key') ||
    lower.includes('incorrect api key') ||
    lower.includes('authentication_error') ||
    lower.includes('invalid x-api-key') ||
    lower.includes('unauthenticated')
  );
}

export function isRetryableModelFailure(status: number, body: string): boolean {
  if (isAuthFailure(status, body)) return false;
  // Retry next model in priority order on high demand (503), rate/free-tier limit (429),
  // overloaded (529), server errors (500/502/504), model unavailable/tier-restricted (404/403),
  // or TTFB / stream timeouts so a stalled model immediately advances to a working Flash model!
  if ([403, 404, 429, 500, 502, 503, 504, 529].includes(status)) return true;
  const lower = body.toLowerCase();
  return (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('stalled') ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('quota') ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit') ||
    lower.includes('unavailable') ||
    lower.includes('not found') ||
    lower.includes('not supported') ||
    lower.includes('permission') ||
    lower.includes('billing')
  );
}

/**
 * Returns true if the given provider + model supports configurable thinking/reasoning effort.
 */
export function modelSupportsThinking(providerId: ProviderId, modelId: string): boolean {
  const m = modelId.toLowerCase();
  if (providerId === 'gemini_apikey' || providerId === 'gemini_oauth') {
    if (m.includes('gemini-1.') || m.includes('gemini-2.0')) return false;
    return /gemini-(2\.5|3|4|5)/.test(m);
  }
  if (providerId === 'claude_cli') return m === 'opus' || m === 'sonnet' || /opus|sonnet/.test(m);
  if (providerId === 'codex_cli') return true;
  if (providerId === 'gemini_cli') {
    // the Antigravity CLI bakes the effort into the model id (…-low / …-medium / …-high)
    return /-(minimal|low|medium|high|xhigh)$/.test(m);
  }
  if (providerId === 'openai') {
    return /^(o1|o3|o4|gpt-5)\b/.test(m);
  }
  if (providerId === 'anthropic') {
    return /claude-(3[.-]7|(opus|sonnet|haiku|fable|mythos)-[45])/.test(m);
  }
  if (providerId === 'deepseek') {
    return m.includes('reasoner') || m.includes('r1') || m.includes('r2');
  }
  if (providerId === 'openrouter') {
    return (
      /gemini-(2\.5|3|4|5)/.test(m) ||
      /\/(o1|o3|o4|gpt-5)\b/.test(m) ||
      /claude-(3[.-]7|(opus|sonnet|haiku|fable)-[45])/.test(m) ||
      m.includes('deepseek-r1') ||
      m.includes('reasoner')
    );
  }
  return false;
}

const HE_TO_EN_BADGE_MAP: Array<[string, string]> = [
  ['הכי חזק', 'Flagship'],
  ['חכם ומהיר', 'Smart & Fast'],
  ['קל ומהיר', 'Light & Fast'],
  ['מהיר וחסכוני', 'Fast & Light'],
  ['חכם', 'Smart'],
  ['מהיר', 'Fast'],
  ['מאוזן', 'Balanced'],
  ['יעיל', 'Efficient'],
  ['מתקדם', 'Advanced'],
  ['חשיבה', 'Reasoning'],
  ['ראייה', 'Vision'],
  ['חינם', 'Free'],
  ['קל', 'Light'],
];

/**
 * Translates model priority/tier badges cleanly between Hebrew and English,
 * including badges previously cached in SQLite.
 */
export function localizeModelBadge(badge: string | undefined, lang: AppLanguage): string | undefined {
  if (!badge) return undefined;
  if (lang === 'he') return badge;
  let result = badge;
  for (const [he, en] of HE_TO_EN_BADGE_MAP) {
    if (result.includes(he)) {
      result = result.replace(he, en);
    }
  }
  return result;
}
