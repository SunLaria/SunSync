import type { AppSettings, ProviderId } from '@shared/types';
import { tauriApi } from '@/lib/tauri';
import { claudeVersion } from './anthropic';
import { fetchGeminiModels } from './gemini';
import { fetchOllamaModels } from './openai';
import { transportRequest } from './transport';
import { PROVIDER_CATALOG, type ModelOption } from './types';

/** Premium models the signed-in subscription really offers, read from the local CLI. */
async function discoverCliModels(providerId: ProviderId): Promise<ModelOption[]> {
  const cli = PROVIDER_CATALOG[providerId].cli;
  if (!cli) return [];
  // agy is only ever launched by an explicit request (see tauriApi.cliDetect)
  const status = await tauriApi.cliDetect(cli, cli === 'agy').catch(() => null);
  if (!status?.found || status.loggedIn === false) return [];
  const rows = await tauriApi.cliListModels(cli).catch(() => []);
  return rows.map((m, i) => ({
    id: m.id,
    label: m.label,
    supportsVision: m.supportsVision,
    badge: i === 0 ? '#1' : undefined,
  }));
}

export type DynamicModelMap = Partial<Record<ProviderId, ModelOption[]>>;

/**
 * Ranks models automatically from strongest/newest (higher score) to simplest/lightest (lower score),
 * so even brand-new future releases (e.g., Gemini 5, GPT-6, Claude 5) sort naturally to #1!
 */
export function scoreModelPriority(providerId: ProviderId, id: string): number {
  const lower = id.toLowerCase();

  if (providerId === 'gemini_apikey' || providerId === 'gemini_oauth') {
    // Extract numeric generation (e.g. gemini-4 -> 4.0, gemini-3.8 -> 3.8)
    const verMatch = lower.match(/gemini-(\d+(?:\.\d+)?)/);
    const ver = verMatch ? parseFloat(verMatch[1]) : 1.0;

    let tier = 50;
    if (lower.includes('ultra') || lower.includes('carbon')) tier = 95;
    else if (lower.includes('pro') || lower.includes('neon')) tier = 85;
    else if (lower.includes('hydrogen')) tier = 75;
    else if (lower.includes('flash-lite') || lower.includes('lite')) tier = 40;
    else if (lower.includes('flash')) tier = 65;

    // Slight penalty for dated snapshots/exp/preview vs stable alias of same tier
    const previewPenalty =
      lower.includes('exp') || lower.includes('preview') || /\d{2}-\d{2}/.test(lower) ? -3 : 0;

    return ver * 100 + tier + previewPenalty;
  }

  if (providerId === 'openai') {
    const major = Number(/^gpt-(\d+)/.exec(lower)?.[1] ?? 0);
    if (major >= 5) return major * 120 - (lower.includes('mini') ? 40 : lower.includes('nano') ? 70 : 0);
    if (/^o4/.test(lower)) return 540 - (lower.includes('mini') ? 20 : 0);
    if (/^o3/.test(lower)) return 510 - (lower.includes('mini') ? 25 : 0);
    if (/^gpt-4\.5/.test(lower)) return 500;
    if (/^gpt-4\.1/.test(lower)) return 470 - (lower.includes('mini') ? 35 : lower.includes('nano') ? 60 : 0);
    if (/^gpt-4o/.test(lower)) return 430 - (lower.includes('mini') ? 40 : 0);
    if (/^o1/.test(lower)) return 410 - (lower.includes('mini') ? 30 : 0);
    return 200;
  }

  if (providerId === 'anthropic') {
    // Opus of the newest generation first; Fable is far pricier, so it is never the automatic pick
    let tier = 50;
    if (lower.includes('opus')) tier = 95;
    else if (lower.includes('sonnet')) tier = 80;
    else if (lower.includes('fable') || lower.includes('mythos')) tier = 20;
    else if (lower.includes('haiku')) tier = 45;
    return claudeVersion(lower) * 100 + tier;
  }

  if (providerId === 'deepseek') {
    if (lower.includes('reasoner') || lower.includes('r1') || lower.includes('r2')) return 500;
    if (lower.includes('chat') || lower.includes('v3') || lower.includes('v4')) return 400;
    return 200;
  }

  if (providerId === 'ollama' || providerId === 'lmstudio') {
    const sizeMatch = lower.match(/(\d+(?:\.\d+)?)b/);
    const size = sizeMatch ? parseFloat(sizeMatch[1]) : 7;
    const visionBonus = lower.includes('vl') || lower.includes('vision') || lower.includes('gemma3') ? 50 : 0;
    return size * 5 + visionBonus;
  }

  return 100;
}

