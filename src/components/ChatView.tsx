import { formatAccelerator, isMac } from '@shared/platform';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Brain,
  Camera,
  Check,
  Copy,
  Download,
  FileCode2,
  FileText,
  FolderGit2,
  Mic,
  Paperclip,
  PictureInPicture2,
  Play,
  RotateCw,
  Sparkles,
  Square,
  Upload,
  X,
} from 'lucide-react';
import { STRINGS } from '@shared/i18n';
import { copyTextToClipboard } from '@shared/clipboard';
import { copyImageDataUrlToClipboard, saveImageDataUrl } from '@shared/imageActions';
import { usePenScroll } from '@shared/usePenScroll';
import {
  BACKGROUND_STEP,
  earlierStart,
  initialStart,
  needsEarlier,
  needsMoreToFill,
} from '@shared/messageWindow';
import { PenCopyBubble } from './PenCopyBubble';
import type { ThinkingLevel } from '@shared/types';
import { tauriApi } from '@/lib/tauri';
import { getEffectiveModels } from '@/services/ai/modelDiscovery';
import { modelSupportsThinking, PROVIDER_CATALOG } from '@/services/ai/types';
import { useAppStore } from '@/store/useAppStore';
import { MarkdownRenderer } from './MarkdownRenderer';

interface PendingTextFile {
  id: string;
  name: string;
  content: string;
  size: number;
}

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'yaml', 'yml', 'toml', 'xml', 'html', 'htm', 'css',
  'js', 'jsx', 'ts', 'tsx', 'py', 'java', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'rs', 'go', 'rb',
  'php', 'swift', 'kt', 'sql', 'sh', 'ps1', 'bat', 'tex', 'r', 'm', 'log', 'ini', 'env', 'svg',
]);

function isTextLikeFile(file: File): boolean {
  if (file.type.startsWith('text/')) return true;
  if (
    [
      'application/json',
      'application/xml',
      'application/javascript',
      'application/typescript',
    ].includes(file.type)
  ) {
    return true;
  }
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  return TEXT_EXTENSIONS.has(ext);
}

interface ChatViewProps {
  onUserActivity: () => void;
  onInputFocusChange: (focused: boolean) => void;
}

