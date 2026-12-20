/** Desktop OS detection for UI labels and Windows-only features (pen helper, Win+H voice typing). */
export const isMac: boolean =
  typeof navigator !== 'undefined' &&
  /Mac/i.test(navigator.platform || navigator.userAgent || '') &&
  !(navigator.maxTouchPoints > 1);

/** Human-readable label for an accelerator such as `CommandOrControl+Shift+Backquote`. */
export function formatAccelerator(accelerator: string): string {
  const mod = isMac ? '⌘' : 'Ctrl';
  return accelerator
    .split('+')
    .map((p) => p.trim())
    .map((p) => {
      if (p === 'CommandOrControl' || p === 'CmdOrCtrl') return mod;
      if (p === 'Control') return isMac ? '⌃' : 'Ctrl';
      if (p === 'Alt') return isMac ? '⌥' : 'Alt';
      if (p === 'Shift') return isMac ? '⇧' : 'Shift';
      if (p === 'Backquote') return '`';
      if (p === 'Backslash') return '\\';
      return p;
    })
    .join(isMac ? ' ' : ' + ');
}
