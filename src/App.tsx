import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getDirection, STRINGS } from '@shared/i18n';
import { usePenWindowDrag } from '@shared/usePenWindowDrag';
import type { CompanionStatus, QuickActionCaptureEvent } from '@shared/types';
import { tauriApi } from '@/lib/tauri';
import { useAppStore } from '@/store/useAppStore';
import { ChatView } from './components/ChatView';
import { Header } from './components/Header';
import { HistoryDrawer } from './components/HistoryDrawer';
import { ImageLightbox } from './components/ImageLightbox';
import { OnboardingWizard } from './components/OnboardingWizard';
import { SettingsModal } from './components/SettingsModal';
import { UpdateDialog } from './components/UpdateDialog';
import { useUpdateStore } from '@/store/useUpdateStore';

export const App: React.FC = () => {
  const {
    initialized,
    loadFailed,
    init,
    settings,
    isPinned,
    isStreaming,
    historyOpen,
    settingsOpen,
    lightboxImage,
    setLightboxImage,
  } = useAppStore();

  // Quiet start-up check for a newer release (can be switched off in Settings -> General)
  useEffect(() => {
    if (!initialized || !settings.onboardingCompleted || !settings.autoCheckUpdates) return;
    const id = window.setTimeout(() => void useUpdateStore.getState().check(false), 8000);
    return () => window.clearTimeout(id);
  }, [initialized, settings.onboardingCompleted, settings.autoCheckUpdates]);

  const [animState, setAnimState] = useState<'hidden' | 'opening' | 'idle' | 'closing'>('opening');
  const animStateRef = useRef(animState);
  animStateRef.current = animState;

  const [pointerInside, setPointerInside] = useState(false);
  const [inputFocused, setInputFocused] = useState(false);
  const viewerHoverRef = useRef(false);
  const nativeDialogRef = useRef(false);
  const lastActivityRef = useRef<number>(Date.now());
  const panelVisibleRef = useRef<boolean>(true);
  const closeTimerRef = useRef<number | null>(null);

  const markActivity = useCallback(() => {
    lastActivityRef.current = Date.now();
  }, []);

  const cancelPendingClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  // Clear the CSS animation transform once open finishes so native Win32 resizing is silky smooth
  useEffect(() => {
    if (animState !== 'opening') return;
    const t = window.setTimeout(() => setAnimState('idle'), 130);
    return () => window.clearTimeout(t);
  }, [animState]);

  // Zero-flicker close:
  // 1. Animate smoothly to opacity 0 (145ms).
  // 2. Lock into `'hidden'` (opacity-0) — NEVER reset back to `'idle'` before hiding!
  // 3. Wait a moment so WebView2 paints & swaps the transparent frame to DWM before Win32 SW_HIDE,
  //    guaranteeing the next open NEVER flashes a stale opaque frame before animating in!
  const triggerAnimatedClose = useCallback(() => {
    if (!panelVisibleRef.current || animStateRef.current === 'closing') return;
    setAnimState('closing');
    // The pinned image viewer plays the same exit animation at the same moment
    tauriApi.emit('panel-closing').catch(() => {});
    cancelPendingClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      panelVisibleRef.current = false;
      lastActivityRef.current = Date.now();
      setAnimState('hidden');
      // A timer, not requestAnimationFrame: WebView2 stops delivering frames to a covered or
      // throttled window, which left the panel "open" but invisible until a restart
      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null;
        if (!panelVisibleRef.current) {
          tauriApi.hideMainPanel().catch(() => {});
        }
      }, 40);
    }, 115);
  }, [cancelPendingClose]);

  useEffect(() => {
    init();
  }, [init]);

  // Register global Tauri backend event listeners ONCE for the entire app lifetime.
  // Always reads fresh store actions via `useAppStore.getState()` so events are NEVER missed!
  useEffect(() => {
    let active = true;
    const unlisteners: Array<() => void> = [];

    const setup = async () => {
      const u1 = await tauriApi.listen('panel-animate-open', () => {
        if (!active) return;
        cancelPendingClose();
        const wasHidden =
          !panelVisibleRef.current ||
          animStateRef.current === 'hidden' ||
          animStateRef.current === 'closing';
        panelVisibleRef.current = true;
        if (wasHidden) {
          setAnimState('opening');
        }
        markActivity();
        const st = useAppStore.getState();
        if (st.settings.onboardingCompleted && !st.settingsOpen && !st.historyOpen) {
          st.requestInputFocus();
        }
      });
      const u1b = await tauriApi.listen('panel-hidden', () => {
        if (!active) return;
        cancelPendingClose();
        panelVisibleRef.current = false;
        setAnimState('hidden');
      });
      const u2 = await tauriApi.listen('panel-request-close', () => {
        if (!active) return;
        // The window is on screen but we think it is hidden: the user wants to see it
        if (!panelVisibleRef.current) {
          tauriApi.showMainPanel(true).catch(() => {});
          return;
        }
        triggerAnimatedClose();
      });
      const u3 = await tauriApi.listen('hotkey-capture-triggered', () => {
        if (!active) return;
        cancelPendingClose();
        panelVisibleRef.current = false;
        setAnimState('hidden');
        tauriApi.startRegionCapture().catch(console.error);
      });
      const u4 = await tauriApi.listen('tray-capture-full', () => {
        if (!active) return;
        cancelPendingClose();
        panelVisibleRef.current = false;
        setAnimState('hidden');
        const openPc = useAppStore.getState().shouldOpenPcPanelNow();
        tauriApi.captureFullVirtualScreen(openPc).catch(console.error);
      });
      const u5 = await tauriApi.listen<QuickActionCaptureEvent>('capture-completed', (evt) => {
        if (!active) return;
        cancelPendingClose();
        if (evt.openPcPanel || evt.customMode) {
          panelVisibleRef.current = true;
        }
        markActivity();
        useAppStore.getState().handleCaptureCompleted(evt).catch(console.error);
      });
      const u6 = await tauriApi.listen('open-settings', () => {
        if (!active) return;
        useAppStore.getState().openSettings('providers');
      });
      const u7 = await tauriApi.listen<CompanionStatus>('companion-status-changed', (status) => {
        if (!active) return;
        useAppStore.getState().setCompanionStatus(status);
      });
      const u8 = await tauriApi.listen<{ conversationId: string; prompt: string }>(
        'companion-followup-request',
        ({ conversationId, prompt }) => {
          if (!active) return;
          const st = useAppStore.getState();
          if (st.shouldOpenPcPanelNow()) {
            tauriApi.showMainPanel(false).catch(() => {});
          }
          st.sendMessage(prompt, { targetConversationId: conversationId }).catch(console.error);
        }
      );
      const u9 = await tauriApi.listen<{ conversationId: string; messageId: string }>(
        'companion-regenerate-request',
        async ({ conversationId, messageId }) => {
          if (!active) return;
          const st = useAppStore.getState();
          if (st.activeConversationId !== conversationId) {
            await st.selectConversation(conversationId);
          }
          useAppStore.getState().regenerateResponse(messageId).catch(console.error);
        }
      );
      const u10 = await tauriApi.listen('app-shortcut-launched', () => {
        if (!active) return;
        const st = useAppStore.getState();
        if (!st.isStreaming) {
          st.startNewConversation();
        }
      });
      const u11 = await tauriApi.listen('companion-stop-request', () => {
        if (!active) return;
        useAppStore.getState().stopStreaming();
      });

      const u14 = await tauriApi.listen<boolean>('companion-pc-display-request', (openOnPc) => {
        if (!active) return;
        useAppStore
          .getState()
          .updateSettings({ companionPcBehavior: openOnPc ? 'both' : 'companion_only' })
          .catch(console.error);
      });

      const u12 = await tauriApi.listen<boolean>('viewer-pointer', (inside) => {
        viewerHoverRef.current = inside;
        markActivity();
      });
      const u13 = await tauriApi.listen<boolean>('native-dialog', (open) => {
        nativeDialogRef.current = open;
        markActivity();
      });

      unlisteners.push(u12, u13, u14, u1, u1b, u2, u3, u4, u5, u6, u7, u8, u9, u10, u11);
    };

    setup();
    return () => {
      active = false;
      cancelPendingClose();
      unlisteners.forEach((fn) => fn());
    };
  }, [cancelPendingClose, markActivity, triggerAnimatedClose]);

  // Esc hides panel when no sub-modal is open
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !lightboxImage && !settingsOpen && !historyOpen) {
        triggerAnimatedClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [historyOpen, lightboxImage, settingsOpen, triggerAnimatedClose]);

  // When floating in non-activating fullscreen overlay mode over YouTube/Zoom,
  // only activate keyboard focus if the user explicitly clicks into an input/textarea to type!
  useEffect(() => {
    const onPointerDownCapture = (e: PointerEvent) => {
      tauriApi.raisePanel().catch(() => {});
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) {
        tauriApi.activateMainPanelForInput().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', onPointerDownCapture, true);
    return () => window.removeEventListener('pointerdown', onPointerDownCapture, true);
  }, []);

  // Smart Auto-Hide Timer:
  // ONLY runs while the panel is actually visible — never schedules stale hides in background!
  useEffect(() => {
    if (!settings.autoHideEnabled) return;
    const interval = window.setInterval(() => {
      if (
        !panelVisibleRef.current ||
        viewerHoverRef.current ||
        nativeDialogRef.current ||
        isPinned ||
        pointerInside ||
        inputFocused ||
        isStreaming ||
        historyOpen ||
        settingsOpen ||
        Boolean(lightboxImage) ||
        !settings.onboardingCompleted
      ) {
        lastActivityRef.current = Date.now();
        return;
      }

      const elapsedSec = (Date.now() - lastActivityRef.current) / 1000;
      if (elapsedSec >= settings.autoHideSeconds) {
        triggerAnimatedClose();
      }
    }, 500);

    return () => window.clearInterval(interval);
  }, [
    historyOpen,
    inputFocused,
    isPinned,
    isStreaming,
    lightboxImage,
    pointerInside,
    settings.autoHideEnabled,
    settings.autoHideSeconds,
    settings.onboardingCompleted,
    settingsOpen,
    triggerAnimatedClose,
  ]);

  usePenWindowDrag(tauriApi.startMoveWindow);

  const beginResize =
    (dir: 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw') =>
    (e: React.PointerEvent) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      e.stopPropagation();
      markActivity();
      tauriApi.startResizeWindow(dir).catch(() => {});
    };

  const animClass =
    animState === 'hidden'
      ? 'opacity-0 -translate-y-2.5 scale-[0.985] pointer-events-none'
      : animState === 'closing'
        ? 'animate-panel-out pointer-events-none will-change-transform'
        : animState === 'opening'
          ? 'animate-panel-in will-change-transform'
          : '';

  const dir = getDirection(settings.language);
  const t = STRINGS[settings.language];

  return (
    <div dir={dir} className="relative h-full w-full overflow-hidden">
      <div
        onPointerEnter={() => {
          setPointerInside(true);
          markActivity();
        }}
        onPointerLeave={() => {
          setPointerInside(false);
          markActivity();
        }}
        onPointerMove={markActivity}
        className={`${
          settings.uiStyle === 'classic'
            ? 'bg-[#ffffff] dark:bg-[#0f1117] shadow-xl'
            : 'sunsync-glass-shell'
        } relative flex h-full w-full flex-col overflow-hidden rounded-[16px] border border-black/15 text-ink dark:border-white/[0.14] ${animClass}`}
      >
        <Header onClosePanel={triggerAnimatedClose} />

        <div className={settingsOpen ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
          {!initialized ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-xs text-ink-muted">
              {loadFailed ? (
                <>
                  <span>
                    {settings.language === 'he'
                      ? 'טעינת הנתונים נכשלה. שום דבר לא נמחק — נסה שוב.'
                      : 'Could not load your data. Nothing was deleted — try again.'}
                  </span>
                  <button
                    type="button"
                    onClick={() => init()}
                    className="rounded-lg bg-accent px-3 py-1.5 font-semibold text-white"
                  >
                    {settings.language === 'he' ? 'טען שוב' : 'Reload'}
                  </button>
                </>
              ) : (
                t.loading
              )}
            </div>
          ) : !settings.onboardingCompleted ? (
            <OnboardingWizard />
          ) : (
            <ChatView onUserActivity={markActivity} onInputFocusChange={setInputFocused} />
          )}
        </div>

        <HistoryDrawer />
        <SettingsModal />
        <UpdateDialog />
        <ImageLightbox src={lightboxImage} onClose={() => setLightboxImage(null)} />
      </div>

      {/* Physical 8-directional Win32 resize handles (strictly physical LTR coordinates) */}
      <div dir="ltr" className="pointer-events-none fixed inset-0 z-[60]">
        {/* Edges */}
        <div
          onPointerDown={beginResize('n')}
          className="pointer-events-auto absolute left-3 right-3 top-0 h-[5px] cursor-ns-resize"
        />
        <div
          onPointerDown={beginResize('s')}
          className="pointer-events-auto absolute bottom-0 left-3 right-3 h-[6px] cursor-ns-resize"
        />
        <div
          onPointerDown={beginResize('w')}
          className="pointer-events-auto absolute bottom-3 left-0 top-3 w-[6px] cursor-ew-resize"
        />
        <div
          onPointerDown={beginResize('e')}
          className="pointer-events-auto absolute bottom-3 right-0 top-3 w-[6px] cursor-ew-resize"
        />
        {/* Corners */}
        <div
          onPointerDown={beginResize('nw')}
          className="pointer-events-auto absolute left-0 top-0 h-3.5 w-3.5 cursor-nwse-resize"
        />
        <div
          onPointerDown={beginResize('ne')}
          className="pointer-events-auto absolute right-0 top-0 h-3.5 w-3.5 cursor-nesw-resize"
        />
        <div
          onPointerDown={beginResize('sw')}
          className="pointer-events-auto absolute bottom-0 left-0 h-3.5 w-3.5 cursor-nesw-resize"
        />
        <div
          onPointerDown={beginResize('se')}
          className="pointer-events-auto absolute bottom-0 right-0 h-3.5 w-3.5 cursor-nwse-resize"
        />
      </div>
    </div>
  );
};
