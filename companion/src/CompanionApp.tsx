import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Folder,
  FolderOpen,
  Lock,
  Menu,
  MessageSquare,
  Monitor,
  Play,
  RotateCw,
  Search,
  Sparkles,
  Square,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  AppLanguage,
  CompanionWsMessage,
  ConversationRecord,
  MessageRecord,
} from '@shared/types';
import { applyDocumentLanguage } from '@shared/i18n';
import { copyTextToClipboard } from '@shared/clipboard';
import { scrollToBottomExact } from '@shared/scrollToBottom';
import { usePenScroll } from '@shared/usePenScroll';
import { useMessageWindow } from '@shared/useMessageWindow';
import { PenCopyBubble } from '@/components/PenCopyBubble';
import { saveImageDataUrl } from '@shared/imageActions';
import { useAppStore } from '@/store/useAppStore';
import { ImageLightbox } from '@/components/ImageLightbox';
import { MarkdownRenderer } from '@/components/MarkdownRenderer';

/** This phone's own id: it stays when a session ends, so pairing again replaces the old entry on the PC. */
function getDeviceId(): string {
  try {
    const saved = localStorage.getItem('sunsync_companion_device');
    if (saved) return saved;
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('sunsync_companion_device', id);
    return id;
  } catch {
    return '';
  }
}

