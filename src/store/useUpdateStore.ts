import { create } from 'zustand';
import type { UpdateInfo, UpdateProgressPayload } from '@shared/types';
import { tauriApi } from '@/lib/tauri';

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'uptodate'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'error';

const SKIPPED_KEY = 'sunsync.skippedUpdate';
const LAST_CHECK_KEY = 'sunsync.lastUpdateCheck';
/** Automatic (start-up) checks run at most this often; the Settings button always checks. */
const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

interface UpdateStoreState {
  status: UpdateStatus;
  info: UpdateInfo | null;
  progress: { downloaded: number; total: number | null };
  error: string | null;
  /** The dialog is open (a manual check, or an automatic find the user has not dismissed yet). */
  dialogOpen: boolean;

  /** manual=true: always ask GitHub and always show the result. */
  check: (manual: boolean) => Promise<void>;
  install: () => Promise<void>;
  /** "Later": close the dialog, ask again on the next start. */
  dismiss: () => void;
  /** "Skip this version": do not offer this version again automatically. */
  skipVersion: () => void;
}

function readLS(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeLS(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // storage unavailable: harmless, we simply ask again next time
  }
}

export const useUpdateStore = create<UpdateStoreState>((set, get) => ({
  status: 'idle',
  info: null,
  progress: { downloaded: 0, total: null },
  error: null,
  dialogOpen: false,

  check: async (manual) => {
    const { status } = get();
    if (status === 'checking' || status === 'downloading' || status === 'installing') return;
    if (!manual) {
      const last = Number(readLS(LAST_CHECK_KEY) ?? 0);
      if (Date.now() - last < AUTO_CHECK_INTERVAL_MS) return;
    }
    set({ status: 'checking', error: null });
    try {
      const info = await tauriApi.updateCheck();
      writeLS(LAST_CHECK_KEY, String(Date.now()));
      if (!info) {
        set({ status: 'uptodate', info: null });
        return;
      }
      const skipped = readLS(SKIPPED_KEY) === info.version;
      set({
        status: 'available',
        info,
        dialogOpen: manual || !skipped,
      });
    } catch (e) {
      // An automatic check must never bother the user (offline, rate limit, no release yet)
      set({
        status: manual ? 'error' : 'idle',
        error: e instanceof Error ? e.message : String(e),
      });
    }
  },

  install: async () => {
    const { status, info } = get();
    if (!info || (status !== 'available' && status !== 'error')) return;
    set({ status: 'downloading', error: null, dialogOpen: true, progress: { downloaded: 0, total: null } });
    const unlisten = await tauriApi.listen<UpdateProgressPayload>('update-progress', (p) => {
      set((s) => ({
        status: p.phase === 'install' ? 'installing' : 'downloading',
        progress: { downloaded: p.downloaded || s.progress.downloaded, total: p.total ?? s.progress.total },
      }));
    });
    try {
      await tauriApi.updateInstall();
      // The app restarts itself; if we are still here, keep the "installing" state visible.
      set({ status: 'installing' });
    } catch (e) {
      set({ status: 'error', error: e instanceof Error ? e.message : String(e) });
    } finally {
      unlisten();
    }
  },

  dismiss: () => set({ dialogOpen: false }),

  skipVersion: () => {
    const { info } = get();
    if (info) writeLS(SKIPPED_KEY, info.version);
    set({ dialogOpen: false });
  },
}));
