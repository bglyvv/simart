import { cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from 'react';
import Input from './Input';
import Textarea from './Textarea';

export type FieldControlProps = {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
};

type FieldChildren = ReactNode | ((control: FieldControlProps) => ReactNode);

/** Things Field can wire up by itself when passed as its only child. */
function isControl(node: ReactNode): node is ReactElement<Record<string, unknown>> {
  if (!isValidElement(node)) return false;
  return node.type === 'input' || node.type === 'textarea' || node.type === 'select' || node.type === Input || node.type === Textarea;
}

/** Shared label + control + hint/error wrapper — DESIGN_SYSTEM.md §5 Inputs.
 *
 *  The hint or error is linked to the control with `aria-describedby`, and an
 *  error sets `aria-invalid`:
 *  - a single `<Input>`, `<Textarea>`, `<input>`, `<textarea>` or `<select>`
 *    child is wired automatically;
 *  - anything else (an input inside a wrapper with a show-password button):
 *    pass a function, `{(control) => <Input {...control} />}`.
 *
 *  Errors show under the field. Pass `alert` when the error appears after a
 *  submit, so screen readers announce it. */
export default function Field({
  label,
  hint,
  error,
  alert = false,
  className = '',
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  alert?: boolean;
  className?: string;
  children: FieldChildren;
}) {
  const baseId = useId();
  const messageId = `${baseId}-msg`;
  const control: FieldControlProps = {
    id: `${baseId}-control`,
    'aria-describedby': error || hint ? messageId : undefined,
    'aria-invalid': error ? true : undefined,
  };

  let content: ReactNode;
  if (typeof children === 'function') {
    content = children(control);
  } else if (isControl(children)) {
    const own = children.props as { id?: string; 'aria-describedby'?: string; 'aria-invalid'?: unknown };
    content = cloneElement(children, {
      // A caller's own id/description wins; ours is added alongside.
      id: own.id ?? control.id,
      'aria-describedby': [own['aria-describedby'], control['aria-describedby']].filter(Boolean).join(' ') || undefined,
      // Our error marks it invalid; otherwise the caller's own flag stays.
      'aria-invalid': control['aria-invalid'] ?? own['aria-invalid'],
    });
  } else {
    content = children;
  }

  return (
    <label className={`block ${className}`}>
      <span className="mb-1.5 block text-body-sm font-semibold text-text-700">{label}</span>
      {content}
      {error ? (
        <span id={messageId} role={alert ? 'alert' : undefined} className="mt-1.5 block text-body-sm font-medium text-error">
          {error}
        </span>
      ) : hint ? (
        <span id={messageId} className="mt-1.5 block text-caption text-text-500">
          {hint}
        </span>
      ) : null}
    </label>
  );
}
