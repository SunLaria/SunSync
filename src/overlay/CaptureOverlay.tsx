import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  FileText,
  Lightbulb,
  ListOrdered,
  MessageSquarePlus,
  Save,
  Sparkles,
  X,
} from 'lucide-react';
import {
  DEFAULT_QUICK_ACTIONS,
  DEFAULT_SETTINGS,
  type AppLanguage,
  type AppSettings,
  type CapturePreviewPayload,
  type CaptureSessionPayload,
  type CompanionStatus,
  type QuickActionItem,
} from '@shared/types';
import { STRINGS } from '@shared/i18n';
import { tauriApi } from '@/lib/tauri';

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const MENU_WIDTH = 248;
const EDGE_MARGIN = 14;

function getActionIcon(icon: QuickActionItem['icon']) {
  switch (icon) {
    case 'sparkles':
      return Sparkles;
    case 'list':
      return ListOrdered;
    case 'file':
      return FileText;
    case 'lightbulb':
      return Lightbulb;
    case 'message':
      return MessageSquarePlus;
  }
}

export const CaptureOverlay: React.FC = () => {
  const [session, setSession] = useState<CaptureSessionPayload | null>(null);
  const [language, setLanguage] = useState<AppLanguage>('he');
  const [quickActions, setQuickActions] = useState<QuickActionItem[]>(DEFAULT_QUICK_ACTIONS);
  const [defaultCaptureAction, setDefaultCaptureAction] = useState<string>('menu');
  const [companionStatus, setCompanionStatus] = useState<CompanionStatus | null>(null);
  const [openPcWhenCompanion, setOpenPcWhenCompanion] = useState<boolean>(true);

  const [dragging, setDragging] = useState(false);
  const [startPt, setStartPt] = useState<{ x: number; y: number } | null>(null);
  const [selection, setSelection] = useState<Rect | null>(null);
  const [releaseAnchor, setReleaseAnchor] = useState<{ x: number; y: number } | null>(null);
  const [menuVisible, setMenuVisible] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  // Monitor (by id) that currently hosts the instruction pill; follows the pointer across screens
  const [pillMonitorId, setPillMonitorId] = useState<number | null>(null);
  const pendingSelRef = useRef<Rect | null>(null);
  const rafRef = useRef<number | null>(null);
  // Prevents double-dispatch while letting forgiving onPointerDown fire immediately on loose stylus/pen taps
  const actionDispatchedRef = useRef(false);

  const loadRuntimePrefs = async () => {
    const [rawSettings, compStatus] = await Promise.all([
      tauriApi.dbGetSetting('app_settings_v1'),
      tauriApi.companionGetStatus(),
    ]);
    setCompanionStatus(compStatus);
    let behavior: AppSettings['companionPcBehavior'] = DEFAULT_SETTINGS.companionPcBehavior;
    if (rawSettings) {
      try {
        const parsed = JSON.parse(rawSettings) as Partial<AppSettings>;
        if (parsed.language) setLanguage(parsed.language);
        if (parsed.quickActions?.length) setQuickActions(parsed.quickActions);
        if (parsed.defaultCaptureAction) {
          setDefaultCaptureAction(parsed.defaultCaptureAction);
        } else {
          setDefaultCaptureAction('menu');
        }
        if (parsed.companionPcBehavior) behavior = parsed.companionPcBehavior;
      } catch {
        // ignore
      }
    }
    const companionConnected = compStatus.running && compStatus.connectedClients > 0;
    setOpenPcWhenCompanion(!companionConnected || behavior !== 'companion_only');
  };

  const clearOverlayState = () => {
    setSession(null);
    setSelection(null);
    setMenuVisible(false);
    setDragging(false);
    setStartPt(null);
    setReleaseAnchor(null);
  };

  // Guarantees WebView2 paints & swaps a 100% transparent frame into Windows DWM BEFORE SW_HIDE,
  // so the NEXT capture NEVER flashes a cached old frozen screenshot for a split second!
  const clearAndWaitTransparent = () =>
    new Promise<void>((resolve) => {
      clearOverlayState();
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => resolve());
      });
    });

  useEffect(() => {
    let active = true;
    const unlisteners: Array<() => void> = [];

    const bind = async () => {
      const u1 = await tauriApi.listen<CaptureSessionPayload>('capture-session-ready', (payload) => {
        if (!active) return;
        actionDispatchedRef.current = false;
        setSession(payload);
        setSelection(null);
        setMenuVisible(false);
        setDragging(false);
        setStartPt(null);
        setReleaseAnchor(null);
        loadRuntimePrefs();
      });
      const uPrev = await tauriApi.listen<CapturePreviewPayload>('capture-preview-ready', (p) => {
        if (!active) return;
        setSession((prev) =>
          prev && prev.sessionId === p.sessionId
            ? { ...prev, previewBase64: p.previewBase64, previewMime: p.previewMime }
            : prev
        );
      });
      const u2 = await tauriApi.listen<CompanionStatus>('companion-status-changed', (st) => {
        if (!active) return;
        setCompanionStatus(st);
      });
      const u3 = await tauriApi.listen('capture-session-cleared', () => {
        if (!active) return;
        clearOverlayState();
      });
      const u4 = await tauriApi.listen('capture-request-cancel', () => {
        if (!active) return;
        void handleCancel();
      });
      unlisteners.push(u1, uPrev, u2, u3, u4);
    };

    bind();
    return () => {
      active = false;
      unlisteners.forEach((fn) => fn());
    };
  }, []);

  const handleCancel = async () => {
    await clearAndWaitTransparent();
    tauriApi.cancelRegionCapture().catch(() => {});
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        void handleCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Mouse + Stylus/Pen unified Pointer Events
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // If clicking inside the floating menu, let buttons handle it
    if ((e.target as HTMLElement).closest('[data-quick-menu="true"]')) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    e.currentTarget.setPointerCapture(e.pointerId);

    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    setStartPt({ x, y });
    pendingSelRef.current = { x, y, w: 0, h: 0 };
    setSelection({ x, y, w: 0, h: 0 });
    setMenuVisible(false);
    setDragging(true);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging && session && session.bounds.width > 0 && session.monitors.length > 1) {
      // Cheap hit-test (state only changes when the pointer crosses to another monitor)
      const rectC = containerRef.current?.getBoundingClientRect();
      if (rectC) {
        const sx = session.bounds.width / rectC.width;
        const sy = session.bounds.height / rectC.height;
        const px = session.bounds.x + (e.clientX - rectC.left) * sx;
        const py = session.bounds.y + (e.clientY - rectC.top) * sy;
        const hit = session.monitors.find(
          (m) => px >= m.x && px < m.x + m.width && py >= m.y && py < m.y + m.height
        );
        if (hit && hit.id !== pillMonitorId) setPillMonitorId(hit.id);
      }
    }
    if (!dragging || !startPt) return;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;

    const currX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const currY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));

    // One state update per display frame (pointer events can arrive faster than the screen paints)
    pendingSelRef.current = {
      x: Math.min(startPt.x, currX),
      y: Math.min(startPt.y, currY),
      w: Math.abs(currX - startPt.x),
      h: Math.abs(currY - startPt.y),
    };
    if (rafRef.current === null) {
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        if (pendingSelRef.current) setSelection(pendingSelRef.current);
      });
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    // Flush the latest coalesced rectangle so the final selection is never one frame stale
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const finalSel = pendingSelRef.current ?? selection;
    pendingSelRef.current = null;

    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || !finalSel || finalSel.w < 14 || finalSel.h < 14) {
      setSelection(null);
      setMenuVisible(false);
      return;
    }
    setSelection(finalSel);

    if (defaultCaptureAction !== 'menu' && !e.shiftKey) {
      const matched = quickActions.find((qa) => qa.id === defaultCaptureAction);
      if (matched) {
        void handleActionClick(matched, finalSel);
        return;
      }
    }

    actionDispatchedRef.current = false;
    setReleaseAnchor({
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    });
    setMenuVisible(true);
  };

  // Compute smart clamped position for the Cursor-Anchored Floating Quick Menu
  // Clamps against BOTH the active monitor bounds AND the virtual screen edges!
  const menuPosition = useMemo(() => {
    if (!selection || !releaseAnchor || !containerRef.current) {
      return { left: 20, top: 20 };
    }
    const vw = containerRef.current.clientWidth;
    const vh = containerRef.current.clientHeight;

    // Determine bounding box of the monitor containing the cursor release point
    let clampMinX = EDGE_MARGIN;
    let clampMinY = EDGE_MARGIN;
    let clampMaxX = vw - EDGE_MARGIN;
    let clampMaxY = vh - EDGE_MARGIN;

    if (session && session.monitors.length > 0 && session.bounds.width > 0 && session.bounds.height > 0) {
      const scaleX = vw / session.bounds.width;
      const scaleY = vh / session.bounds.height;
      for (const mon of session.monitors) {
        const mx = (mon.x - session.bounds.x) * scaleX;
        const my = (mon.y - session.bounds.y) * scaleY;
        const mw = mon.width * scaleX;
        const mh = mon.height * scaleY;
        if (
          releaseAnchor.x >= mx &&
          releaseAnchor.x <= mx + mw &&
          releaseAnchor.y >= my &&
          releaseAnchor.y <= my + mh
        ) {
          clampMinX = mx + EDGE_MARGIN;
          clampMinY = my + EDGE_MARGIN;
          clampMaxX = mx + mw - EDGE_MARGIN;
          clampMaxY = my + mh - EDGE_MARGIN;
          break;
        }
      }
    }

    // Prefer right side of the selection near release corner; flip left if not enough space
    let left = releaseAnchor.x + 14;
    if (left + MENU_WIDTH > clampMaxX) {
      left = Math.max(clampMinX, selection.x - MENU_WIDTH - 14);
    }
    left = Math.max(clampMinX, Math.min(clampMaxX - MENU_WIDTH, left));

    const estHeight = Math.min(490, 148 + quickActions.length * 48);
    let top = releaseAnchor.y - 24;
    if (top + estHeight > clampMaxY) {
      top = clampMaxY - estHeight;
    }
    top = Math.max(clampMinY, top);

    return { left, top };
  }, [quickActions.length, releaseAnchor, selection, session]);

  const buildNormalizedRegion = (activeSel: Rect) => {
    const vw = containerRef.current?.clientWidth || 1;
    const vh = containerRef.current?.clientHeight || 1;
    return {
      x: activeSel.x / vw,
      y: activeSel.y / vh,
      width: activeSel.w / vw,
      height: activeSel.h / vh,
    };
  };

  const triggerMenuPointerDown = (e: React.PointerEvent, actionFn: () => void) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (actionDispatchedRef.current) return;
    actionDispatchedRef.current = true;
    actionFn();
  };

  const handleCopyImage = async () => {
    if (!selection || !containerRef.current) return;
    const normalizedRegion = buildNormalizedRegion(selection);
    await clearAndWaitTransparent();
    try {
      await tauriApi.copyRegionToClipboard(normalizedRegion);
    } catch (err) {
      console.error('Copy region image failed:', err);
      tauriApi.cancelRegionCapture().catch(() => {});
    }
  };

  const handleSaveImage = async () => {
    if (!selection || !containerRef.current) return;
    const normalizedRegion = buildNormalizedRegion(selection);
    await clearAndWaitTransparent();
    try {
      await tauriApi.saveRegionToFile(normalizedRegion);
    } catch (err) {
      console.error('Save region image failed:', err);
      tauriApi.cancelRegionCapture().catch(() => {});
    }
  };

  const handleActionClick = async (action: QuickActionItem, explicitSelection?: Rect) => {
    const activeSel = explicitSelection ?? selection;
    if (!activeSel || !containerRef.current) return;
    const normalizedRegion = buildNormalizedRegion(activeSel);

    const companionConnected = Boolean(
      companionStatus?.running && companionStatus.connectedClients > 0
    );
    const shouldOpenPc = action.isCustom
      ? true
      : !companionConnected
        ? true
        : openPcWhenCompanion;

    await clearAndWaitTransparent();
    try {
      await tauriApi.completeRegionCapture({
        region: normalizedRegion,
        prompt: action.isCustom ? null : action.prompt,
        actionLabel: action.label,
        customMode: Boolean(action.isCustom),
        openPcPanel: shouldOpenPc,
      });
    } catch (err) {
      console.error('Region capture completion failed:', err);
      tauriApi.cancelRegionCapture().catch(() => {});
    }
  };

  if (!session) {
    return <div className="h-screen w-screen bg-transparent" />;
  }

  const t = STRINGS[language];
  const ov = t.overlay;
  const isFrozen = Boolean(session?.frozen);
  const activeAutoAction =
    defaultCaptureAction !== 'menu'
      ? quickActions.find((qa) => qa.id === defaultCaptureAction) ?? null
      : null;
  // Center the instruction pill on one monitor (pointer's monitor, else primary) instead of the
  // middle of the whole multi-monitor canvas, which can land off-center on a single screen.
  const cursorMon = session.cursor
    ? session.monitors.find(
        (m) =>
          session.cursor![0] >= m.x &&
          session.cursor![0] < m.x + m.width &&
          session.cursor![1] >= m.y &&
          session.cursor![1] < m.y + m.height
      )
    : undefined;
  const pillMon =
    session.monitors.find((m) => m.id === pillMonitorId) ??
    cursorMon ??
    session.monitors.find((m) => m.isPrimary) ??
    session.monitors[0];
  const pillStyle: React.CSSProperties =
    pillMon && session.bounds.width > 0 && session.bounds.height > 0
      ? {
          left: `${((pillMon.x + pillMon.width / 2 - session.bounds.x) / session.bounds.width) * 100}%`,
          top: `calc(${((pillMon.y - session.bounds.y) / session.bounds.height) * 100}% + 20px)`,
        }
      : { left: '50%', top: '20px' };
  const previewUrl =
    session?.previewBase64 && session?.previewMime
      ? `data:${session.previewMime};base64,${session.previewBase64}`
      : null;

  return (
    <div
      ref={containerRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      style={{ touchAction: 'none' }}
      className={`relative h-screen w-screen cursor-crosshair overflow-hidden select-none ${
        isFrozen && previewUrl ? 'bg-black/50' : 'bg-transparent'
      }`}
    >
      {/* Frozen virtual-screen backdrop (omitted in Live Screen mode so video keeps running!) */}
      {previewUrl && (
        <img
          src={previewUrl}
          alt="Frozen screen"
          draggable={false}
          className="pointer-events-none absolute inset-0 h-full w-full object-fill"
        />
      )}

      {/* Subtle translucent scrim when no selection yet */}
      {!selection && (
        <div
          className={`pointer-events-none absolute inset-0 ${
            isFrozen ? 'bg-slate-950/45' : 'bg-slate-950/20'
          }`}
        />
      )}

      {/* Top instruction pill */}
      {!menuVisible && (
        <div
          dir={t.dir}
          style={pillStyle}
          className="pointer-events-none fixed z-20 flex -translate-x-1/2 flex-wrap items-center justify-center gap-1.5 rounded-full border border-white/15 bg-slate-950/85 px-4 py-2 text-xs font-medium text-slate-100 shadow-2xl backdrop-blur-md"
        >
          <span>{ov.dragHint}</span>
          {activeAutoAction && (
            <span className="rounded-full bg-indigo-500/25 px-2 py-0.5 text-[11px] font-semibold text-indigo-200 ring-1 ring-indigo-400/40">
              {language === 'he'
                ? `שחרור = ${activeAutoAction.label} (Shift לתפריט)`
                : `Release = ${activeAutoAction.label} (Shift for menu)`}
            </span>
          )}
          <span className="opacity-75">
            <kbd dir="ltr" className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[11px]">
              Esc
            </kbd>{' '}
            {ov.escCancel}
          </span>
        </div>
      )}

      {/* Capture-mode dimming around the selection. Four plain panels instead of a giant
          box-shadow: same look, but cheap to repaint while the rectangle is dragged. */}
      {selection && selection.w > 2 && selection.h > 2 && (
        <>
          {(() => {
            const dim = isFrozen ? 'rgba(8, 10, 16, 0.56)' : 'rgba(8, 10, 16, 0.28)';
            const bottomY = selection.y + selection.h;
            const rightX = selection.x + selection.w;
            const panel = 'pointer-events-none absolute z-10';
            return (
              <>
                <div className={panel} style={{ left: 0, top: 0, right: 0, height: selection.y, background: dim }} />
                <div className={panel} style={{ left: 0, top: bottomY, right: 0, bottom: 0, background: dim }} />
                <div className={panel} style={{ left: 0, top: selection.y, width: selection.x, height: selection.h, background: dim }} />
                <div className={panel} style={{ left: rightX, top: selection.y, right: 0, height: selection.h, background: dim }} />
              </>
            );
          })()}
          <div
            style={{
              left: selection.x,
              top: selection.y,
              width: selection.w,
              height: selection.h,
            }}
            className="pointer-events-none absolute z-10 rounded-md border-2 border-indigo-400 ring-2 ring-indigo-500/40"
          >
            {/* Selection dimensions badge */}
            <div
              dir="ltr"
              className="absolute -top-7 left-0 rounded-md bg-indigo-600 px-2 py-0.5 font-mono text-[11px] font-medium text-white shadow"
            >
              {Math.round(selection.w)} × {Math.round(selection.h)}
            </div>
          </div>
        </>
      )}

      {/* Cursor-Anchored Floating Quick Action Menu (Ultra-forgiving Pen/Touch/Mouse taps) */}
      {menuVisible && selection && (
        <div
          data-quick-menu="true"
          dir={t.dir}
          style={{
            left: menuPosition.left,
            top: menuPosition.top,
            width: MENU_WIDTH,
            touchAction: 'none',
          }}
          className="absolute z-30 overflow-hidden rounded-2xl border border-white/15 bg-[#121520]/95 p-2 text-slate-100 shadow-[0_24px_60px_rgba(0,0,0,0.65)] backdrop-blur-xl animate-pop-in"
        >
          <div className="mb-1.5 flex items-center justify-between px-2 py-1">
            <span className="text-[11px] font-semibold text-indigo-300">{ov.menuTitle}</span>
            <button
              type="button"
              onPointerDown={(e) => triggerMenuPointerDown(e, () => void handleCancel())}
              onClick={() => {
                if (!actionDispatchedRef.current) {
                  actionDispatchedRef.current = true;
                  void handleCancel();
                }
              }}
              className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-white/10 hover:text-white"
              title="Esc"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* First Row: Instant Copy Image & Save Image (no AI / no chat pop-up) */}
          <div className="mb-2 grid grid-cols-2 gap-1.5 border-b border-white/10 pb-2">
            <button
              type="button"
              style={{ touchAction: 'none' }}
              onPointerDown={(e) => triggerMenuPointerDown(e, () => void handleCopyImage())}
              onClick={() => {
                if (!actionDispatchedRef.current) {
                  actionDispatchedRef.current = true;
                  void handleCopyImage();
                }
              }}
              className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-emerald-400/25 bg-emerald-500/12 px-2.5 py-2 text-[12.5px] font-medium text-emerald-200 transition hover:bg-emerald-500/25 hover:text-white"
            >
              <Copy className="h-3.5 w-3.5 shrink-0" />
              <span>{language === 'he' ? 'העתק' : 'Copy'}</span>
            </button>
            <button
              type="button"
              style={{ touchAction: 'none' }}
              onPointerDown={(e) => triggerMenuPointerDown(e, () => void handleSaveImage())}
              onClick={() => {
                if (!actionDispatchedRef.current) {
                  actionDispatchedRef.current = true;
                  void handleSaveImage();
                }
              }}
              className="flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-sky-400/25 bg-sky-500/12 px-2.5 py-2 text-[12.5px] font-medium text-sky-200 transition hover:bg-sky-500/25 hover:text-white"
            >
              <Save className="h-3.5 w-3.5 shrink-0" />
              <span>{language === 'he' ? 'שמור' : 'Save'}</span>
            </button>
          </div>

          <div className="max-h-[340px] space-y-1 overflow-y-auto" style={{ touchAction: 'none' }}>
            {quickActions.map((action) => {
              const Icon = getActionIcon(action.icon);
              return (
                <button
                  key={action.id}
                  type="button"
                  style={{ touchAction: 'none' }}
                  onPointerDown={(e) =>
                    triggerMenuPointerDown(e, () => void handleActionClick(action))
                  }
                  onClick={() => {
                    if (!actionDispatchedRef.current) {
                      actionDispatchedRef.current = true;
                      void handleActionClick(action);
                    }
                  }}
                  className={`flex min-h-[44px] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-start text-[13px] font-medium transition ${
                    action.isCustom
                      ? 'border border-indigo-400/30 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25'
                      : 'bg-white/[0.04] text-slate-100 hover:bg-indigo-500 hover:text-white'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{action.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
