import type { ConversationRecord, MessageRecord } from '@shared/types';
import type { AIProvider } from './types';

export interface TopicRoutingDecision {
  action: 'append' | 'create';
  conversationId?: string;
  title: string;
  topic: string;
  summary: string;
  /** True when the classifier upgraded a generic title/topic on the existing conversation */
  shouldUpdateExistingMeta?: boolean;
}

function isGenericTopic(topic: string): boolean {
  const t = topic.trim().toLowerCase();
  return !t || t === 'כללי' || t === 'general' || t === 'שיחה חדשה' || t === 'new chat';
}

/**
 * Post-Completion Smart Topic Classifier:
 * Runs AFTER the AI finishes answering (so capture -> streaming has ZERO added latency!).
 * Uses the user prompt + actual AI explanation text (fast, cheap, super accurate!) to:
 * 1. Name & categorize newly created chats with their real academic subject & title.
 * 2. Detect when a new question/screenshot inside an existing chat switched to a DIFFERENT
 *    subject — so it cleanly splits the new Q&A into its own titled conversation while
 *    archiving the previous chat intact in History!
 */
export async function classifyCompletedExchange(params: {
  provider: AIProvider;
  model: string;
  userPrompt: string;
  assistantAnswer: string;
  currentConversation?: ConversationRecord | null;
  previousMessages?: MessageRecord[];
  language?: 'he' | 'en';
}): Promise<TopicRoutingDecision> {
  const {
    provider,
    model,
    userPrompt,
    assistantAnswer,
    currentConversation,
    previousMessages = [],
    language = 'he',
  } = params;

  const langHint = language === 'en' ? 'English' : 'Hebrew';
  const hasPreviousTurns = Boolean(currentConversation && previousMessages.length > 0);

  const prevSnippet = hasPreviousTurns
    ? previousMessages
        .slice(-4)
        .map((m) => `${m.role === 'user' ? 'Student' : 'Assistant'}: ${m.content.slice(0, 220)}`)
        .join('\n')
    : '';

  const classifierPrompt = hasPreviousTurns
    ? `You are a fast academic study topic classifier.
A student just finished a new Q&A exchange inside an existing chat. Decide if this NEW exchange belongs to the SAME academic topic/course as the PREVIOUS messages, OR if it is a DIFFERENT subject that should be moved into its own new chat in History.

EXISTING CHAT:
- Title: "${currentConversation!.title}"
- Topic: "${currentConversation!.topic}"
- Previous messages:
${prevSnippet}

NEW COMPLETED EXCHANGE:
- Student asked: "${userPrompt.slice(0, 240)}"
- Assistant answered: "${assistantAnswer.slice(0, 650)}"

RULES:
- Return "action": "append" if the new exchange clearly continues the same subject/course/topic.
- Return "action": "create" if the new exchange is about a DIFFERENT subject/course (e.g., switched from Calculus to Algorithms, or History to Physics).
- Write "title" (2-5 concise words) and "topic" (1-3 words, e.g. 'אינפי 2', 'הסתברות', 'אלגוריתמים', 'פיזיקה', 'פייתון') in ${langHint}.

Return ONLY raw valid JSON:
{
  "action": "append" | "create",
  "title": "Short descriptive title (2-5 words)",
  "topic": "Short course/subject tag (1-3 words)",
  "summary": "Brief 1-sentence summary"
}`
    : `You are a fast academic study topic labeler.
A student just completed a new Q&A exchange:
- Student asked: "${userPrompt.slice(0, 240)}"
- Assistant answered: "${assistantAnswer.slice(0, 700)}"

Identify the real academic subject/topic and a crisp title in ${langHint}.
Return ONLY raw valid JSON:
{
  "action": "create",
  "title": "Short descriptive title (2-5 words)",
  "topic": "Short course/subject tag (1-3 words, e.g. 'אינפי 2', 'הסתברות', 'אלגברה לינארית', 'פייתון')",
  "summary": "Brief 1-sentence summary"
}`;

  try {
    const raw = await Promise.race<string>([
      provider.completeJSON(classifierPrompt, model),
      new Promise<string>((_, reject) =>
        window.setTimeout(() => reject(new Error('ROUTER_TIMEOUT')), 4500)
      ),
    ]);
    const cleaned = raw
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : cleaned);

    const detectedTitle =
      typeof parsed.title === 'string' && parsed.title.trim()
        ? parsed.title.trim().slice(0, 60)
        : (userPrompt.slice(0, 38) || (language === 'en' ? 'Study Session' : 'למידה חדשה')).trim();
    const detectedTopic =
      typeof parsed.topic === 'string' && parsed.topic.trim()
        ? parsed.topic.trim().slice(0, 32)
        : language === 'en'
          ? 'General'
          : 'כללי';
    const detectedSummary =
      typeof parsed.summary === 'string' ? parsed.summary.trim().slice(0, 220) : '';

    if (hasPreviousTurns && parsed.action !== 'create') {
      const shouldUpgrade =
        isGenericTopic(currentConversation!.topic) && !isGenericTopic(detectedTopic);
      return {
        action: 'append',
        conversationId: currentConversation!.id,
        title: shouldUpgrade ? detectedTitle : currentConversation!.title,
        topic: shouldUpgrade ? detectedTopic : currentConversation!.topic,
        summary: detectedSummary || currentConversation!.summary,
        shouldUpdateExistingMeta: shouldUpgrade,
      };
    }

    return {
      action: 'create',
      title: detectedTitle,
      topic: detectedTopic,
      summary: detectedSummary,
    };
  } catch {
    if (hasPreviousTurns) {
      return {
        action: 'append',
        conversationId: currentConversation!.id,
        title: currentConversation!.title,
        topic: currentConversation!.topic,
        summary: currentConversation!.summary,
      };
    }
    return {
      action: 'create',
      title: (userPrompt.slice(0, 36) || (language === 'en' ? 'Study Session' : 'שיחת למידה')).trim(),
      topic: language === 'en' ? 'General' : 'כללי',
      summary: '',
    };
  }
}
