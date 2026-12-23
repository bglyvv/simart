import { useId, useRef, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';
import copy from '../data/mail.json';
import type { MailAddress } from '../lib/mailService';
import { commitRecipients, edit, type RecipientField } from './composeStore';
import { displayName, fill, fullAddress, isEmail } from './format';

/** Addresses as chips. Enter, comma, semicolon, Tab or leaving the field turns
 *  the text into a chip; pasting a list makes several. */
export default function RecipientInput({
  field,
  list,
  refused,
  pending,
  disabled,
  trailing,
}: {
  field: RecipientField;
  list: MailAddress[];
  /** Turned down by the mail server at the last attempt; in lower case. */
  refused: string[];
  pending: string;
  disabled: boolean;
  trailing?: ReactNode;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  function remove(index: number) {
    edit((l) => ({ [field]: l[field].filter((_, i) => i !== index) }));
    inputRef.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    // Mid-composition Enter belongs to the keyboard's own suggestions.
    if (e.nativeEvent.isComposing) return;
    const send = e.key === 'Enter' && (e.metaKey || e.ctrlKey);
    if (!send && (e.key === 'Enter' || e.key === ',' || e.key === ';')) {
      e.preventDefault();
      commitRecipients(field);
    } else if (e.key === ' ' && isEmail(pending.trim())) {
      e.preventDefault();
      commitRecipients(field);
    } else if (e.key === 'Backspace' && !pending && list.length) {
      e.preventDefault();
      remove(list.length - 1);
    }
  }

  function onPaste(e: ClipboardEvent<HTMLInputElement>) {
    const pasted = e.clipboardData.getData('text');
    if (!/[,;\n\t<]/.test(pasted.trim())) return;
    e.preventDefault();
    commitRecipients(field, `${pending} ${pasted}`);
  }

  return (
    <div className="flex items-start gap-2 border-b border-border-soft px-4 py-1">
      <label htmlFor={id} className="shrink-0 pt-2 text-body-sm text-text-500">
        {copy.compose[field]}
      </label>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        {list.map((address, i) => {
          const valid = isEmail(address.email);
          const problem = !valid
            ? copy.compose.invalidRecipient
            : refused.includes(address.email.toLowerCase())
              ? copy.compose.refusedRecipient
              : null;
          return (
            <span
              key={`${address.email}-${i}`}
              title={fullAddress(address)}
              // The last one leaves room for the input, or a long address would
              // push it onto an empty line of its own.
              className={`inline-flex h-8 items-center rounded-full pl-3 text-body-sm ${
                i === list.length - 1 ? 'max-w-[calc(100%-2.25rem)]' : 'max-w-full'
              } ${problem ? 'bg-error-tint text-error' : 'bg-surface-alt text-text-900'}`}
            >
              <span className="min-w-0 truncate">{problem ? address.email : displayName(address)}</span>
              {problem && <span className="sr-only">, {problem}</span>}
              <button
                type="button"
                disabled={disabled}
                aria-label={fill(copy.compose.removeRecipient, { email: address.email })}
                onClick={() => remove(i)}
                className="focus-ring-inset ml-0.5 flex size-8 shrink-0 items-center justify-center rounded-full opacity-70 hover:opacity-100"
              >
                <X size={14} aria-hidden />
              </button>
            </span>
          );
        })}
        <input
          ref={inputRef}
          id={id}
          data-field={field}
          type="text"
          inputMode="email"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          disabled={disabled}
          placeholder={list.length ? '' : copy.compose.addressPlaceholder}
          value={pending}
          onChange={(e) => edit((l) => ({ pending: { ...l.pending, [field]: e.target.value } }))}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onBlur={() => commitRecipients(field)}
          className={`h-9 flex-1 ${list.length && !pending ? 'min-w-8' : 'min-w-32'} bg-transparent text-body-sm text-text-900 outline-none placeholder:text-text-400`}
        />
      </div>
      {trailing}
    </div>
  );
}