export const ChatView: React.FC<ChatViewProps> = ({ onUserActivity, onInputFocusChange }) => {
  const {
    settings,
    dynamicModels,
    configuredProviders,
    verifiedModels,
    unavailableModels,
    updateSettings,
    setProviderAndModel,
    openSettings,
    conversations,
    activeConversationId,
    messages,
    pendingAttachments,
    isStreaming,
    streamingMessageId,
    fallbackNotice,
    routingNotice,
    focusInputTrigger,
    composerResetSignal,
    sendMessage,
    regenerateResponse,
    stopStreaming,
    removePendingAttachment,
    addPendingScreenshot,
    setLightboxImage,
    moveRoutedMessagesToNewChat,
    dismissRoutingNotice,
  } = useAppStore();

  const t = STRINGS[settings.language];
  const isHe = settings.language === 'he';

  const [input, setInput] = useState('');
  const [pendingTextFiles, setPendingTextFiles] = useState<PendingTextFile[]>([]);
  const [kbLang, setKbLang] = useState<{ code: string; label: string }>({
    code: settings.language,
    label: settings.language === 'he' ? 'עב' : 'EN',
  });
  const [composerFocused, setComposerFocused] = useState(false);

  const syncKeyboardLanguage = () => {
    tauriApi
      .getKeyboardLanguage()
      .then((info) => setKbLang(info))
      .catch(() => {});
  };

  useEffect(() => {
    syncKeyboardLanguage();
  }, []);

  // Poll OS keyboard language lightly ONLY while typing in the chat box so Alt+Shift / Win+Space updates live
  useEffect(() => {
    if (!composerFocused) return;
    syncKeyboardLanguage();
    const timer = window.setInterval(syncKeyboardLanguage, 550);
    return () => window.clearInterval(timer);
  }, [composerFocused]);

  const handleCycleKeyboardLang = async () => {
    onUserActivity();
    await tauriApi.activateMainPanelForInput().catch(() => {});
    textareaRef.current?.focus();
    const next = await tauriApi.cycleKeyboardLanguage().catch(() => null);
    if (next) setKbLang(next);
    window.setTimeout(syncKeyboardLanguage, 120);
  };

  const handleStartVoiceTyping = async () => {
    onUserActivity();
    textareaRef.current?.focus();
    await tauriApi.startWindowsVoiceTyping().catch(() => {});
  };
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [zoomToast, setZoomToast] = useState<number | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [copiedAttId, setCopiedAttId] = useState<string | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [thinkingMenuOpen, setThinkingMenuOpen] = useState(false);
  const thinkingMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!thinkingMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (thinkingMenuRef.current && !thinkingMenuRef.current.contains(e.target as Node)) {
        setThinkingMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [thinkingMenuOpen]);

  const zoomTimerRef = useRef<number | null>(null);
  const dragDepthRef = useRef(0);
  const internalDragRef = useRef(false);
  const lastTurnCountRef = useRef(0);
  const lastConvIdRef = useRef<string | null>(null);
  const lastNudgedAssistantIdRef = useRef<string | null>(null);
  const pendingNewTurnScrollRef = useRef(false);
  const pendingRoutingAlignRef = useRef(false);
  const userTouchedScrollRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  // A long conversation builds only its latest messages at first (see messageWindow.ts)
  const [messageWindow, setMessageWindow] = useState({
    convId: activeConversationId,
    start: initialStart(messages.length),
  });
  const windowStart = Math.min(
    messageWindow.convId === activeConversationId ? messageWindow.start : initialStart(messages.length),
    messages.length
  );
  const revealAnchorRef = useRef<{ id: string; offset: number } | null>(null);
  const lastScrollAtRef = useRef(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { penSelectMode, penLockNoSelect, exitPenSelectMode, penHandlers, copyBubble, hideCopyBubble } =
    usePenScroll(scrollRef);

  const adjustFontSize = (nextSize: number) => {
    const clamped = Math.max(11, Math.min(18, nextSize));
    if (clamped === settings.chatFontSize) return;
    updateSettings({ chatFontSize: clamped });
    setZoomToast(clamped);
    if (zoomTimerRef.current) window.clearTimeout(zoomTimerRef.current);
    zoomTimerRef.current = window.setTimeout(() => setZoomToast(null), 1100);
  };

  // Ctrl + / Ctrl - / Ctrl 0 quick font-size zoom in chat
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') {
        e.preventDefault();
        adjustFontSize(settings.chatFontSize + 1);
      } else if (e.key === '-' || e.code === 'NumpadSubtract') {
        e.preventDefault();
        adjustFontSize(settings.chatFontSize - 1);
      } else if (e.key === '0' || e.code === 'Numpad0') {
        e.preventDefault();
        adjustFontSize(13);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [settings.chatFontSize]);

  const handleWheelZoom = (e: React.WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    adjustFontSize(settings.chatFontSize + (e.deltaY < 0 ? 1 : -1));
  };

  const updateScrollBottomPill = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollBottom(distanceFromBottom > 90 && el.scrollHeight > el.clientHeight + 120);
  };

  /** Builds one more step of older messages without moving what the reader is looking at. */
  const revealEarlier = (step?: number): boolean => {
    const el = scrollRef.current;
    if (!el || windowStart <= 0 || revealAnchorRef.current) return false;
    const first = el.querySelector<HTMLElement>('[data-msg-id]');
    if (!first?.dataset.msgId) return false;
    revealAnchorRef.current = { id: first.dataset.msgId, offset: first.offsetTop - el.scrollTop };
    setMessageWindow({ convId: activeConversationId, start: earlierStart(windowStart, step) });
    return true;
  };

  const handleScroll = () => {
    lastScrollAtRef.current = performance.now();
    onUserActivity();
    updateScrollBottomPill();
    const el = scrollRef.current;
    if (el && needsEarlier(windowStart, el.scrollTop, el.clientHeight, el.scrollHeight)) revealEarlier();
  };

  // Another conversation was opened: remember where its window starts, so messages that arrive at
  // the end do not move it
  useLayoutEffect(() => {
    if (messageWindow.convId !== activeConversationId) {
      setMessageWindow({ convId: activeConversationId, start: windowStart });
    }
  }, [activeConversationId, messageWindow.convId, windowStart]);

  // The older messages are built a few at a time while the app is idle, so scrolling up does not
  // reach a part that is not built yet. It waits while the reader scrolls or an answer is written.
  useEffect(() => {
    if (windowStart <= 0 || isStreaming) return;
    let timer = 0;
    let idle = 0;
    const schedule = () => {
      timer = window.setTimeout(() => {
        const run = () => {
          const scrolledRecently = performance.now() - lastScrollAtRef.current < 300;
          // A built piece changes windowStart, which schedules the next one; when nothing was
          // built (scrolling, or the last piece is still being placed) try again shortly
          if (scrolledRecently || !revealEarlier(BACKGROUND_STEP)) schedule();
        };
        if ('requestIdleCallback' in window) idle = window.requestIdleCallback(run, { timeout: 1500 });
        else run();
      }, 180);
    };
    schedule();
    return () => {
      window.clearTimeout(timer);
      if (idle && 'cancelIdleCallback' in window) window.cancelIdleCallback(idle);
    };
    // Every change of windowStart (a piece was built) schedules the next piece
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowStart, activeConversationId, isStreaming]);

  // After older messages were built above, put the first message the reader saw back where it was;
  // and keep adding while what is built does not fill the screen
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const anchor = revealAnchorRef.current;
    revealAnchorRef.current = null;
    if (anchor) {
      const node = el.querySelector<HTMLElement>(`[data-msg-id="${anchor.id}"]`);
      if (node) {
        const drift = node.offsetTop - el.scrollTop - anchor.offset;
        if (Math.abs(drift) > 0.5) el.scrollTop += drift;
      }
    }
    if (needsMoreToFill(windowStart, el.clientHeight, el.scrollHeight)) revealEarlier();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowStart, messages.length]);

  const scrollToBottom = (smooth = true) => {
    const el = scrollRef.current;
    if (!el) return;
    setShowScrollBottom(false);
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  };

  // Never auto-drag the viewport down while an AI answer is streaming!
  // Only scroll once when a new user question is added (so the question + start of the answer stay right in view),
  // or when switching to a different conversation from History.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const userCount = messages.filter((m) => m.role === 'user').length;
    const switchedConv = activeConversationId !== lastConvIdRef.current;

    if (switchedConv) {
      const isRoutingReassign =
        Boolean(activeConversationId) && routingNotice?.conversationId === activeConversationId;
      lastConvIdRef.current = activeConversationId;
      lastTurnCountRef.current = userCount;
      lastNudgedAssistantIdRef.current = null;
      pendingNewTurnScrollRef.current = false;
      userTouchedScrollRef.current = false;

      if (isRoutingReassign) {
        // Post-completion Smart Topic Routing moved this just-answered Q&A into its new topic folder:
        // preserve the exact answer-reading position (purple prompt near top, answer filling screen)
        // instead of resetting back up to the screenshot!
        pendingRoutingAlignRef.current = true;
        const alignToAnswer = () => {
          const box = scrollRef.current;
          if (!box) return;
          const aNodes = box.querySelectorAll<HTMLElement>('[data-msg-role="assistant"]');
          const lastA = aNodes[aNodes.length - 1];
          if (lastA) {
            const targetTop = Math.max(0, lastA.offsetTop - 140);
            box.scrollTo({ top: targetTop, behavior: 'auto' });
          }
          updateScrollBottomPill();
        };
        window.requestAnimationFrame(alignToAnswer);
        window.setTimeout(() => {
          if (pendingRoutingAlignRef.current) {
            alignToAnswer();
            pendingRoutingAlignRef.current = false;
          }
        }, 120);
        return;
      }

      pendingRoutingAlignRef.current = false;
      // When opening a chat from History, scroll gently to the start of the latest question/answer
      const userNodes = el.querySelectorAll<HTMLElement>('[data-msg-role="user"]');
      const lastUserNode = userNodes[userNodes.length - 1];
      if (lastUserNode) {
        el.scrollTo({ top: Math.max(0, lastUserNode.offsetTop - 12), behavior: 'auto' });
      }
      updateScrollBottomPill();
      return;
    }

    if (userCount > lastTurnCountRef.current) {
      lastTurnCountRef.current = userCount;
      lastNudgedAssistantIdRef.current = null;
      pendingNewTurnScrollRef.current = true;
      userTouchedScrollRef.current = false;
      // Scroll past the captured screenshot AND prompt pill so both prompt and "Thinking..." are visible right away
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

    // As the AI answer begins growing, glide gently ONLY until the purple prompt sits neatly near the top
    // (`lastAssistantNode.offsetTop - 140`), giving ~70% of the screen to the start of the answer —
    // then lock and NEVER drag the viewport down further!
    if (
      streamingMessageId &&
      lastNudgedAssistantIdRef.current !== streamingMessageId &&
      !userTouchedScrollRef.current
    ) {
      const liveMsg = messages.find((m) => m.id === streamingMessageId);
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
            lastNudgedAssistantIdRef.current = streamingMessageId;
          }
        }
      }
    }

    updateScrollBottomPill();
  }, [messages, activeConversationId, streamingMessageId, routingNotice]);

  useEffect(() => {
    const focusComposer = () => {
      if (!document.hasFocus()) {
        tauriApi.activateMainPanelForInput(true).catch(() => {});
      }
      textareaRef.current?.focus();
    };
    if (focusInputTrigger === 0) {
      // Initial mount: focus composer right away so user can type immediately
      const t0 = window.setTimeout(focusComposer, 80);
      return () => window.clearTimeout(t0);
    }
    const raf = window.requestAnimationFrame(focusComposer);
    const t1 = window.setTimeout(focusComposer, 70);
    const t2 = window.setTimeout(focusComposer, 170);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [focusInputTrigger]);

  // A quick-action capture was sent: drop the unsent draft ("Custom question" keeps it)
  useEffect(() => {
    if (composerResetSignal === 0) return;
    setInput('');
    setPendingTextFiles([]);
  }, [composerResetSignal]);

  // Auto-grow composer textarea smoothly up to 5 lines; keep strictly 1 line (32px) when empty
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    if (!input) {
      ta.style.height = '32px';
      return;
    }
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(132, Math.max(32, ta.scrollHeight))}px`;
  }, [input]);

  const handleCopyMessage = (msgId: string, content: string) => {
    void copyTextToClipboard(content).then((ok) => {
      if (ok) {
        setCopiedMsgId(msgId);
        setTimeout(() => {
          setCopiedMsgId((prev) => (prev === msgId ? null : prev));
        }, 1700);
      }
    });
  };

  const ingestFiles = async (files: FileList | File[]) => {
    onUserActivity();
    const list = Array.from(files);
    for (const file of list) {
      if (file.type.startsWith('image/') || file.type === 'application/pdf') {
        const dataUrl = await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => resolve('');
          reader.readAsDataURL(file);
        });
        const base64 = dataUrl.split(',')[1];
        if (base64) {
          addPendingScreenshot({
            mimeType: file.type || 'application/octet-stream',
            dataBase64: base64,
            width: 0,
            height: 0,
          });
        }
      } else if (isTextLikeFile(file) || file.size < 256 * 1024) {
        try {
          const text = await file.text();
          const sample = text.slice(0, 1000);
          const nullBytes = (sample.match(/\0/g) || []).length;
          if (nullBytes === 0) {
            setPendingTextFiles((prev) => [
              ...prev,
              {
                id: crypto.randomUUID(),
                name: file.name,
                content: text.slice(0, 80000),
                size: file.size,
              },
            ]);
          } else {
            const dataUrl = await new Promise<string>((resolve) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result || ''));
              reader.readAsDataURL(file);
            });
            const base64 = dataUrl.split(',')[1];
            if (base64) {
              addPendingScreenshot({
                mimeType: file.type || 'application/octet-stream',
                dataBase64: base64,
                width: 0,
                height: 0,
              });
            }
          }
        } catch {
          // ignore unreadable file
        }
      } else if (file.size <= 15 * 1024 * 1024) {
        const dataUrl = await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.readAsDataURL(file);
        });
        const base64 = dataUrl.split(',')[1];
        if (base64) {
          addPendingScreenshot({
            mimeType: file.type || 'application/octet-stream',
            dataBase64: base64,
            width: 0,
            height: 0,
          });
        }
      }
    }
    setTimeout(() => textareaRef.current?.focus(), 40);
  };

  const isExternalFileDrag = (e: React.DragEvent) => {
    if (internalDragRef.current) return false;
    const types = Array.from(e.dataTransfer?.types ?? []);
    return types.includes('Files');
  };

  const handleDragStart = () => {
    internalDragRef.current = true;
    dragDepthRef.current = 0;
    setIsDraggingOver(false);
  };

  const handleDragEnd = () => {
    internalDragRef.current = false;
    dragDepthRef.current = 0;
    setIsDraggingOver(false);
  };

  const handleDragEnter = (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDraggingOver(true);
    onUserActivity();
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDraggingOver(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    const wasInternal = internalDragRef.current;
    internalDragRef.current = false;
    dragDepthRef.current = 0;
    setIsDraggingOver(false);

    if (wasInternal) return;
    const dt = e.dataTransfer;
    if (!dt) return;

    if (dt.files && dt.files.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      onUserActivity();
      await ingestFiles(dt.files);
      return;
    }

    const droppedText = dt.getData('text/plain') || dt.getData('text/uri-list');
    if (droppedText && droppedText.trim()) {
      e.preventDefault();
      e.stopPropagation();
      onUserActivity();
      setInput((prev) => (prev ? `${prev}\n${droppedText.trim()}` : droppedText.trim()));
      setTimeout(() => textareaRef.current?.focus(), 40);
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = input.trim();
    if (!text && pendingAttachments.length === 0 && pendingTextFiles.length === 0) return;

    let combinedPrompt = text;
    if (pendingTextFiles.length > 0) {
      const fileBlocks = pendingTextFiles
        .map((f) => {
          const ext = f.name.split('.').pop()?.toLowerCase() || '';
          return `\n\n📎 **${f.name}**\n\`\`\`${ext}\n${f.content}\n\`\`\``;
        })
        .join('');
      combinedPrompt =
        (text || (isHe ? 'נתח והסבר את הקובץ המצורף:' : 'Analyze and explain the attached file:')) +
        fileBlocks;
    }

    setInput('');
    setPendingTextFiles([]);
    onUserActivity();
    await sendMessage(combinedPrompt);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    onUserActivity();
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handlePaste = async (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      await ingestFiles(files);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      await ingestFiles(e.target.files);
    }
    e.target.value = '';
  };

  const activeConversation = conversations.find((c) => c.id === activeConversationId) ?? null;
  const lastMessage = messages[messages.length - 1];
  const showFollowUpChips =
    settings.showFollowUpChips !== false &&
    !isStreaming &&
    lastMessage &&
    lastMessage.role === 'assistant' &&
    lastMessage.content.trim().length > 0;

  return (
    <div
      dir={t.dir}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onWheel={handleWheelZoom}
      className="relative flex min-h-0 flex-1 flex-col"
    >
      {/* Universal Drag & Drop Overlay */}
      {isDraggingOver && (
        <div className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-surface/92 p-6 text-center backdrop-blur-sm animate-pop-in">
          <div className="mb-2.5 flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-soft text-accent">
            <Upload className="h-6 w-6" />
          </div>
          <div className="text-sm font-semibold text-ink">
            {isHe ? 'שחרר כאן כדי לצרף לצ׳אט' : 'Drop anything here to attach'}
          </div>
          <p className="mt-1 text-[11px] text-ink-secondary">
            {isHe
              ? 'תמונות, PDF, קבצי קוד, מסמכי טקסט או טקסט מסומן'
              : 'Images, PDFs, code files, text documents, or highlighted text'}
          </p>
        </div>
      )}

      {/* Sleek Top Chat Sub-Bar: Active Topic/Title + Compact Font Size Control */}
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-black/[0.06] bg-transparent px-3.5 text-[11px] dark:border-white/[0.06]">
        <div className="flex min-w-0 items-center gap-1.5 text-ink-secondary">
          {activeConversation ? (
            <>
              <span className="shrink-0 rounded-md bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent">
                {activeConversation.topic}
              </span>
              <span className="truncate font-medium text-ink">{activeConversation.title}</span>
            </>
          ) : (
            <span className="text-ink-muted">{isHe ? 'שיחה חדשה' : 'New chat'}</span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {modelSupportsThinking(settings.activeProvider, settings.activeModel) && (
            <div ref={thinkingMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setThinkingMenuOpen((v) => !v)}
                className={`inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[10.5px] font-medium transition ${
                  settings.thinkingLevel !== 'auto'
                    ? 'border-violet-400/45 bg-violet-500/15 text-violet-400 hover:bg-violet-500/25'
                    : 'border-black/10 bg-surface-elevated text-ink-secondary hover:border-accent/50 hover:text-ink dark:border-white/10'
                }`}
                title={isHe ? 'רמת חשיבה של המודל' : 'Model thinking effort'}
              >
                <Brain className="h-3 w-3 shrink-0" />
                <span>
                  {settings.thinkingLevel === 'auto'
                    ? isHe ? 'אוטו' : 'Auto'
                    : settings.thinkingLevel === 'low'
                      ? isHe ? 'נמוך' : 'Low'
                      : settings.thinkingLevel === 'medium'
                        ? isHe ? 'בינוני' : 'Medium'
                        : settings.thinkingLevel === 'high'
                          ? isHe ? 'גבוה' : 'High'
                          : isHe ? 'גבוה מאוד' : 'Very high'}
                </span>
              </button>

              {thinkingMenuOpen && (
                <div
                  className={`absolute end-0 top-7 z-40 w-36 overflow-hidden rounded-xl border border-black/15 p-1 shadow-xl dark:border-white/15 animate-pop-in ${
                    settings.uiStyle === 'classic'
                      ? 'bg-[#f8fafc] dark:bg-[#161923]'
                      : 'bg-[#f8fafc]/95 backdrop-blur-xl dark:bg-[#121624]/95'
                  }`}
                >
                  <div className="px-2 py-1 text-[10px] font-semibold text-ink-muted">
                    {isHe ? 'רמת חשיבה' : 'Thinking Effort'}
                  </div>
                  {(
                    [
                      { id: 'auto', he: 'אוטומטי', en: 'Auto' },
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
                        onClick={() => {
                          updateSettings({ thinkingLevel: opt.id });
                          setThinkingMenuOpen(false);
                        }}
                        className={`flex w-full items-center justify-between rounded-lg px-2 py-1 text-start text-[11px] transition ${
                          active
                            ? 'bg-accent font-medium text-white'
                            : 'text-ink hover:bg-black/5 dark:hover:bg-white/10'
                        }`}
                      >
                        <span>{isHe ? opt.he : opt.en}</span>
                        {active && <Check className="h-3 w-3 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div
            dir="ltr"
            className="flex shrink-0 items-center gap-0.5 rounded-full border border-black/10 bg-surface-elevated px-1 py-0.5 dark:border-white/10"
          >
          <button
            type="button"
            disabled={settings.chatFontSize <= 11}
            onClick={() => adjustFontSize(settings.chatFontSize - 1)}
            className="flex h-5 w-5 items-center justify-center rounded-full text-xs font-medium text-ink-secondary transition hover:bg-black/5 hover:text-ink disabled:opacity-35 dark:hover:bg-white/10"
            title={isHe ? 'הקטן פונט' : 'Decrease font size'}
          >
            -
          </button>
          <button
            type="button"
            onClick={() => adjustFontSize(13)}
            className={`flex h-5 min-w-[20px] items-center justify-center rounded-full px-1 text-[11px] font-semibold transition ${
              zoomToast !== null
                ? 'font-mono text-accent'
                : 'text-ink-secondary hover:text-ink'
            }`}
            title={isHe ? 'אפס לגודל ברירת מחדל (13)' : 'Reset to default (13)'}
          >
            {zoomToast !== null ? zoomToast : 'A'}
          </button>
          <button
            type="button"
            disabled={settings.chatFontSize >= 18}
            onClick={() => adjustFontSize(settings.chatFontSize + 1)}
            className="flex h-5 w-5 items-center justify-center rounded-full text-xs font-medium text-ink-secondary transition hover:bg-black/5 hover:text-ink disabled:opacity-35 dark:hover:bg-white/10"
            title={isHe ? 'הגדל פונט' : 'Increase font size'}
          >
            +
          </button>
        </div>
        </div>
      </div>

      {/* Smart Topic Auto-Routing Banner */}
      {routingNotice && (
        <div className="flex items-center justify-between gap-2 border-b border-accent/20 bg-accent-soft px-3 py-1.5 text-xs text-ink">
          <div className="flex min-w-0 items-center gap-1.5">
            <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-accent" />
            <span className="truncate">
              {routingNotice.action === 'append' ? t.chat.routedAppend : t.chat.routedCreate}{' '}
              <strong className="font-semibold">{routingNotice.topic}</strong> —{' '}
              {routingNotice.title}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {routingNotice.action === 'append' && (
              <button
                type="button"
                onClick={moveRoutedMessagesToNewChat}
                className="rounded-md bg-accent px-2 py-0.5 text-[11px] font-medium text-white transition hover:bg-accent-hover"
              >
                {t.chat.moveToNewChat}
              </button>
            )}
            <button
              type="button"
              onClick={dismissRoutingNotice}
              className="rounded p-0.5 text-ink-secondary hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Automatic Model Fallback Notice */}
      {fallbackNotice && (
        <div className="border-b border-amber-500/20 bg-amber-500/10 px-3 py-1 text-[11px] text-amber-300">
          {fallbackNotice}
        </div>
      )}

      {/* Pen Text-Select Mode Indicator Pill (activated by long-pressing with stylus) */}
      <PenCopyBubble position={copyBubble} isHe={isHe} onDone={hideCopyBubble} />
      {penSelectMode && (
        // Floats over the chat: taking up space would shift the text away from under the pen
        <div className="relative z-20 h-0 shrink-0">
          <div className="absolute inset-x-0 top-0 flex items-center justify-between gap-2 border-b border-indigo-400/40 bg-[#23264f]/95 px-3 py-1.5 text-[11px] text-indigo-100">
            <span>
              {isHe
                ? 'מצב סימון טקסט בעט פעיל — סמן טקסט להעתקה'
                : 'Pen text-select mode active — drag to highlight text'}
            </span>
            <button
              type="button"
              onClick={exitPenSelectMode}
              className="rounded-md bg-indigo-500 px-2 py-0.5 text-[10.5px] font-medium text-white transition hover:bg-indigo-600"
            >
              {isHe ? 'חזור לגלילה' : 'Back to scroll'}
            </button>
          </div>
        </div>
      )}

      {/* Messages Stream */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onWheel={() => {
          userTouchedScrollRef.current = true;
        }}
        onTouchStart={() => {
          userTouchedScrollRef.current = true;
        }}
        {...penHandlers}
        className={`relative flex-1 space-y-4 overflow-y-auto px-3.5 py-3.5 ${
          penLockNoSelect ? 'pen-no-select' : ''
        }`}
      >
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-4 text-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-soft text-accent shadow-inner">
              <Sparkles className="h-6 w-6" />
            </div>
            <h2 className="text-sm font-semibold text-ink">{t.chat.readyTitle}</h2>
            <p className="mt-1.5 max-w-xs text-xs leading-relaxed text-ink-secondary">
              {t.chat.readyDescPrefix}{' '}
              <kbd dir="ltr" className="rounded bg-surface-subtle px-1.5 py-0.5 font-mono text-[11px]">
                {formatAccelerator(settings.hotkey)}
              </kbd>{' '}
              {t.chat.readyDescSuffix}
            </p>
            <button
              type="button"
              onClick={() => tauriApi.startRegionCapture()}
              className="mt-4 inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2 text-xs font-medium text-white shadow-lg shadow-accent/25 transition hover:bg-accent-hover"
            >
              <Camera className="h-4 w-4" />
              <span>{t.chat.captureBtn}</span>
            </button>
            <p className="mt-3 text-[11px] text-ink-muted">
              {isHe
                ? 'אפשר גם לגרור לכאן תמונות, PDF, קוד או טקסט'
                : 'You can also drag & drop images, PDFs, code, or text here'}
            </p>
          </div>
        ) : (
          <>
            {windowStart > 0 && (
              <button
                type="button"
                onClick={() => revealEarlier()}
                className="mx-auto block rounded-full border border-black/10 px-3 py-1 text-[11px] text-ink-muted transition hover:bg-black/[0.04] dark:border-white/12 dark:hover:bg-white/[0.06]"
              >
                {isHe ? `הודעות קודמות (${windowStart})` : `Earlier messages (${windowStart})`}
              </button>
            )}
            {messages.slice(windowStart).map((msg) => {
            const isUser = msg.role === 'user';
            const isThisStreaming = isStreaming && msg.id === streamingMessageId;
            const isCopied = copiedMsgId === msg.id;
            const timeLabel = new Date(msg.createdAt).toLocaleTimeString(
              isHe ? 'he-IL' : 'en-US',
              { hour: '2-digit', minute: '2-digit' }
            );

            return (
              <div
                key={msg.id}
                data-msg-id={msg.id}
                data-msg-role={msg.role}
                // Messages off screen skip layout and painting until the reader gets near them
                className={`group flex flex-col [content-visibility:auto] [contain-intrinsic-size:auto_420px] ${isUser ? 'items-start' : 'items-end'}`}
              >
                {isUser ? (
                  <div className="max-w-[92%] space-y-2">
                    {/* Framed Slide Preview Card (clean glass frame matching premium overlay aesthetic) */}
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {msg.attachments.map((att) => {
                          if (!att.mimeType.startsWith('image/')) {
                            return (
                              <div
                                key={att.id}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-black/10 bg-black/[0.04] px-2.5 py-1.5 text-[11px] text-ink dark:border-white/12 dark:bg-white/[0.05]"
                              >
                                <FileText className="h-3.5 w-3.5 shrink-0 text-accent" />
                                <span dir="ltr">{att.mimeType}</span>
                              </div>
                            );
                          }
                          const src = `data:${att.mimeType};base64,${att.dataBase64}`;
                          const isAttCopied = copiedAttId === att.id;
                          return (
                            <div
                              key={att.id}
                              className="group/img overflow-hidden rounded-2xl border border-black/10 bg-black/[0.03] p-1.5 text-start shadow-md transition hover:border-indigo-400/50 dark:border-white/[0.12] dark:bg-white/[0.04]"
                            >
                              <div className="relative overflow-hidden rounded-xl bg-white/95">
                                <button
                                  type="button"
                                  onClick={() => setLightboxImage(src)}
                                  className="block"
                                  title={t.chat.zoomHint}
                                >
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
                                  className="max-h-40 max-w-[280px] object-contain transition duration-200 group-hover/img:scale-[1.015]"
                                />
                                </button>
                                <div
                                  dir="ltr"
                                  className="absolute bottom-1.5 left-1.5 flex items-center gap-0.5 rounded-lg border border-white/15 bg-black/70 p-0.5 text-white shadow-md backdrop-blur-md"
                                >
                                  <button
                                    type="button"
                                    onClick={async (e) => {
                                      e.stopPropagation();
                                      if (await copyImageDataUrlToClipboard(src)) {
                                        setCopiedAttId(att.id);
                                        window.setTimeout(
                                          () => setCopiedAttId((p) => (p === att.id ? null : p)),
                                          1600
                                        );
                                      }
                                    }}
                                    className="flex h-6 w-6 items-center justify-center rounded-md transition hover:bg-white/20"
                                    title={isHe ? 'העתק תמונה' : 'Copy image'}
                                  >
                                    {isAttCopied ? (
                                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                                    ) : (
                                      <Copy className="h-3.5 w-3.5" />
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      const ext = att.mimeType.includes('jpeg') ? 'jpg' : 'png';
                                      void saveImageDataUrl(src, `sunsync-capture.${ext}`);
                                    }}
                                    className="flex h-6 w-6 items-center justify-center rounded-md transition hover:bg-white/20"
                                    title={isHe ? 'שמור תמונה בשם…' : 'Save image as…'}
                                  >
                                    <Download className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      tauriApi
                                        .openImageViewer({
                                          src,
                                          title: isHe ? 'תמונה מוצמדת' : 'Pinned Image',
                                          theme: settings.theme,
                                          dock: settings.panelDock,
                                        })
                                        .catch(() => {});
                                    }}
                                    className="flex h-6 w-6 items-center justify-center rounded-md transition hover:bg-white/20"
                                    title={isHe ? 'פתח בחלונית צפה ליד הצ׳אט' : 'Pop out beside chat'}
                                  >
                                    <PictureInPicture2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </div>
                              <div className="mt-1 px-1 text-[10px] text-ink-muted">
                                {isHe ? 'נלכד מהמסך · לחץ להגדלה' : 'Captured from screen · click to zoom'}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* User Text Pill */}
                    {msg.content && (
                      <div className="inline-block rounded-2xl rounded-ss-sm bg-gradient-to-br from-indigo-500 to-violet-600 px-3.5 py-2 text-white shadow-md shadow-indigo-500/20">
                        <p
                          dir="auto"
                          className="studylens-user-text select-text whitespace-pre-wrap"
                        >
                          {msg.content}
                        </p>
                      </div>
                    )}
                  </div>
                ) : (
                  /* Assistant message: Cardless editorial glass vs Classic elevated bubble card */
                  <div
                    className={
                      settings.uiStyle === 'classic'
                        ? 'w-full rounded-2xl rounded-se-sm border border-black/8 bg-[#f8fafc] px-3.5 py-2.5 text-ink shadow-sm dark:border-white/[0.08] dark:bg-[#161923]'
                        : 'w-full px-0.5 py-1 text-ink'
                    }
                  >
                    {msg.content ? (
                      <MarkdownRenderer
                        content={msg.content}
                        streaming={msg.id === streamingMessageId}
                      />
                    ) : isThisStreaming ? (
                      <div className="flex items-center gap-2 py-1 text-xs text-ink-secondary">
                        <span className="inline-flex gap-1">
                          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent [animation-delay:-0.25s]" />
                          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent [animation-delay:-0.12s]" />
                          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent" />
                        </span>
                        <span>{t.chat.thinking}</span>
                        <button
                          type="button"
                          onClick={stopStreaming}
                          className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-black/10 bg-black/[0.04] text-ink-muted transition hover:border-rose-400/50 hover:bg-rose-500/15 hover:text-rose-400 dark:border-white/10 dark:bg-white/[0.06]"
                          title={isHe ? 'בטל חשיבה' : 'Cancel thinking'}
                          aria-label={isHe ? 'בטל חשיבה' : 'Cancel thinking'}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ) : (
                      <div className="py-1 text-xs italic text-ink-muted">
                        {isHe ? 'בוטל' : 'Cancelled'}
                      </div>
                    )}

                    {isThisStreaming && msg.content && (
                      <span className="mt-1 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-accent align-middle" />
                    )}

                    {/* Clickable Available Model Switcher right inside Chat whenever an error occurs */}
                    {!isThisStreaming && msg.content.startsWith('⚠️') && (() => {
                      const suggestions: Array<{
                        providerId: import('@shared/types').ProviderId;
                        modelId: string;
                        label: string;
                        verified: boolean;
                      }> = [];
                      const seenKey = new Set<string>();
                      for (const pid of configuredProviders) {
                        const verified = verifiedModels[pid] ?? [];
                        // Subscription CLIs: a quota hit must never hide the models you pay for
                        const unavail = new Set(PROVIDER_CATALOG[pid].cli ? [] : (unavailableModels[pid] ?? []));
                        const all = getEffectiveModels(pid, dynamicModels);
                        // Put verified working models first, then non-blocked fallback models
                        for (const mid of verified) {
                          const k = `${pid}:${mid}`;
                          if (seenKey.has(k)) continue;
                          seenKey.add(k);
                          const label = all.find((m) => m.id === mid)?.label ?? mid;
                          suggestions.push({ providerId: pid, modelId: mid, label, verified: true });
                        }
                        for (const m of all) {
                          if (unavail.has(m.id)) continue;
                          const k = `${pid}:${m.id}`;
                          if (seenKey.has(k) || suggestions.length >= 6) continue;
                          seenKey.add(k);
                          suggestions.push({
                            providerId: pid,
                            modelId: m.id,
                            label: m.label,
                            verified: false,
                          });
                        }
                      }

                      return (
                        <div className="mt-2.5 rounded-xl border border-indigo-400/25 bg-indigo-500/[0.08] p-2.5 text-[11px]">
                          <div className="mb-2 font-medium text-ink">
                            {suggestions.length > 0
                              ? isHe
                                ? 'מודלים זמינים שתוכל לעבור אליהם בלחיצה (וינסו מיד שוב):'
                                : 'Available models you can switch to in 1 click (auto-retries):'
                              : isHe
                                ? 'לא הוגדר מפתח API פעיל לספק הזה.'
                                : 'No active API key configured for this provider.'}
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {suggestions.map((item) => (
                              <button
                                key={`${item.providerId}:${item.modelId}`}
                                type="button"
                                disabled={isStreaming}
                                onClick={async () => {
                                  await setProviderAndModel(item.providerId, item.modelId);
                                  await regenerateResponse(msg.id);
                                }}
                                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition hover:scale-[1.02] disabled:opacity-40 ${
                                  item.verified
                                    ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                                    : 'border-indigo-400/35 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25'
                                }`}
                              >
                                {item.verified && <Check className="h-3 w-3 text-emerald-400" />}
                                <span>{item.label}</span>
                              </button>
                            ))}
                            <button
                              type="button"
                              onClick={() => openSettings('providers')}
                              className="inline-flex items-center gap-1 rounded-full border border-black/15 bg-surface px-2.5 py-1 text-[11px] font-medium text-ink-secondary transition hover:border-accent hover:text-ink dark:border-white/15"
                            >
                              <span>{isHe ? 'הגדרות ספקי AI...' : 'AI Provider Settings...'}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* Crisp Glass Pill Action Bar (Copy, Retry, Model Badge & Timestamp) */}
                {!isThisStreaming && msg.content && (
                  <div
                    className={`mt-1.5 flex items-center gap-1.5 text-[11px] text-ink-muted ${
                      isUser
                        ? 'px-1 opacity-0 transition group-hover:opacity-100'
                        : 'w-full justify-between border-b border-black/[0.06] pb-3 dark:border-white/[0.06]'
                    }`}
                  >
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleCopyMessage(msg.id, msg.content)}
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-black/10 bg-black/[0.03] px-2 py-1 text-ink-secondary transition hover:border-indigo-400/40 hover:bg-black/[0.06] hover:text-ink dark:border-white/[0.1] dark:bg-white/[0.04] dark:hover:bg-white/[0.09]"
                        title={isHe ? 'העתק הודעה' : 'Copy message'}
                      >
                        {isCopied ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                            <span className="text-emerald-400">{isHe ? 'הועתק' : 'Copied'}</span>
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
                          disabled={isStreaming}
                          onClick={() => regenerateResponse(msg.id)}
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-black/10 bg-black/[0.03] px-2 py-1 text-ink-secondary transition hover:border-indigo-400/40 hover:bg-black/[0.06] hover:text-ink disabled:opacity-40 dark:border-white/[0.1] dark:bg-white/[0.04] dark:hover:bg-white/[0.09]"
                          title={isHe ? 'צור תשובה מחדש (במודל הפעיל)' : 'Regenerate response'}
                        >
                          <RotateCw className="h-3.5 w-3.5" />
                          <span>{isHe ? 'חוזר' : 'Retry'}</span>
                        </button>
                      )}

                      {!isUser && messages[messages.length - 1]?.id === msg.id && (
                        <button
                          type="button"
                          disabled={isStreaming}
                          onClick={() =>
                            sendMessage(
                              isHe
                                ? 'המשך בדיוק מהנקודה שבה הפסקת, בלי לחזור על מה שכבר כתבת.'
                                : 'Continue right from where you stopped, without repeating what you already wrote.'
                            )
                          }
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-indigo-400/25 bg-indigo-500/[0.08] px-2 py-1 text-indigo-500 transition hover:border-indigo-400/50 hover:bg-indigo-500/15 disabled:opacity-40 dark:text-indigo-300"
                          title={isHe ? 'המשך את התשובה מהנקודה שבה הפסיקה' : 'Continue response'}
                        >
                          <Play className="h-3 w-3 fill-current" />
                          <span>{isHe ? 'המשך' : 'Continue'}</span>
                        </button>
                      )}
                    </div>

                    {!isUser && (
                      <div className="flex items-center gap-1.5 truncate text-[10px] opacity-70">
                        {msg.modelUsed && (
                          <span dir="ltr" className="truncate font-mono">
                            {msg.modelUsed}
                          </span>
                        )}
                        <span>·</span>
                        <span>{timeLabel}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
            })}
          </>
        )}

        {/* Follow-up Quick Action Chips */}
        {showFollowUpChips && (
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {settings.followUpChips.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => sendMessage(chip)}
                className="min-h-[30px] rounded-full border border-black/10 bg-surface-elevated px-2.5 py-1 text-[11.5px] text-ink-secondary transition hover:border-accent/60 hover:bg-accent-soft hover:text-ink dark:border-white/10"
              >
                {chip}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Floating Scroll-to-Bottom Pill when scrolled up */}
      {showScrollBottom && (
        <button
          type="button"
          onClick={() => scrollToBottom(true)}
          className="absolute bottom-[74px] left-1/2 z-20 inline-flex -translate-x-1/2 items-center gap-1 rounded-full border border-white/15 bg-surface-elevated/95 px-3 py-1 text-[11px] font-medium text-ink shadow-xl backdrop-blur-md transition hover:border-accent"
        >
          <ArrowDown className="h-3.5 w-3.5 text-accent" />
          <span>{isHe ? 'למטה' : 'Latest'}</span>
        </button>
      )}

      {/* Pending Attachments Strip (Images, PDFs, Text/Code Files) */}
      {(pendingAttachments.length > 0 || pendingTextFiles.length > 0) && (
        <div className="flex flex-wrap items-center gap-2 border-t border-black/10 bg-surface-elevated/70 px-3 py-2 dark:border-white/10">
          {pendingAttachments.map((att) => {
            const isImg = att.mimeType.startsWith('image/');
            const src = `data:${att.mimeType};base64,${att.dataBase64}`;
            return (
              <div key={att.id} className="relative">
                {isImg ? (
                  <img
                    src={src}
                    alt="Attachment"
                    onClick={() => setLightboxImage(src)}
                    className="h-12 w-16 cursor-pointer rounded-lg border border-white/15 object-cover"
                  />
                ) : (
                  <div className="flex h-10 items-center gap-1.5 rounded-lg border border-white/15 bg-surface px-2.5 text-[11px] text-ink">
                    <FileText className="h-3.5 w-3.5 text-accent" />
                    <span dir="ltr">{att.mimeType.split('/')[1]?.toUpperCase() || 'FILE'}</span>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => removePendingAttachment(att.id)}
                  className="absolute -end-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-rose-500 text-white shadow"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
          {pendingTextFiles.map((tf) => (
            <div
              key={tf.id}
              className="relative flex h-10 items-center gap-1.5 rounded-lg border border-accent/30 bg-accent-soft/60 px-2.5 text-[11px] text-ink"
            >
              <FileCode2 className="h-3.5 w-3.5 shrink-0 text-accent" />
              <span dir="ltr" className="max-w-[140px] truncate font-mono">
                {tf.name}
              </span>
              <button
                type="button"
                onClick={() =>
                  setPendingTextFiles((prev) => prev.filter((item) => item.id !== tf.id))
                }
                className="ms-1 rounded-full p-0.5 text-ink-secondary hover:bg-rose-500 hover:text-white"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Minimal Floating Glass Input Composer */}
      <form
        onSubmit={handleSubmit}
        className="shrink-0 border-t border-black/[0.06] bg-black/[0.015] p-2.5 dark:border-white/[0.07] dark:bg-white/[0.02]"
      >
        <div className="flex items-end gap-1 rounded-xl border border-black/12 bg-white/80 p-1.5 shadow-inner transition focus-within:border-indigo-400/60 focus-within:ring-2 focus-within:ring-indigo-500/20 dark:border-white/[0.12] dark:bg-white/[0.05]">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={handleFileUpload}
          />
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex h-8 w-7 items-center justify-center rounded-lg text-ink-secondary transition hover:bg-black/5 hover:text-ink dark:hover:bg-white/10"
              title={
                isHe ? 'צרף קובץ / תמונה (או גרור לכאן)' : 'Attach file / image (or drag & drop)'
              }
            >
              <Paperclip className="h-4 w-4" />
            </button>

            {!isMac && (
            <button
              type="button"
              onClick={handleStartVoiceTyping}
              className="flex h-8 w-7 items-center justify-center rounded-lg text-ink-secondary transition hover:bg-black/5 hover:text-accent dark:hover:bg-white/10"
              title={
                isHe
                  ? 'הקלדה קולית של Windows (Win + H)'
                  : 'Windows Voice Typing (Win + H)'
              }
            >
              <Mic className="h-4 w-4" />
            </button>
          )}

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleCycleKeyboardLang}
              className="flex h-8 w-7 items-center justify-center rounded-lg text-[11.5px] font-semibold tracking-tight text-ink-secondary transition hover:bg-black/5 hover:text-accent dark:hover:bg-white/10"
              title={
                isHe
                  ? `שפת מקלדת פעילה: ${kbLang.label} — לחץ להחלפת שפה`
                  : `Active keyboard language: ${kbLang.label} — click to switch`
              }
            >
              {kbLang.label}
            </button>
          </div>

          <textarea
            ref={textareaRef}
            dir={input ? 'auto' : t.dir}
            rows={1}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              onUserActivity();
            }}
            onKeyDown={(e) => {
              if (e.altKey || e.metaKey) {
                window.setTimeout(syncKeyboardLanguage, 90);
              }
              handleKeyDown(e);
            }}
            onPaste={handlePaste}
            onFocus={() => {
              setComposerFocused(true);
              onInputFocusChange(true);
              onUserActivity();
              syncKeyboardLanguage();
            }}
            onBlur={() => {
              setComposerFocused(false);
              onInputFocusChange(false);
            }}
            placeholder={t.chat.inputPlaceholder}
            className="max-h-32 min-h-[32px] min-w-0 flex-1 resize-none bg-transparent px-1 py-[5px] text-[13px] leading-[22px] text-ink placeholder:truncate placeholder:text-ink-muted focus:outline-none"
          />

          {isStreaming ? (
            <button
              type="button"
              onClick={stopStreaming}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-500 text-white transition hover:bg-rose-600"
              title={t.chat.stopBtn}
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={
                !input.trim() && pendingAttachments.length === 0 && pendingTextFiles.length === 0
              }
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent text-white transition hover:bg-accent-hover disabled:opacity-40"
              title={t.chat.sendBtn}
            >
              <ArrowUp className="h-4 w-4" />
            </button>
          )}
        </div>
      </form>
    </div>
  );
};