function describeModelTier(id: string): string {
  const l = id.toLowerCase();
  if (l.includes('carbon') || l.includes('ultra') || l.includes('opus')) return 'הכי חזק';
  if (l.includes('neon') || l.includes('reasoner') || l.includes('r1') || l.includes('o3') || l.includes('o4')) {
    return 'חכם';
  }
  if (l.includes('hydrogen') || l.includes('sonnet')) return 'חכם ומהיר';
  if (l.includes('argon') || l.includes('pro')) return 'מתקדם';
  if (l.includes('flash-lite') || l.includes('lite') || l.includes('nano') || l.includes('haiku')) {
    return 'קל ומהיר';
  }
  if (l.includes('mini')) return 'מהיר וחסכוני';
  if (l.includes('flash') || l.includes('chat')) return 'מהיר';
  if (l.includes('vision') || l.includes('vl')) return 'ראייה';
  return 'מאוזן';
}

function attachPriorityBadges(models: ModelOption[]): ModelOption[] {
  return models.map((m, idx) => ({
    ...m,
    badge: `#${idx + 1} ${describeModelTier(m.id)}`,
  }));
}

function dedupeAndRank(providerId: ProviderId, raw: ModelOption[], maxCount = 15): ModelOption[] {
  const seen = new Set<string>();
  const unique: ModelOption[] = [];
  for (const m of raw) {
    if (!m.id || seen.has(m.id)) continue;
    seen.add(m.id);
    unique.push(m);
  }
  unique.sort((a, b) => scoreModelPriority(providerId, b.id) - scoreModelPriority(providerId, a.id));
  return attachPriorityBadges(unique.slice(0, maxCount));
}

async function fetchOpenAIModels(signal?: AbortSignal): Promise<ModelOption[]> {
  try {
    const res = await transportRequest({
      method: 'GET',
      url: 'https://api.openai.com/v1/models',
      headers: { Authorization: 'Bearer {{SECRET:openai_api_key}}' },
      timeoutMs: 6000,
      signal,
    });
    if (res.status < 200 || res.status >= 300) return [];
    const data = JSON.parse(res.body);
    const items: Array<{ id?: string }> = data?.data ?? [];
    const blocked = [
      'realtime',
      'audio',
      'tts',
      'whisper',
      'dall-e',
      'embedding',
      'moderation',
      'transcribe',
      'preview',
      'nano',
      'banana',
      'search',
      'instruct',
      'babbage',
      'davinci',
      'image',
      'sora',
      'codex',
    ];
    const filtered = items
      .map((i) => i.id || '')
      .filter((id) => {
        const l = id.toLowerCase();
        if (!/^(gpt-|o\d)/.test(l)) return false;
        // "-pro" models only work on another endpoint than chat completions
        if (l.includes('-pro')) return false;
        if (blocked.some((b) => l.includes(b))) return false;
        // Skip dated snapshots if we want a clean concise list
        if (/-\d{4}-\d{2}-\d{2}$/.test(l)) return false;
        return true;
      })
      .map((id) => ({
        id,
        label: id,
        supportsVision: !id.startsWith('o1-mini') && !id.startsWith('o3-mini'),
      }));
    return dedupeAndRank('openai', filtered, 10);
  } catch {
    return [];
  }
}

async function fetchAnthropicModels(signal?: AbortSignal): Promise<ModelOption[]> {
  try {
    const res = await transportRequest({
      method: 'GET',
      url: 'https://api.anthropic.com/v1/models?limit=30',
      headers: {
        'x-api-key': '{{SECRET:anthropic_api_key}}',
        'anthropic-version': '2023-06-01',
      },
      timeoutMs: 6000,
      signal,
    });
    if (res.status < 200 || res.status >= 300) return [];
    const data = JSON.parse(res.body);
    const items: Array<{ id?: string; display_name?: string }> = data?.data ?? [];
    const mapped = items
      .filter((i) => {
        const id = (i.id || '').toLowerCase();
        const name = (i.display_name || '').toLowerCase();
        if (!id.includes('claude')) return false;
        if (['preview', 'transcribe', 'nano', 'banana'].some((kw) => id.includes(kw) || name.includes(kw))) {
          return false;
        }
        return true;
      })
      .map((i) => ({
        id: i.id!,
        label: i.display_name || i.id!,
        supportsVision: true,
      }));
    return dedupeAndRank('anthropic', mapped, 10);
  } catch {
    return [];
  }
}

async function fetchDeepSeekModels(signal?: AbortSignal): Promise<ModelOption[]> {
  try {
    const res = await transportRequest({
      method: 'GET',
      url: 'https://api.deepseek.com/models',
      headers: { Authorization: 'Bearer {{SECRET:deepseek_api_key}}' },
      timeoutMs: 6000,
      signal,
    });
    if (res.status < 200 || res.status >= 300) return [];
    const data = JSON.parse(res.body);
    const items: Array<{ id?: string }> = data?.data ?? [];
    const mapped = items
      .filter((i) => Boolean(i.id))
      .map((i) => ({
        id: i.id!,
        label: i.id!,
        supportsVision: false,
      }));
    return dedupeAndRank('deepseek', mapped, 8);
  } catch {
    return [];
  }
}

