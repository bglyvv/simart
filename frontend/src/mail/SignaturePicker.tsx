import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Signature } from 'lucide-react';
import copy from '../data/mail.json';
import { letterSignature, setSignature, type Letter } from './composeStore';
import { loadSignatures, useSignatures } from './signatureStore';
import type { SignatureChoice } from '../lib/mailService';

const text = copy.signatures;
const CHOICES: SignatureChoice[] = ['personal', 'shared', 'none'];

/** The letter's «İmza» button: which signature this one letter has. */
export default function SignaturePicker({ letter, disabled, onManage }: { letter: Letter; disabled: boolean; onManage: () => void }) {
  const data = useSignatures((s) => s.data);
  const loading = useSignatures((s) => s.loading);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const now = letterSignature(letter);
  const visible = open && !disabled;

  useEffect(() => {
    if (!visible) return;
    const root = rootRef.current;
    (root?.querySelector<HTMLElement>('[aria-checked="true"]') ?? root?.querySelector<HTMLElement>('[role^="menuitem"]'))?.focus();
    const outside = (e: PointerEvent) => {
      if (!root?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [visible]);

  function close() {
    setOpen(false);
    buttonRef.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (!visible) return;
    if (e.key === 'Escape') {
      // Only the menu, not the letter under it.
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === 'Tab') return setOpen(false);
    const items = [...(rootRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === 'ArrowDown' ? (at + 1) % items.length
      : e.key === 'ArrowUp' ? (at - 1 + items.length) % items.length
      : e.key === 'Home' ? 0
      : e.key === 'End' ? items.length - 1
      : -1;
    if (next < 0) return;
    e.preventDefault();
    items[next]?.focus();
  }

  const item = 'focus-ring-inset flex min-h-11 w-full items-center gap-2.5 rounded-sm px-3 py-1.5 text-left text-body-sm';

  return (
    <div ref={rootRef} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={visible}
        title={text.pick}
        onClick={() => setOpen((v) => !v)}
        className="press focus-ring-inset flex h-10 items-center gap-2 rounded-sm px-2.5 text-body-sm font-medium text-text-700 hover:bg-surface-alt hover:text-text-900 disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:h-11"
      >
        <Signature size={18} aria-hidden />
        {text.button}
      </button>
      {visible && (
        <div
          role="menu"
          aria-label={text.pick}
          className="absolute bottom-full right-0 z-10 lg:right-auto lg:left-0 mb-2 w-64 rounded-md border border-border bg-surface p-1.5 shadow-float"
        >
          {now === 'edited' && <p className="px-3 py-2 text-caption text-text-700">{text.edited}</p>}
          {data ? (
            CHOICES.map((choice) => {
              const empty = choice !== 'none' && !data[choice];
              const off = empty || now === 'edited';
              return (
                <button
                  key={choice}
                  type="button"
                  role="menuitemradio"
                  tabIndex={-1}
                  aria-checked={now === choice}
                  // Still reachable by keyboard, so the reason can be read.
                  aria-disabled={off || undefined}
                  onClick={() => {
                    if (off) return;
                    setSignature(choice);
                    close();
                  }}
                  className={`${item} ${off ? 'cursor-not-allowed text-text-500' : 'text-text-900 hover:bg-surface-alt'}`}
                >
                  <span className="min-w-0 flex-1">
                    {text.choices[choice]}
                    {empty && <span className="block text-caption">{text.emptyHint}</span>}
                  </span>
                  {now === choice && <Check size={16} aria-hidden className="shrink-0 text-primary" />}
                </button>
              );
            })
          ) : (
            <>
              <p role="status" className="px-3 py-2 text-caption text-text-700">
                {loading ? text.loading : text.notLoaded}
              </p>
              {!loading && (
                <button type="button" role="menuitem" tabIndex={-1} onClick={() => void loadSignatures()} className={`${item} text-text-900 hover:bg-surface-alt`}>
                  {text.retry}
                </button>
              )}
            </>
          )}
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              close();
              onManage();
            }}
            className={`${item} mt-1 border-t border-border-soft font-medium text-primary hover:bg-surface-alt`}
          >
            {text.manage}
          </button>
        </div>
      )}
    </div>
  );
}
