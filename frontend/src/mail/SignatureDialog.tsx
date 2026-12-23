import { useEffect, useId, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import Button from '../components/ui/Button';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import ErrorState from '../components/ui/ErrorState';
import Modal from '../components/ui/Modal';
import Skeleton from '../components/ui/Skeleton';
import Switch from '../components/ui/Switch';
import Textarea from '../components/ui/Textarea';
import copy from '../data/mail.json';
import type { MailSignatures, SignatureChoice, SignatureKind } from '../lib/mailService';
import { fill } from './format';
import { loadSignatures, saveSignatures, signatureError, useSignatures, type SignatureChanges } from './signatureStore';
import { MAX_SIGNATURE, MAX_SIGNATURE_LINES, cleanSignature, signatureLength, signatureLines } from './signatureText';

const text = copy.signatures;

/** The admin's own signature, the shared one, and when each is used. */
export default function SignatureDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);

  function finish() {
    setAsking(false);
    setDirty(false);
    onClose();
  }

  useEffect(() => {
    if (!open || !dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [open, dirty]);

  function close() {
    if (saving) return;
    if (dirty) setAsking(true);
    else finish();
  }

  return (
    <>
      <Modal open={open} onClose={close} title={text.title} size="lg">
        <Content onDirty={setDirty} saving={saving} onSaving={setSaving} onCancel={close} onSaved={finish} />
      </Modal>
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        onConfirm={finish}
        title={text.unsaved.title}
        text={text.unsaved.text}
        cancelLabel={text.unsaved.keep}
        confirmLabel={text.unsaved.drop}
        tone="danger"
      />
    </>
  );
}

interface FormProps {
  onDirty: (dirty: boolean) => void;
  saving: boolean;
  onSaving: (saving: boolean) => void;
  onCancel: () => void;
  onSaved: () => void;
}

function Content(props: FormProps) {
  const data = useSignatures((s) => s.data);
  const error = useSignatures((s) => s.error);
  // Someone else may have changed the shared one, so it is read again before
  // it can be edited.
  const [ready, setReady] = useState(false);

  function read() {
    setReady(false);
    void loadSignatures().then(() => setReady(true));
  }
  useEffect(() => {
    let here = true;
    void loadSignatures().then(() => here && setReady(true));
    return () => {
      here = false;
    };
  }, []);

  if (!ready) {
    return (
      <div aria-busy className="grid gap-5 sm:grid-cols-2">
        <Skeleton className="h-52 w-full" />
        <Skeleton className="h-52 w-full" />
      </div>
    );
  }
  if (!data) return <ErrorState message={signatureError(error ?? 'unknown')} onRetry={read} />;
  return <SignatureForm data={data} {...props} />;
}

/** Only what the user touched is held here; the rest follows `data`, so
 *  another admin's change to the shared signature is never written back. */
interface Edits {
  personal?: string;
  shared?: string;
  default?: SignatureChoice;
  useInReplies?: boolean;
}

const CHOICES: SignatureChoice[] = ['personal', 'shared', 'none'];

function SignatureForm({ data, onDirty, saving, onSaving, onCancel, onSaved }: { data: MailSignatures } & FormProps) {
  const [edits, setEdits] = useState<Edits>({});
  const [error, setError] = useState<string | null>(null);
  const groupId = useId();

  const values = { ...data, ...edits };
  const clean = { personal: cleanSignature(values.personal), shared: cleanSignature(values.shared) };
  const changes: SignatureChanges = {
    ...(clean.personal !== cleanSignature(data.personal) && { personal: clean.personal }),
    ...(clean.shared !== cleanSignature(data.shared) && { shared: clean.shared }),
    ...((values.default !== data.default || values.useInReplies !== data.useInReplies) && {
      settings: { default: values.default, useInReplies: values.useInReplies },
    }),
  };
  const dirty = Object.keys(changes).length > 0;
  const tooLong = (kind: SignatureKind) =>
    signatureLength(clean[kind]) > MAX_SIGNATURE || signatureLines(clean[kind]) > MAX_SIGNATURE_LINES;
  const invalid = tooLong('personal') || tooLong('shared');

  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  function change(next: Edits) {
    setEdits((e) => ({ ...e, ...next }));
    setError(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving || invalid) return;
    if (!dirty) return onSaved();
    onSaving(true);
    setError(null);
    const code = await saveSignatures(changes);
    onSaving(false);
    if (code) {
      setError(signatureError(code));
      return;
    }
    toast.success(text.saved);
    onSaved();
  }

  const empty = (choice: SignatureChoice) => choice !== 'none' && !clean[choice];
  const unused = values.default === 'none' && (clean.personal || clean.shared);

  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <div className="grid gap-5 sm:grid-cols-2">
        {(['personal', 'shared'] as const).map((kind) => (
          <SignatureField
            key={kind}
            kind={kind}
            value={values[kind]}
            clean={clean[kind]}
            invalid={tooLong(kind)}
            disabled={saving}
            onChange={(value) => change({ [kind]: value })}
          />
        ))}
      </div>

      <fieldset className="mt-6 border-t border-border-soft pt-5" disabled={saving}>
        <legend className="float-left mb-2 w-full text-body-sm font-semibold text-text-900">{text.defaultTitle}</legend>
        <div className="clear-both flex flex-col sm:flex-row sm:flex-wrap sm:gap-x-6">
          {CHOICES.map((choice) => (
            <label
              key={choice}
              className={`flex min-h-11 items-center gap-2.5 text-body-sm ${empty(choice) ? 'text-text-500' : 'cursor-pointer text-text-900'}`}
            >
              <input
                type="radio"
                name={groupId}
                value={choice}
                checked={values.default === choice}
                disabled={empty(choice)}
                onChange={() => change({ default: choice })}
                className="size-4.5 shrink-0 accent-primary"
              />
              <span>
                {text.choices[choice]}
                {empty(choice) && <span className="text-caption"> ({text.empty})</span>}
              </span>
            </label>
          ))}
        </div>
        {unused && <p className="mt-1 text-caption text-text-500">{text.noneHint}</p>}
        <Switch
          className="mt-3"
          checked={values.useInReplies}
          onChange={(useInReplies) => change({ useInReplies })}
          disabled={saving}
          label={text.useInReplies}
          hint={text.useInRepliesHint}
        />
      </fieldset>

      {error && (
        <p role="alert" className="mt-5 rounded-sm bg-error-tint px-4 py-2.5 text-body-sm font-medium text-error">
          {error}
        </p>
      )}

      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="secondary" size="sm" onClick={onCancel} disabled={saving}>
          {text.cancel}
        </Button>
        <Button type="submit" size="sm" loading={saving} disabled={!dirty || invalid}>
          {text.save}
        </Button>
      </div>
    </form>
  );
}

function SignatureField({
  kind,
  value,
  clean,
  invalid,
  disabled,
  onChange,
}: {
  kind: SignatureKind;
  value: string;
  clean: string;
  invalid: boolean;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const field = text[kind];
  return (
    <div className="flex min-w-0 flex-col">
      <label htmlFor={id} className="text-body-sm font-semibold text-text-900">
        {field.title}
      </label>
      <p id={`${id}-hint`} className="mt-0.5 mb-2 flex-1 text-caption text-text-500">
        {field.hint}
      </p>
      <Textarea
        id={id}
        rows={6}
        value={value}
        placeholder={field.placeholder}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={`${id}-hint ${id}-count`}
        onChange={(e) => onChange(e.target.value)}
      />
      <p id={`${id}-count`} className={`mt-1.5 text-caption tabular-nums ${invalid ? 'font-medium text-error' : 'text-text-500'}`}>
        {fill(text.count, {
          n: signatureLength(clean),
          max: MAX_SIGNATURE,
          lines: signatureLines(clean),
          maxLines: MAX_SIGNATURE_LINES,
        })}
        {invalid && `. ${text.tooLong}`}
      </p>
    </div>
  );
}