async function fetchOpenRouterModels(signal?: AbortSignal): Promise<ModelOption[]> {
  try {
    const res = await transportRequest({
      method: 'GET',
      url: 'https://openrouter.ai/api/v1/models',
      headers: {},
      timeoutMs: 6000,
      signal,
    });
    if (res.status < 200 || res.status >= 300) return [];
    const data = JSON.parse(res.body);
    const items: Array<{
      id?: string;
      name?: string;
      architecture?: { modality?: string };
      pricing?: { prompt?: string };
    }> = data?.data ?? [];

    const excluded = [
      'live',
      'audio',
      'tts',
      'image',
      'free:extended',
      ':beta',
      'preview',
      'transcribe',
      'nano',
      'banana',
    ];

    const isClean = (id: string, name: string) =>
      !excluded.some((e) => id.includes(e) || name.includes(e));

    // 1. Always keep Free Auto Router + live Free Vision models at the TOP so 1-Click Google users ($0 balance) work immediately!
    const freeRouter: ModelOption = {
      id: 'openrouter/free',
      label: 'OpenRouter Free Auto (Vision)',
      supportsVision: true,
    };

    const freeVisionModels: ModelOption[] = items
      .filter((m) => {
        const id = (m.id || '').toLowerCase();
        const name = (m.name || '').toLowerCase();
        const isFree = id.endsWith(':free') || m.pricing?.prompt === '0';
        const hasVision = (m.architecture?.modality || '').includes('image');
        return isFree && hasVision && id !== 'openrouter/free' && isClean(id, name);
      })
      .slice(0, 6)
      .map((m) => ({
        id: m.id!,
        label: m.name || m.id!,
        supportsVision: true,
      }));

    // 2. Append flagship multi-provider paid models below the free tier
    const wantedPrefixes = ['google/gemini-', 'anthropic/claude-', 'openai/gpt-', 'openai/o3', 'deepseek/deepseek-'];
    const flagshipModels: ModelOption[] = items
      .filter((m) => {
        const id = (m.id || '').toLowerCase();
        const name = (m.name || '').toLowerCase();
        if (id.endsWith(':free')) return false;
        if (!wantedPrefixes.some((p) => id.startsWith(p))) return false;
        return isClean(id, name);
      })
      .slice(0, 8)
      .map((m) => ({
        id: m.id!,
        label: m.name || m.id!,
        supportsVision: (m.architecture?.modality || '').includes('image'),
      }));

    const seen = new Set<string>();
    const combined: ModelOption[] = [];
    for (const m of [freeRouter, ...freeVisionModels, ...flagshipModels]) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      combined.push(m);
    }
    return attachPriorityBadges(combined);
  } catch {
    return [];
  }
}

async function fetchLMStudioModels(baseUrl: string, signal?: AbortSignal): Promise<ModelOption[]> {
  try {
    const clean = baseUrl.replace(/\/+$/, '');
    const res = await transportRequest({
      method: 'GET',
      url: `${clean}/v1/models`,
      headers: {},
      timeoutMs: 4500,
      signal,
    });
    if (res.status < 200 || res.status >= 300) return [];
    const data = JSON.parse(res.body);
    const items: Array<{ id?: string }> = data?.data ?? [];
    const mapped = items
      .filter((i) => Boolean(i.id))
      .map((i) => ({ id: i.id!, label: i.id!, supportsVision: true }));
    return dedupeAndRank('lmstudio', mapped, 10);
  } catch {
    return [];
  }
}

/**
 * Fetches live up-to-date models for a single provider, ranked strongest -> simplest,
 * automatically excluding Live/TTS/Audio/Embedding models.
 */