export const CompanionApp: React.FC = () => {
  const [lang, setLang] = useState<AppLanguage>(() => {
    const saved = localStorage.getItem('studylens_companion_lang');
    return saved === 'en' ? 'en' : 'he';
  });
  const [uiStyle, setUiStyle] = useState<'glass' | 'classic'>(() => {
    const saved = localStorage.getItem('sunsync_companion_style');
    return saved === 'classic' ? 'classic' : 'glass';
  });
  const [collapsedTopics, setCollapsedTopics] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem('sunsync_companion_collapsed_folders');
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });
  const toggleTopicCollapsed = (topic: string) => {
    setCollapsedTopics((prev) => {
      const next = { ...prev, [topic]: !prev[topic] };
      try {
        localStorage.setItem('sunsync_companion_collapsed_folders', JSON.stringify(next));
      } catch {
        // ignore storage quota
      }
      return next;
    });
  };
  const isHe = lang === 'he';
  const dir = isHe ? 'rtl' : 'ltr';

  useEffect(() => {
    localStorage.setItem('sunsync_companion_style', uiStyle);
  }, [uiStyle]);

  useEffect(() => {
    localStorage.setItem('studylens_companion_lang', lang);
    applyDocumentLanguage(lang);
    // Shared chat components (code blocks, diagrams, lightbox) read the language from the store
    useAppStore.setState((s) => ({ settings: { ...s.settings, language: lang, theme: 'dark' } }));
  }, [lang]);
  const [sessionToken, setSessionToken] = useState<string>(() => {
    return localStorage.getItem('sunsync_companion_session') || '';
  });
  const [pairingInProgress, setPairingInProgress] = useState<boolean>(() => {
    try {
      const p = new URLSearchParams(window.location.search);
      return Boolean(p.get('pair') || p.get('pin'));
    } catch {
      return false;
    }
  });
  const [pinRequired, setPinRequired] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);

  const [connected, setConnected] = useState(false);
  const [pcUnreachable, setPcUnreachable] = useState(false);
  const [retryingConn, setRetryingConn] = useState(false);
  const [wsReconnectNonce, setWsReconnectNonce] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [search, setSearch] = useState('');

  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [streamingMsgId, setStreamingMsgId] = useState<string | null>(null);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  // Diagrams inside answers open the zoom view through the shared store
  const diagramSrc = useAppStore((s) => s.lightboxImage);
  const setDiagramSrc = useAppStore((s) => s.setLightboxImage);

  const [followUp, setFollowUp] = useState('');
  /** True from tapping send until the PC starts (or refuses) to answer. */
  const [awaitingAnswer, setAwaitingAnswer] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [openOnPc, setOpenOnPc] = useState<boolean | null>(null);
  const busy = awaitingAnswer || Boolean(streamingMsgId);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [fontSize, setFontSize] = useState<number>(() => {
    const saved = Number(localStorage.getItem('studylens_companion_fontsize'));
    return saved >= 11 && saved <= 20 ? saved : 14;
  });
  const [fontZoomBadge, setFontZoomBadge] = useState<number | null>(null);
  const fontZoomTimerRef = useRef<number | null>(null);

  const adjustCompanionFont = (next: number) => {
    const clamped = Math.max(11, Math.min(20, next));
    setFontSize(clamped);
    setFontZoomBadge(clamped);
    if (fontZoomTimerRef.current) window.clearTimeout(fontZoomTimerRef.current);
    fontZoomTimerRef.current = window.setTimeout(() => setFontZoomBadge(null), 1100);
  };

  useEffect(() => {
    localStorage.setItem('studylens_companion_fontsize', String(fontSize));
    document.documentElement.style.setProperty('--chat-font-size', `${fontSize}px`);
  }, [fontSize]);

  const activeIdRef = useRef<string | null>(null);
  const streamingMsgIdRef = useRef<string | null>(null);
  const lastTurnCountRef = useRef(0);
  const lastConvIdRef = useRef<string | null>(null);
  const lastNudgedAssistantIdRef = useRef<string | null>(null);
  const pendingNewTurnScrollRef = useRef(false);
  const pendingRoutingAlignRef = useRef(false);
  const userTouchedScrollRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { penSelectMode, penLockNoSelect, exitPenSelectMode, penHandlers, copyBubble, hideCopyBubble } =
    usePenScroll(scrollRef);
  // A long conversation builds only its latest messages at first (see messageWindow.ts)
  const {
    start: windowStart,
    revealEarlier,
    onScroll: onWindowScroll,
  } = useMessageWindow({
    scrollRef,
    convId: activeId,
    total: messages.length,
    paused: streamingMsgId !== null,
  });

  activeIdRef.current = activeId;
  streamingMsgIdRef.current = streamingMsgId;

  const authHeaders = useCallback((): Record<string, string> => {
    return sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {};
  }, [sessionToken]);

  // Never leave the send button stuck on "stop" if the PC does not react
  useEffect(() => {
    if (!awaitingAnswer) return;
    const timer = window.setTimeout(() => {
      setAwaitingAnswer(false);
      setSendError(isHe ? 'המחשב לא הגיב. נסה שוב.' : 'The PC did not respond. Try again.');
    }, 20_000);
    return () => window.clearTimeout(timer);
  }, [awaitingAnswer, isHe]);

  const fetchPcDisplay = useCallback(async () => {
    try {
      const res = await fetch('/api/pc-display', { headers: authHeaders() });
      if (res.ok) setOpenOnPc(((await res.json()) as { openOnPc: boolean }).openOnPc);
    } catch {
      // offline: the switch stays disabled
    }
  }, [authHeaders]);

  const togglePcDisplay = async () => {
    if (openOnPc === null || !connected) return;
    const next = !openOnPc;
    setOpenOnPc(next);
    try {
      const res = await fetch('/api/pc-display', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ openOnPc: next }),
      });
      if (!res.ok) setOpenOnPc(!next);
    } catch {
      setOpenOnPc(!next);
    }
  };

  // Exchange single-use QR ?pair=<code> (or legacy ?pin=) via POST /api/pair and immediately wipe URL query params
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const pairCode = params.get('pair');
    const legacyPin = params.get('pin');
    if (!pairCode && !legacyPin) return;

    // Immediately strip sensitive pairing parameters from browser history & URL bar
    try {
      window.history.replaceState({}, '', window.location.pathname || '/');
    } catch {
      // ignore
    }

    setPinRequired(false);
    setPinError(null);
    setPairingInProgress(true);
    fetch('/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        pairCode ? { pairingCode: pairCode, deviceId: getDeviceId() } : { pin: legacyPin, deviceId: getDeviceId() }
      ),
    })
      .then(async (res) => {
        if (!res.ok) {
          setPinRequired(true);
          setPinError(
            isHe
              ? 'קוד הצימוד פג תוקף או כבר שומש — סרוק QR חדש מהמחשב או הזן PIN.'
              : 'Pairing code expired or already used — scan a fresh QR from your PC or enter PIN.'
          );
          return;
        }
        const data = (await res.json()) as { sessionToken?: string };
        if (data.sessionToken) {
          localStorage.setItem('sunsync_companion_session', data.sessionToken);
          setSessionToken(data.sessionToken);
          setPinRequired(false);
          setPinError(null);
        }
      })
      .catch(() => {
        setPcUnreachable(true);
      })
      .finally(() => {
        setPairingInProgress(false);
      });
  }, [isHe]);

  const fetchConversations = useCallback(async () => {
    if (pairingInProgress) return;
    try {
      const res = await fetch('/api/conversations', { headers: authHeaders() });
      if (res.status === 401) {
        localStorage.removeItem('sunsync_companion_session');
        setSessionToken('');
        setPinRequired(true);
        setPinError(
          isHe
            ? 'סרוק את קוד ה-QR מהמחשב, או הזן את קוד הצימוד בן 6 הספרות שמופיע בהגדרות Companion.'
            : 'Scan the QR code from your PC, or enter the 6-digit pairing code shown in Companion Settings.'
        );
        return;
      }
      if (!res.ok) return;
      setPinRequired(false);
      setPinError(null);
      setPcUnreachable(false);
      const list = (await res.json()) as ConversationRecord[];
      setConversations(list);
      try {
        localStorage.setItem('sunsync_cache_convs', JSON.stringify(list.slice(0, 60)));
      } catch {
        // ignore storage quota
      }
      if (!activeIdRef.current && list.length > 0) {
        setActiveId(list[0].id);
      }
    } catch {
      setPcUnreachable(true);
    }
  }, [authHeaders]);

  const fetchMessages = useCallback(
    async (convId: string) => {
      try {
        const res = await fetch(`/api/conversations/${encodeURIComponent(convId)}/messages`, {
          headers: authHeaders(),
        });
        if (!res.ok) return;
        setPcUnreachable(false);
        const msgs = (await res.json()) as MessageRecord[];
        setMessages((prev) => {
          const liveId = streamingMsgIdRef.current;
          if (!liveId) return msgs;
          const prevLive = prev.find((m) => m.id === liveId);
          if (!prevLive) return msgs;
          return msgs.map((m) =>
            m.id === liveId && prevLive.content.length > m.content.length
              ? { ...m, content: prevLive.content }
              : m
          );
        });
        try {
          // Cache lightweight message copies (omit huge inline base64 strings so storage stays small)
          const slim = msgs.map((m) => ({
            ...m,
            attachments: m.attachments.map((a) => ({ ...a, dataBase64: '' })),
          }));
          localStorage.setItem(`sunsync_cache_msgs_${convId}`, JSON.stringify(slim));
        } catch {
          // ignore storage quota
        }
      } catch {
        setPcUnreachable(true);
        // Load cached messages for offline reading if available
        try {
          const cached = localStorage.getItem(`sunsync_cache_msgs_${convId}`);
          if (cached) {
            setMessages(JSON.parse(cached) as MessageRecord[]);
          }
        } catch {
          // ignore
        }
      }
    },
    [authHeaders]
  );

  const handleManualReconnect = async () => {
    setRetryingConn(true);
    setWsReconnectNonce((n) => n + 1);
    try {
      await fetchConversations();
      if (activeIdRef.current) {
        await fetchMessages(activeIdRef.current);
      }
    } finally {
      setTimeout(() => setRetryingConn(false), 500);
    }
  };

  // Initial load + PIN check
  useEffect(() => {
    fetchConversations().catch(() => {});
  }, [fetchConversations]);

  // Load messages when active conversation changes
  useEffect(() => {
    if (activeId) {
      fetchMessages(activeId).catch(() => {});
    } else {
      setMessages([]);
    }
  }, [activeId, fetchMessages]);

  const updateCompanionScrollBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollBottom(dist > 90 && el.scrollHeight > el.clientHeight + 120);
  }, []);

  const scrollCompanionToBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    setShowScrollBottom(false);
    scrollToBottomExact(el);
  };

  // Keep the start of the new answer in view — never yank the phone screen to the bottom while streaming!
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const userCount = messages.filter((m) => m.role === 'user').length;
    const switched = activeId !== lastConvIdRef.current;

    if (switched) {
      lastConvIdRef.current = activeId;
      lastTurnCountRef.current = userCount;
      lastNudgedAssistantIdRef.current = null;
      pendingNewTurnScrollRef.current = false;
      userTouchedScrollRef.current = false;
      if (pendingRoutingAlignRef.current) {
        const alignToAnswer = () => {
          const box = scrollRef.current;
          if (!box) return;
          const aNodes = box.querySelectorAll<HTMLElement>('[data-msg-role="assistant"]');
          const lastA = aNodes[aNodes.length - 1];
          if (lastA) {
            box.scrollTo({ top: Math.max(0, lastA.offsetTop - 140), behavior: 'auto' });
          }
          updateCompanionScrollBottom();
        };
        window.requestAnimationFrame(alignToAnswer);
        window.setTimeout(() => {
          if (pendingRoutingAlignRef.current) {
            alignToAnswer();
            pendingRoutingAlignRef.current = false;
          }
        }, 180);
        return;
      }
      const userNodes = el.querySelectorAll<HTMLElement>('[data-msg-role="user"]');
      const lastUserNode = userNodes[userNodes.length - 1];
      if (lastUserNode) {
        el.scrollTo({ top: Math.max(0, lastUserNode.offsetTop - 12), behavior: 'auto' });
      }
      updateCompanionScrollBottom();
      return;
    }

    if (userCount > lastTurnCountRef.current) {
      lastTurnCountRef.current = userCount;
      lastNudgedAssistantIdRef.current = null;
      pendingNewTurnScrollRef.current = true;
      userTouchedScrollRef.current = false;
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      window.setTimeout(() => {
        if (pendingNewTurnScrollRef.current && scrollRef.current) {
          scrollRef.current.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
        }
      }, 90);
    } else if (userCount < lastTurnCountRef.current) {
      lastTurnCountRef.current = userCount;
      lastNudgedAssistantIdRef.current = null;
      pendingNewTurnScrollRef.current = false;
      userTouchedScrollRef.current = false;
    }

    // Glide gently ONLY until the prompt pill sits neatly near the top (`offsetTop - 140`),
    // then lock so the user reads smoothly from the start of the answer without ever being dragged down!
    if (
      streamingMsgId &&
      lastNudgedAssistantIdRef.current !== streamingMsgId &&
      !userTouchedScrollRef.current
    ) {
      const liveMsg = messages.find((m) => m.id === streamingMsgId);
      if (liveMsg && liveMsg.content.trim().length > 0) {
        pendingNewTurnScrollRef.current = false;
        const assistantNodes = el.querySelectorAll<HTMLElement>('[data-msg-role="assistant"]');
        const lastAssistantNode = assistantNodes[assistantNodes.length - 1];
        if (lastAssistantNode) {
          const targetTop = Math.max(0, lastAssistantNode.offsetTop - 140);
          const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
          const nextTop = Math.min(targetTop, maxScrollTop);
          if (nextTop > el.scrollTop + 4) {
            el.scrollTo({ top: nextTop, behavior: 'auto' });
          }
          if (maxScrollTop >= targetTop - 4) {
            lastNudgedAssistantIdRef.current = streamingMsgId;
          }
        }
      }
    }
    updateCompanionScrollBottom();
  }, [messages, activeId, streamingMsgId, updateCompanionScrollBottom]);

  // Resilient WebSocket live sync connection to PC
  useEffect(() => {
    if (pinRequired || pairingInProgress || !sessionToken) return;

    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let closedByUnmount = false;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const qs = `?session=${encodeURIComponent(sessionToken)}`;
      ws = new WebSocket(`${proto}//${window.location.host}/ws${qs}`);

      ws.onopen = () => {
        setConnected(true);
        setPcUnreachable(false);
        // Anything that ended while offline is over; a live answer re-marks itself on its next token
        setStreamingMsgId(null);
        void fetchPcDisplay();
        fetchConversations().catch(() => {});
        if (activeIdRef.current) {
          fetchMessages(activeIdRef.current).catch(() => {});
        }
      };

      ws.onmessage = (ev) => {
        try {
          const evt = JSON.parse(ev.data) as CompanionWsMessage;
          switch (evt.type) {
            case 'conversations_updated':
              fetchConversations().catch(() => {});
              break;

            case 'conversation_changed': {
              const targetConv = evt.conversation_id;
              if (targetConv && targetConv !== activeIdRef.current) {
                pendingRoutingAlignRef.current = true;
                setActiveId(targetConv);
              }
              fetchConversations().catch(() => {});
              break;
            }

            case 'message_added': {
              const targetConv = evt.conversation_id;
              if (targetConv && targetConv !== activeIdRef.current) {
                setActiveId(targetConv);
              } else if (targetConv && targetConv === activeIdRef.current && evt.message) {
                setMessages((prev) =>
                  prev.some((m) => m.id === evt.message!.id) ? prev : [...prev, evt.message!]
                );
              }
              break;
            }

            case 'stream_start': {
              const targetConv = evt.conversation_id;
              userTouchedScrollRef.current = false;
              lastNudgedAssistantIdRef.current = null;
              if (targetConv && targetConv !== activeIdRef.current) {
                setActiveId(targetConv);
              }
              setAwaitingAnswer(false);
              setSendError(null);
              if (evt.message_id) {
                setStreamingMsgId(evt.message_id);
                // Clear existing text when regenerating an assistant message
                setMessages((prev) =>
                  prev.map((m) => (m.id === evt.message_id ? { ...m, content: '' } : m))
                );
              }
              break;
            }

            case 'stream_delta': {
              if (evt.message_id && !streamingMsgIdRef.current) setStreamingMsgId(evt.message_id);
              if (
                evt.conversation_id === activeIdRef.current &&
                evt.message_id &&
                evt.delta
              ) {
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === evt.message_id ? { ...m, content: m.content + evt.delta } : m
                  )
                );
              }
              break;
            }

            case 'stream_end': {
              // A late end of a replaced answer must not hide the one now being written
              setStreamingMsgId((live) => (!evt.message_id || live === evt.message_id ? null : live));
              if (!evt.message_id) {
                setAwaitingAnswer(false);
                setSendError(evt.error || null);
                break;
              }
              if (
                evt.conversation_id === activeIdRef.current &&
                evt.message_id &&
                typeof evt.content === 'string'
              ) {
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === evt.message_id ? { ...m, content: evt.content! } : m
                  )
                );
              }
              fetchConversations().catch(() => {});
              break;
            }

            case 'settings_sync':
              setOpenOnPc(evt.open_pc_when_companion_active !== 'companion_only');
              break;
          }
        } catch {
          // ignore malformed WS frames
        }
      };

      ws.onclose = () => {
        setConnected(false);
        setPcUnreachable(true);
        setAwaitingAnswer(false);
        setStreamingMsgId(null);
        if (!closedByUnmount) {
          reconnectTimer = window.setTimeout(connect, 2200);
        }
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();

    return () => {
      closedByUnmount = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [fetchConversations, fetchMessages, fetchPcDisplay, sessionToken, pinRequired, pairingInProgress, wsReconnectNonce]);

  const groupedConversations = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = q
      ? conversations.filter(
          (c) =>
            c.title.toLowerCase().includes(q) ||
            c.topic.toLowerCase().includes(q) ||
            c.summary.toLowerCase().includes(q)
        )
      : conversations;

    const map = new Map<string, ConversationRecord[]>();
    for (const c of filtered) {
      const key = c.topic || 'כללי';
      const arr = map.get(key) ?? [];
      arr.push(c);
      map.set(key, arr);
    }
    return Array.from(map.entries());
  }, [conversations, search]);

  const activeConv = conversations.find((c) => c.id === activeId) ?? null;

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pinInput.trim();
    const compact = cleaned.replace(/[\s-]+/g, '');
    if (!compact) return;
    setPairingInProgress(true);
    setPinError(null);
    try {
      // Accepts EITHER the 6-digit one-time pairing code shown under the QR OR a configured PIN
      const res = await fetch('/api/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingCode: compact, pin: cleaned, deviceId: getDeviceId() }),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        setPinError(
          errBody.error ||
            (isHe
              ? 'קוד צימוד או PIN שגוי / פג תוקף — בדוק את הקוד ב-SunSync במחשב.'
              : 'Invalid or expired pairing code / PIN — check the code in SunSync on PC.')
        );
        return;
      }
      const data = (await res.json()) as { sessionToken?: string };
      if (data.sessionToken) {
        localStorage.setItem('sunsync_companion_session', data.sessionToken);
        setSessionToken(data.sessionToken);
        setPinInput('');
        setPinRequired(false);
        setWsReconnectNonce((n) => n + 1);
      }
    } catch {
      setPcUnreachable(true);
    } finally {
      setPairingInProgress(false);
    }
  };

  /** Sends a request to the PC and shows the red "stop" state right away. */
  const askPc = async (path: string, body: object): Promise<boolean> => {
    if (!activeId || busy || !connected) return false;
    setAwaitingAnswer(true);
    setSendError(null);
    try {
      const res = await fetch(`/api/conversations/${encodeURIComponent(activeId)}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify(body),
      });
      if (res.ok) return true;
      setSendError(
        res.status === 429
          ? isHe ? 'יותר מדי בקשות בדקה. נסה שוב עוד רגע.' : 'Too many requests. Try again in a moment.'
          : isHe ? 'השליחה נכשלה. נסה שוב.' : 'Could not send. Try again.'
      );
    } catch {
      setSendError(isHe ? 'אין חיבור למחשב.' : 'No connection to the PC.');
    }
    setAwaitingAnswer(false);
    return false;
  };

  const handleSendFollowUp = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = followUp.trim();
    if (!text || busy) return;
    setFollowUp('');
    // Give the question back if it never reached the PC
    if (!(await askPc('followup', { prompt: text }))) setFollowUp((typed) => typed || text);
  };

  const handleCopyMessage = (msgId: string, content: string) => {
    void copyTextToClipboard(content).then((ok) => {
      if (ok) {
        setCopiedMsgId(msgId);
        setTimeout(() => setCopiedMsgId((prev) => (prev === msgId ? null : prev)), 1700);
      }
    });
  };

  const handleRegenerateMessage = (msgId: string) => askPc('regenerate', { messageId: msgId });

  const handleStopStreaming = async () => {
    if (!connected || !busy) return;
    setAwaitingAnswer(false);
    await fetch('/api/stop', {
      method: 'POST',
      headers: { ...authHeaders() },
    }).catch(() => {});
  };

  if (pinRequired) {
    return (
      <div
        dir={dir}
        className="flex min-h-screen items-center justify-center bg-[#0d0f14] p-4 text-slate-100"
      >
        <form
          onSubmit={handlePinSubmit}
          className="w-full max-w-xs space-y-4 rounded-2xl border border-white/10 bg-[#151924] p-6 shadow-2xl"
        >
          <div className="flex items-center gap-2 text-indigo-400">
            <Lock className="h-5 w-5" />
            <h1 className="text-base font-semibold text-white">SunSync Companion</h1>
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            {isHe
              ? 'לצימוד חד-פעמי: סרוק את קוד ה-QR בהגדרות Companion במחשב, או הזן כאן את קוד הצימוד בן 6 הספרות (או קוד PIN אם הגדרת).'
              : 'One-time pairing: scan the QR code in SunSync Companion settings on your PC, or enter the 6-digit pairing code (or PIN) shown there.'}
          </p>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            dir="ltr"
            autoFocus
            value={pinInput}
            onChange={(e) => setPinInput(e.target.value)}
            placeholder="123 456"
            className="w-full rounded-xl border border-white/10 bg-[#0d0f14] px-3 py-2.5 text-center font-mono text-base tracking-[0.25em] text-white focus:border-indigo-500 focus:outline-none"
          />
          {pinError && <div className="text-xs text-rose-400">{pinError}</div>}
          <button
            type="submit"
            className="w-full rounded-xl bg-indigo-500 py-2.5 text-sm font-medium text-white hover:bg-indigo-600"
          >
            {isHe ? 'התחבר למחשב' : 'Connect to PC'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div
      dir={dir}
      data-ui-style={uiStyle}
      style={
        uiStyle === 'classic'
          ? { background: '#0d0f14' }
          : {
              background:
                'radial-gradient(ellipse 90% 40% at 50% -10%, rgba(99, 102, 241, 0.16), transparent 65%), linear-gradient(160deg, #131826 0%, #0b0e17 100%)',
            }
      }
      className="flex h-full w-full overflow-hidden text-slate-100"
    >
      {/* Desktop/Tablet Sidebar + Mobile Slide-over */}
      <aside
        className={`fixed inset-y-0 start-0 z-30 flex w-72 flex-col border-e border-white/[0.09] transition-transform md:static md:translate-x-0 ${
          uiStyle === 'classic'
            ? 'bg-[#131722]'
            : 'bg-[#121728]/88 backdrop-blur-2xl'
        } ${
          sidebarOpen ? 'translate-x-0' : isHe ? 'translate-x-full' : '-translate-x-full'
        }`}
      >
        <div
          style={{ paddingTop: 'max(14px, env(safe-area-inset-top, 0px))' }}
          className="flex items-center justify-between border-b border-white/[0.08] px-4 pb-3"
        >
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-indigo-400" />
            <span className="text-sm font-bold tracking-tight">SunSync</span>
          </div>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 md:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="border-b border-white/10 p-3">
          <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-[#0d0f14] px-3 py-2">
            <Search className="h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={isHe ? 'חיפוש נושא או שיחה...' : 'Search topic or chat...'}
              className="w-full bg-transparent text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="companion-scroll flex-1 space-y-4 p-3">
          {groupedConversations.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              {isHe ? 'אין עדיין שיחות מסונכרנות מהמחשב.' : 'No synced conversations yet.'}
            </div>
          ) : (
            groupedConversations.map(([topic, items]) => {
              const isCollapsed = !search.trim() && Boolean(collapsedTopics[topic]);
              const CollapsedChevron = dir === 'rtl' ? ChevronLeft : ChevronRight;
              return (
                <div key={topic}>
                  <button
                    type="button"
                    aria-expanded={!isCollapsed}
                    onClick={() => toggleTopicCollapsed(topic)}
                    className="mb-1 flex w-full items-center gap-1.5 rounded-lg px-1.5 py-1 text-start text-[11px] font-semibold text-slate-300 transition hover:bg-white/[0.06] hover:text-white"
                  >
                    {isCollapsed ? (
                      <CollapsedChevron className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                    )}
                    {isCollapsed ? (
                      <Folder className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                    ) : (
                      <FolderOpen className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                    )}
                    <span className="truncate">{topic}</span>
                    <span className="text-[10px] font-normal text-slate-500">({items.length})</span>
                  </button>
                  {!isCollapsed && (
                    <div className="ms-3 space-y-1 border-s border-white/[0.12] ps-2.5">
                      {items.map((conv) => {
                        const active = conv.id === activeId;
                        return (
                          <button
                            key={conv.id}
                            type="button"
                            onClick={() => {
                              setActiveId(conv.id);
                              setSidebarOpen(false);
                            }}
                            className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-start transition ${
                              active
                                ? 'bg-indigo-500/20 text-white ring-1 ring-indigo-500/50'
                                : 'text-slate-300 hover:bg-white/5'
                            }`}
                          >
                            <MessageSquare className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-xs font-medium">{conv.title}</div>
                              <div className="text-[10px] text-slate-400">
                                {isHe ? `${conv.messageCount} הודעות` : `${conv.messageCount} msgs`} ·{' '}
                                {new Date(conv.updatedAt).toLocaleTimeString(isHe ? 'he-IL' : 'en-US', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
        <div
          style={{
            paddingBottom: 'max(12px, calc(env(safe-area-inset-bottom, 0px) - 12px))',
          }}
          className="border-t border-white/[0.08] px-3 pt-3"
        >
          <button
            type="button"
            role="switch"
            aria-checked={openOnPc ?? false}
            disabled={openOnPc === null || !connected}
            onClick={togglePcDisplay}
            className="mb-3 flex w-full items-center gap-2.5 rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 py-2.5 text-start transition hover:bg-white/[0.07] disabled:opacity-45"
          >
            <Monitor className={`h-4 w-4 shrink-0 ${openOnPc ? 'text-indigo-400' : 'text-slate-500'}`} />
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-medium text-slate-200">
                {isHe ? 'פתח צ׳אט גם במחשב' : 'Also open the chat on the PC'}
              </span>
              <span className="block text-[10.5px] text-slate-400">
                {openOnPc === false
                  ? isHe ? 'תשובות מופיעות רק כאן' : 'Answers appear only here'
                  : isHe ? 'תשובות מופיעות כאן ובמחשב' : 'Answers appear here and on the PC'}
              </span>
            </span>
            <span
              dir="ltr"
              className={`relative h-5 w-9 shrink-0 rounded-full transition ${openOnPc ? 'bg-indigo-500' : 'bg-white/15'}`}
            >
              <span
                className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
                  openOnPc ? 'translate-x-4' : ''
                }`}
              />
            </span>
          </button>
          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
            <span>{isHe ? 'ערכת עיצוב' : 'UI Style'}</span>
            <div className="flex rounded-lg bg-white/5 p-0.5">
              <button
                type="button"
                onClick={() => setUiStyle('glass')}
                className={`rounded-md px-2 py-0.5 text-[10.5px] font-medium transition ${
                  uiStyle === 'glass' ? 'bg-indigo-500 text-white' : 'text-slate-400'
                }`}
              >
                {isHe ? 'זכוכית' : 'Glass'}
              </button>
              <button
                type="button"
                onClick={() => setUiStyle('classic')}
                className={`rounded-md px-2 py-0.5 text-[10.5px] font-medium transition ${
                  uiStyle === 'classic' ? 'bg-indigo-500 text-white' : 'text-slate-400'
                }`}
              >
                {isHe ? 'קלאסי' : 'Classic'}
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Mobile backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-20 bg-black/60 md:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Main Synced Chat Area */}
      <main className="relative flex min-w-0 flex-1 flex-col">
        <header
          style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
          className={`flex min-h-14 shrink-0 items-center justify-between gap-2 border-b px-3 py-2 ${
            uiStyle === 'classic'
              ? 'border-white/10 bg-[#131722]'
              : 'border-white/[0.08] bg-white/[0.04] backdrop-blur-2xl'
          }`}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="shrink-0 rounded-lg p-1.5 text-slate-300 hover:bg-white/10 md:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">
                {activeConv ? activeConv.title : 'SunSync Companion'}
              </div>
              {activeConv && (
                <div className="truncate text-[11px] text-indigo-300">{activeConv.topic}</div>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <div
              dir="ltr"
              className="flex items-center gap-0.5 rounded-full border border-white/10 bg-white/5 px-1 py-0.5 text-[11px]"
            >
              <button
                type="button"
                disabled={fontSize <= 11}
                onClick={() => adjustCompanionFont(fontSize - 1)}
                className="flex h-5 w-5 items-center justify-center rounded-full text-xs text-slate-300 hover:bg-white/10 hover:text-white disabled:opacity-35"
                title={isHe ? 'הקטן פונט' : 'Decrease font'}
              >
                -
              </button>
              <button
                type="button"
                onClick={() => adjustCompanionFont(14)}
                className={`flex h-5 min-w-[20px] items-center justify-center rounded-full px-1 text-[11px] font-semibold transition ${
                  fontZoomBadge !== null
                    ? 'font-mono text-indigo-300'
                    : 'text-slate-300 hover:text-white'
                }`}
                title={isHe ? 'אפס גודל פונט' : 'Reset font size'}
              >
                {fontZoomBadge !== null ? fontZoomBadge : 'A'}
              </button>
              <button
                type="button"
                disabled={fontSize >= 20}
                onClick={() => adjustCompanionFont(fontSize + 1)}
                className="flex h-5 w-5 items-center justify-center rounded-full text-xs text-slate-300 hover:bg-white/10 hover:text-white disabled:opacity-35"
                title={isHe ? 'הגדל פונט' : 'Increase font'}
              >
                +
              </button>
            </div>

            <button
              type="button"
              onClick={() => setLang((l) => (l === 'he' ? 'en' : 'he'))}
              className="rounded-full bg-white/5 px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-white/10"
              title="Switch language / החלף שפה"
            >
              {isHe ? 'EN' : 'עברית'}
            </button>

            <button
              type="button"
              dir="ltr"
              onClick={() => {
                fetchConversations().catch(() => {});
                if (activeId) fetchMessages(activeId).catch(() => {});
              }}
              title={
                connected
                  ? isHe
                    ? 'מחובר למחשב בזמן אמת — לחץ לרענון'
                    : 'Live synced with PC — tap to refresh'
                  : isHe
                    ? 'מנותק מהמחשב — לחץ לניסיון חיבור'
                    : 'Disconnected — tap to reconnect'
              }
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold tracking-wider transition active:scale-95 ${
                connected
                  ? 'bg-rose-500/20 text-rose-400 ring-1 ring-rose-500/50 hover:bg-rose-500/30'
                  : 'bg-white/5 text-slate-500 ring-1 ring-white/10 hover:bg-white/10'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  connected ? 'animate-pulse bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.9)]' : 'bg-slate-500'
                }`}
              />
              <span>LIVE</span>
            </button>
          </div>
        </header>

        <PenCopyBubble position={copyBubble} isHe={isHe} onDone={hideCopyBubble} />
        {penSelectMode && (
          // Floats over the chat: taking up space would shift the text away from under the pen
          <div className="relative z-20 h-0 shrink-0">
            <div className="absolute inset-x-0 top-0 flex items-center justify-between gap-2 border-b border-indigo-400/40 bg-[#23264f]/95 px-3.5 py-1.5 text-[11px] text-indigo-100">
              <span>
                {isHe
                  ? 'מצב סימון טקסט בעט פעיל — סמן טקסט להעתקה'
                  : 'Pen text-select mode active — drag to highlight'}
              </span>
              <button
                type="button"
                onClick={exitPenSelectMode}
                className="rounded-md bg-indigo-500 px-2 py-0.5 text-[10.5px] font-medium text-white"
              >
                {isHe ? 'חזור לגלילה' : 'Back to scroll'}
              </button>
            </div>
          </div>
        )}

        {/* Messages OR Full-Screen Offline Screen */}
        <div
          ref={scrollRef}
          onScroll={() => {
            updateCompanionScrollBottom();
            onWindowScroll();
          }}
          onWheel={() => {
            userTouchedScrollRef.current = true;
          }}
          onTouchStart={() => {
            userTouchedScrollRef.current = true;
          }}
          {...penHandlers}
          className={`companion-scroll relative flex-1 space-y-4 px-4 py-4 md:px-8 ${
            penLockNoSelect ? 'pen-no-select' : ''
          }`}
        >
          {!connected && pcUnreachable ? (
            <div className="flex h-full flex-col items-center justify-center px-5 text-center text-slate-300">
              <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl border border-rose-500/35 bg-rose-500/15 text-rose-400 shadow-xl">
                <WifiOff className="h-8 w-8" />
              </div>
              <div className="text-lg font-bold text-white">
                {isHe ? 'אין חיבור לתוכנה במחשב' : 'No connection to SunSync on PC'}
              </div>
              <p className="mt-2 max-w-xs text-xs leading-relaxed text-slate-400">
                {isHe
                  ? 'ודא ש-SunSync פתוחה במחשב ושאתה מחובר לאותה רשת Wi-Fi. אם כתובת הרשת השתנתה — סרוק שוב את ה-QR.'
                  : 'Make sure SunSync is running on your PC on the same Wi-Fi network. If your IP changed, re-scan the QR code.'}
              </p>
              <button
                type="button"
                onClick={handleManualReconnect}
                className="mt-6 inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-indigo-500 to-sky-500 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-indigo-500/30 transition hover:brightness-110 active:scale-95"
              >
                <RotateCw className={`h-4 w-4 ${retryingConn ? 'animate-spin' : ''}`} />
                <span>{retryingConn ? (isHe ? 'מתחבר...' : 'Connecting...') : isHe ? 'ניסיון שוב' : 'Try Again'}</span>
              </button>
            </div>
          ) : !activeConv ? (
            <div className="flex h-full flex-col items-center justify-center text-center text-slate-400">
              <Sparkles className="mb-3 h-10 w-10 text-indigo-400/70" />
              <div className="text-base font-semibold text-slate-200">
                {isHe ? 'מחובר למחשב — ממתין ללכידה הבאה' : 'Connected to PC — waiting for next capture'}
              </div>
              <p className="mt-1.5 max-w-sm text-xs leading-relaxed">
                {isHe
                  ? 'ברגע שתצלם שקף במחשב, התשובה תופיע כאן בזמן אמת (גם אם בחרת להשאיר את הפאנל במחשב מוסתר).'
                  : 'As soon as you capture a slide on your PC, the answer streams here live (even when the PC overlay stays hidden).'}
              </p>
            </div>
          ) : (
            <>
              {windowStart > 0 && (
                <button
                  type="button"
                  onClick={() => revealEarlier()}
                  className="mx-auto block rounded-full border border-white/10 px-3 py-1 text-[11px] text-slate-400 transition hover:bg-white/5"
                >
                  {isHe ? `הודעות קודמות (${windowStart})` : `Earlier messages (${windowStart})`}
                </button>
              )}
              {messages.slice(windowStart).map((msg) => {
              const isUser = msg.role === 'user';
              const isLive = msg.id === streamingMsgId;
              return (
                <div
                  key={msg.id}
                  data-msg-id={msg.id}
                  data-msg-role={msg.role}
                  // Messages off screen skip layout and painting until the reader gets near them
                  className={`mx-auto flex max-w-3xl flex-col [content-visibility:auto] [contain-intrinsic-size:auto_420px] ${
                    isUser ? 'items-start' : 'items-end'
                  }`}
                >
                  {isUser ? (
                    <div className="max-w-[90%] space-y-2">
                      {msg.attachments && msg.attachments.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {msg.attachments.map((att) => {
                            const src = att.dataBase64
                              ? `data:${att.mimeType};base64,${att.dataBase64}`
                              : `/api/attachments/${att.id}`;
                            return (
                              <button
                                key={att.id}
                                type="button"
                                onClick={() => setLightboxSrc(src)}
                                className="overflow-hidden rounded-2xl border border-white/[0.12] bg-white/[0.04] p-1.5 text-start shadow-md transition hover:border-indigo-400/50"
                              >
                                <div className="overflow-hidden rounded-xl bg-white/95">
                                  <img
                                    src={src}
                                    alt="Captured slide"
                                    onLoad={() => {
                                      const box = scrollRef.current;
                                      if (!box) return;
                                      if (pendingNewTurnScrollRef.current) {
                                        box.scrollTo({
                                          top: box.scrollHeight,
                                          behavior: 'smooth',
                                        });
                                      } else if (pendingRoutingAlignRef.current) {
                                        const aNodes = box.querySelectorAll<HTMLElement>('[data-msg-role="assistant"]');
                                        const lastA = aNodes[aNodes.length - 1];
                                        if (lastA) {
                                          box.scrollTo({
                                            top: Math.max(0, lastA.offsetTop - 140),
                                            behavior: 'auto',
                                          });
                                        }
                                      }
                                    }}
                                    className="max-h-48 max-w-full object-contain"
                                  />
                                </div>
                                <div className="mt-1 px-1 text-[10px] text-slate-400">
                                  {isHe ? 'נלכד מהמחשב · לחץ להגדלה' : 'Captured from PC · tap to zoom'}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {msg.content && (
                        <div className="inline-block rounded-2xl rounded-ss-sm bg-gradient-to-br from-indigo-500 to-violet-600 px-3.5 py-2.5 text-white shadow-md shadow-indigo-500/20">
                          <p dir="auto" className="studylens-user-text whitespace-pre-wrap">
                            {msg.content}
                          </p>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div
                      className={
                        uiStyle === 'classic'
                          ? 'w-full rounded-2xl rounded-se-sm border border-white/10 bg-[#151924] px-4 py-3 text-slate-100'
                          : 'w-full px-0.5 py-1 text-slate-100'
                      }
                    >
                      {msg.content ? (
                        <MarkdownRenderer content={msg.content} streaming={isLive} />
                      ) : isLive ? (
                        <div className="flex items-center gap-2 py-1 text-xs text-slate-400">
                          <span className="inline-flex gap-1">
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-indigo-400 [animation-delay:-0.25s]" />
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-indigo-400 [animation-delay:-0.12s]" />
                            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-indigo-400" />
                          </span>
                          <span>{isHe ? 'חושב...' : 'Thinking...'}</span>
                          <button
                            type="button"
                            onClick={handleStopStreaming}
                            className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-white/15 bg-white/[0.06] text-slate-400 transition hover:border-rose-400/50 hover:bg-rose-500/20 hover:text-rose-300"
                            title={isHe ? 'בטל חשיבה' : 'Cancel thinking'}
                            aria-label={isHe ? 'בטל חשיבה' : 'Cancel thinking'}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ) : (
                        <div className="py-1 text-xs italic text-slate-500">
                          {isHe ? 'בוטל' : 'Cancelled'}
                        </div>
                      )}
                      {isLive && msg.content && (
                        <span className="mt-1 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-indigo-400" />
                      )}
                    </div>
                  )}

                  {/* Crisp Glass Pill Copy & Retry Action Bar */}
                  {!isLive && msg.content && (
                    <div
                      className={`mt-1.5 flex items-center gap-1.5 text-[11px] text-slate-400 ${
                        isUser
                          ? 'px-1'
                          : 'w-full justify-between border-b border-white/[0.07] pb-3.5'
                      }`}
                    >
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleCopyMessage(msg.id, msg.content)}
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-white/[0.1] bg-white/[0.04] px-2 py-1 text-slate-300 transition hover:border-indigo-400/40 hover:bg-white/[0.09] hover:text-white"
                        >
                          {copiedMsgId === msg.id ? (
                            <>
                              <Check className="h-3.5 w-3.5 text-emerald-400" />
                              <span className="text-emerald-400">
                                {isHe ? 'הועתק' : 'Copied'}
                              </span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" />
                              <span>{isHe ? 'העתק' : 'Copy'}</span>
                            </>
                          )}
                        </button>

                        {!isUser && (
                          <button
                            type="button"
                            disabled={!connected || busy}
                            onClick={() => handleRegenerateMessage(msg.id)}
                            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-white/[0.1] bg-white/[0.04] px-2 py-1 text-slate-300 transition hover:border-indigo-400/40 hover:bg-white/[0.09] hover:text-white disabled:opacity-40"
                          >
                            <RotateCw className="h-3.5 w-3.5" />
                            <span>{isHe ? 'חוזר' : 'Retry'}</span>
                          </button>
                        )}

                        {!isUser && messages[messages.length - 1]?.id === msg.id && (
                          <button
                            type="button"
                            disabled={!connected || busy}
                            onClick={() => {
                              const prompt = isHe
                                ? 'המשך בדיוק מהנקודה שבה הפסקת, בלי לחזור על מה שכבר כתבת.'
                                : 'Continue right from where you stopped, without repeating what you already wrote.';
                              void askPc('followup', { prompt });
                            }}
                            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-indigo-400/30 bg-indigo-500/12 px-2 py-1 text-indigo-300 transition hover:border-indigo-400/50 hover:bg-indigo-500/20 hover:text-white disabled:opacity-40"
                          >
                            <Play className="h-3 w-3 fill-current" />
                            <span>{isHe ? 'המשך' : 'Continue'}</span>
                          </button>
                        )}
                      </div>

                      {!isUser && msg.modelUsed && (
                        <span dir="ltr" className="truncate font-mono text-[10px] opacity-70">
                          {msg.modelUsed}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
              })}
            </>
          )}
        </div>

        {/* Floating Scroll-to-Bottom Pill when answer extends below the fold */}
        {showScrollBottom && activeConv && (connected || !pcUnreachable) && (
          <button
            type="button"
            onClick={scrollCompanionToBottom}
            style={{ bottom: 'calc(70px + max(0px, env(safe-area-inset-bottom, 0px) - 10px))' }}
            className="absolute left-1/2 z-20 inline-flex -translate-x-1/2 items-center gap-1 rounded-full border border-white/15 bg-[#151a2b]/95 px-3 py-1.5 text-[11px] font-medium text-slate-100 shadow-xl backdrop-blur-md transition hover:border-indigo-400"
          >
            <ArrowDown className="h-3.5 w-3.5 text-indigo-400" />
            <span>{isHe ? 'למטה' : 'Latest'}</span>
          </button>
        )}

        {/* Send follow-up from Companion back to PC */}
        {activeConv && (connected || !pcUnreachable) && (
          <form
            onSubmit={handleSendFollowUp}
            style={{
              paddingBottom: 'max(10px, calc(env(safe-area-inset-bottom, 0px) - 8px))',
            }}
            className="shrink-0 border-t border-white/[0.08] bg-[#131828]/95 px-3 pt-2 backdrop-blur-xl"
          >
            {sendError && (
              <div role="alert" dir="auto" className="mx-auto mb-1.5 max-w-3xl px-1 text-[11px] text-amber-300">
                {sendError}
              </div>
            )}
            <div className="mx-auto flex max-w-3xl items-center gap-2 rounded-xl border border-white/[0.12] bg-white/[0.05] p-1 shadow-inner focus-within:border-indigo-400/60 focus-within:ring-2 focus-within:ring-indigo-500/20">
              <input
                type="text"
                dir={followUp ? 'auto' : dir}
                value={followUp}
                onChange={(e) => setFollowUp(e.target.value)}
                placeholder={
                  isHe
                    ? 'שלח שאלת המשך מהמכשיר למחשב...'
                    : 'Send a follow-up question to PC...'
                }
                className="flex-1 bg-transparent px-2.5 py-1.5 text-sm text-white placeholder:text-slate-500 focus:outline-none"
              />
              {busy ? (
                <button
                  type="button"
                  onClick={handleStopStreaming}
                  disabled={!connected}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-500 text-white transition hover:bg-rose-600"
                  title={isHe ? 'עצור' : 'Stop'}
                  aria-label={isHe ? 'עצור' : 'Stop'}
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!followUp.trim() || !connected}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-500 text-white transition hover:bg-indigo-600 disabled:opacity-40"
                  title={isHe ? 'שלח' : 'Send'}
                  aria-label={isHe ? 'שלח' : 'Send'}
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              )}
            </div>
          </form>
        )}
      </main>

      <ImageLightbox
        src={lightboxSrc ?? diagramSrc}
        onClose={() => {
          setLightboxSrc(null);
          setDiagramSrc(null);
        }}
        onDownload={(src) => {
          const ext = src.startsWith('data:image/svg') ? 'svg' : src.startsWith('data:image/png') ? 'png' : 'jpg';
          void saveImageDataUrl(src, `sunsync-${Date.now()}.${ext}`);
        }}
      />
    </div>
  );
};
