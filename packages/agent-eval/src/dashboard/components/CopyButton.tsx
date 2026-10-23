'use client';

import type { CSSProperties } from 'react';
import { useEffect, useRef, useState } from 'react';

/** How long the transient "Copied" / fallback label stays up. */
const FEEDBACK_MS = 1500;

type Feedback = 'copied' | 'fallback' | null;

/** Quiet inline button matching the page's other controls. */
const btnStyle: CSSProperties = {
  backgroundColor: 'transparent',
  border: '1px solid #334155',
  borderRadius: '0.375rem',
  padding: '0.1rem 0.5rem',
  fontSize: '0.7rem',
  fontFamily: 'inherit',
  lineHeight: 1.4,
  cursor: 'pointer',
};

/** Feedback tints the label so the outcome reads at a glance. */
const feedbackColor: Record<Exclude<Feedback, null>, string> = {
  copied: '#22c55e',
  fallback: '#fbbf24',
};

/**
 * Copies `value` to the clipboard and reports the outcome in its own label.
 *
 * `navigator.clipboard` is absent outside a secure context (plain http on a
 * non-localhost host) and rejects when the write is denied. Failing silently is
 * worse than having no button — the user just presses it again — so on failure
 * this selects `value` in the page and says so briefly; Ctrl/Cmd+C then works.
 *
 * `label` names what is being copied ("output", "case id"), which is what makes
 * the button meaningful to a screen reader instead of a second "Copy".
 */
export function CopyButton({ value, label }: { value: string; label: string }) {
  const [feedback, setFeedback] = useState<Feedback>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const flash = (next: Exclude<Feedback, null>) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setFeedback(next);
    timerRef.current = setTimeout(() => setFeedback(null), FEEDBACK_MS);
  };

  /**
   * Select the text somewhere on the page so the manual Ctrl/Cmd+C fallback has
   * something to act on. A throwaway textarea beats reaching for the source <pre>:
   * it does not depend on this component knowing how the text is rendered.
   */
  const selectFallback = (): boolean => {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '0';
    area.style.left = '-9999px';
    document.body.appendChild(area);
    const selection = window.getSelection();
    let selected = false;
    try {
      area.select();
      selected = area.selectionStart !== area.selectionEnd;
      if (!selected && selection) {
        // Some browsers ignore select() on a readonly textarea; fall back to a Range.
        const range = document.createRange();
        range.selectNodeContents(area);
        selection.removeAllRanges();
        selection.addRange(range);
        selected = true;
      }
    } catch {
      selected = false;
    }
    // Leave it selected but invisible: removing it now would clear the selection.
    setTimeout(() => area.remove(), 0);
    return selected;
  };

  async function copy() {
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (clipboard?.writeText) {
      try {
        await clipboard.writeText(value);
        flash('copied');
        return;
      } catch {
        // Denied, or not a secure context — fall through to the selection path.
      }
    }
    selectFallback();
    flash('fallback');
  }

  return (
    <button
      type="button"
      onClick={(e) => {
        // The test-case row's own onClick toggles expansion, and the Output box's
        // <summary> toggles its <details>. Copying must not disturb either, so
        // stop propagation and suppress the default activation behaviour.
        e.stopPropagation();
        e.preventDefault();
        void copy();
      }}
      aria-label={`Copy ${label}`}
      title={`Copy ${label}`}
      style={{
        ...btnStyle,
        color: feedback ? feedbackColor[feedback] : '#94a3b8',
        borderColor: feedback ? feedbackColor[feedback] : '#334155',
      }}
    >
      {feedback === 'copied' ? 'Copied' : feedback === 'fallback' ? 'Press Ctrl+C' : 'Copy'}
    </button>
  );
}