export async function discoverModelsForProvider(
  providerId: ProviderId,
  settings: AppSettings,
  signal?: AbortSignal
): Promise<ModelOption[]> {
  switch (providerId) {
    case 'gemini_apikey': {
      const hasKey = await tauriApi.hasSecret('gemini_api_key');
      if (!hasKey) return [];
      const live = await fetchGeminiModels('apikey', undefined, signal);
      return dedupeAndRank(
        'gemini_apikey',
        live.map((m) => ({ id: m.id, label: m.label, supportsVision: true })),
        16
      );
    }
    case 'gemini_oauth': {
      const auth = await tauriApi.googleOAuthStatus();
      if (!auth.signedIn) return [];
      const live = await fetchGeminiModels('oauth', settings.googleOAuthClientId, signal);
      return dedupeAndRank(
        'gemini_oauth',
        live.map((m) => ({ id: m.id, label: m.label, supportsVision: true })),
        16
      );
    }
    case 'openai': {
      if (!(await tauriApi.hasSecret('openai_api_key'))) return [];
      return fetchOpenAIModels(signal);
    }
    case 'anthropic': {
      if (!(await tauriApi.hasSecret('anthropic_api_key'))) return [];
      return fetchAnthropicModels(signal);
    }
    case 'deepseek': {
      if (!(await tauriApi.hasSecret('deepseek_api_key'))) return [];
      return fetchDeepSeekModels(signal);
    }
    case 'openrouter': {
      if (!(await tauriApi.hasSecret('openrouter_api_key'))) return [];
      return fetchOpenRouterModels(signal);
    }
    case 'ollama': {
      const names = await fetchOllamaModels(settings.ollamaBaseUrl, signal);
      return dedupeAndRank(
        'ollama',
        names.map((n) => ({
          id: n,
          label: n,
          supportsVision: /vl|vision|gemma3|llava|minicpm/i.test(n),
        })),
        12
      );
    }
    case 'lmstudio': {
      return fetchLMStudioModels(settings.lmStudioBaseUrl, signal);
    }
    case 'claude_cli':
    case 'codex_cli':
    case 'gemini_cli':
      return discoverCliModels(providerId); // fixed aliases (opus / sonnet / haiku) always resolve to the latest model
  }
}

/**
 * Silently refreshes live available models in parallel across all configured providers on app launch.
 */
export async function discoverAllConfiguredModels(
  settings: AppSettings
): Promise<DynamicModelMap> {
  const providers: ProviderId[] = [
    'gemini_apikey',
    'gemini_oauth',
    'openai',
    'anthropic',
    'deepseek',
    'openrouter',
    'ollama',
    'lmstudio',
    'claude_cli',
    'codex_cli',
    // 'gemini_cli' is left out on purpose: background refreshes must not launch agy
    // (its updater flashes a terminal window). It refreshes on "test connection".
  ];

  const settled = await Promise.allSettled(
    providers.map(async (pid) => {
      const list = await discoverModelsForProvider(pid, settings);
      return [pid, list] as const;
    })
  );

  const map: DynamicModelMap = {};
  for (const item of settled) {
    if (item.status === 'fulfilled') {
      const [pid, list] = item.value;
      if (list.length > 0) {
        map[pid] = list;
      }
    }
  }
  return map;
}

/**
 * Returns the live priority-ordered model list for a provider, falling back to static defaults
 * if the provider hasn't synced yet or is offline.
 */
export function getEffectiveModels(
  providerId: ProviderId,
  dynamicModels?: DynamicModelMap
): ModelOption[] {
  const live = dynamicModels?.[providerId];
  const raw = live && live.length > 0 ? live : PROVIDER_CATALOG[providerId].models;
  return tidyModels(providerId, raw);
}

const EFFORT_SUFFIX = /-(minimal|low|medium|high|xhigh)$/;
const EFFORT_LABEL = /\s*\((minimal|low|medium|high|xhigh)\)\s*$/i;

/** Every Gemini-CLI id seen so far, so the thinking button only picks variants that exist. */
const knownEffortIds = new Set<string>();

/**
 * Cleans the picker: drops "(latest)" and folds effort variants (Hydrogen Medium / Low …) into one
 * entry per model, because the thinking-level button already chooses the effort.
 */
function tidyModels(providerId: ProviderId, models: ModelOption[]): ModelOption[] {
  const noLatest = models.map((m) => ({ ...m, label: m.label.replace(/\s*\(latest\)/i, '') }));
  if (providerId !== 'gemini_cli') return noLatest;
  const groups = new Map<string, ModelOption[]>();
  for (const m of noLatest) {
    knownEffortIds.add(m.id);
    const base = m.id.replace(EFFORT_SUFFIX, '');
    groups.set(base, [...(groups.get(base) ?? []), m]);
  }
  const out: ModelOption[] = [];
  for (const [, list] of groups) {
    const pick = list.find((m) => /-medium$/.test(m.id)) ?? list[0];
    out.push({ ...pick, label: pick.label.replace(EFFORT_LABEL, '') });
  }
  return out;
}

/** Applies the thinking-level button to a Gemini-CLI model id when that effort variant exists. */
export function applyEffortToModelId(modelId: string, level?: string): string {
  if (!level || level === 'auto' || !EFFORT_SUFFIX.test(modelId)) return modelId;
  // very high falls back to high when the CLI has no dedicated variant
  const wanted = level === 'xhigh' ? ['xhigh', 'high'] : [level];
  for (const w of wanted) {
    const swapped = modelId.replace(EFFORT_SUFFIX, `-${w}`);
    if (knownEffortIds.has(swapped)) return swapped;
  }
  return modelId;
}
