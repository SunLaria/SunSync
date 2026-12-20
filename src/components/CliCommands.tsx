import { useState } from 'react';
import { Check, Copy } from 'lucide-react';

/** Compact list of shell commands, each with a one-click copy button. */
export function CliCommands({
  steps,
  isHe,
}: {
  steps: Array<{ label: string; cmd: string }>;
  isHe: boolean;
}) {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(cmd);
      setTimeout(() => setCopied((c) => (c === cmd ? null : c)), 1500);
    } catch {
      /* clipboard unavailable: the command is still selectable */
    }
  };
  return (
    <div className="space-y-1">
      {steps.map((st) => (
        <div key={st.cmd} className="flex items-center gap-1.5">
          <span className="w-12 shrink-0 text-[10px] text-ink-muted">{st.label}</span>
          <code
            dir="ltr"
            className="min-w-0 flex-1 select-all truncate rounded-md bg-surface-subtle px-2 py-1 text-[10.5px] text-ink"
          >
            {st.cmd}
          </code>
          <button
            type="button"
            onClick={() => void copy(st.cmd)}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-black/10 px-1.5 py-1 text-[10px] text-ink-secondary hover:border-accent/50 hover:text-ink dark:border-white/10"
            title={isHe ? 'העתק' : 'Copy'}
          >
            {copied === st.cmd ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            <span>{copied === st.cmd ? (isHe ? 'הועתק' : 'Copied') : isHe ? 'העתק' : 'Copy'}</span>
          </button>
        </div>
      ))}
    </div>
  );
}
