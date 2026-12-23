import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Check, Copy, ShieldAlert, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { AuthError, PasswordToggle } from '../AuthLayout';
import Button from '../ui/Button';
import Field from '../ui/Field';
import Input from '../ui/Input';
import { AdminApiError } from '../../lib/adminService';
import { generatePassword } from '../../lib/generatePassword';

const MIN_PASSWORD = 8;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Errors = Partial<Record<'fullName' | 'email' | 'current' | 'password' | 'repeat' | 'form', string>>;

function nameError(name: string) {
  if (!name.trim()) return 'Ad və soyadı yazın.';
  return [...name.trim()].length > 100 ? 'Ad ən çox 100 simvol ola bilər.' : undefined;
}

function passwordErrors(password: string, repeat: string): Errors {
  if ([...password].length < MIN_PASSWORD) return { password: `Şifrə ən azı ${MIN_PASSWORD} simvol olmalıdır.` };
  if (!password.trim()) return { password: 'Şifrə yalnız boşluqlardan ibarət ola bilməz.' };
  if (password !== repeat) return { repeat: 'Şifrələr eyni deyil.' };
  return {};
}

/** Puts a server error next to the field it is about. */
function serverErrors(err: unknown): Errors {
  const message = err instanceof Error ? err.message : 'Əməliyyat alınmadı.';
  const code = err instanceof AdminApiError ? err.code : undefined;
  if (code === 'email_taken') return { email: message };
  if (code === 'wrong_password') return { current: message };
  return { form: message };
}

/** Submit state shared by the dialogs' forms: checks first, then sends, and
 *  moves focus to the first field with an error. `onBusy` lets the page keep
 *  the dialog open while the request runs. */
function useAdminForm(validate: () => Errors, send: () => Promise<void>, onBusy: (busy: boolean) => void) {
  const formRef = useRef<HTMLFormElement>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);

  // Not `autoFocus`: that moves focus before Modal notes which button opened
  // it, and focus could then not go back there on close.
  useEffect(() => {
    const raf = requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('input:not([hidden])')?.focus());
    return () => cancelAnimationFrame(raf);
  }, []);

  function show(next: Errors) {
    setErrors(next);
    requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const found = validate();
    if (Object.values(found).some(Boolean)) {
      show(found);
      return;
    }
    setErrors({});
    setSaving(true);
    onBusy(true);
    try {
      await send();
    } catch (err) {
      show(serverErrors(err));
    } finally {
      setSaving(false);
      onBusy(false);
    }
  }

  /** An edited field drops its old error. */
  function clear(...fields: (keyof Errors)[]) {
    setErrors((prev) => (fields.some((f) => prev[f]) ? { ...prev, ...Object.fromEntries(fields.map((f) => [f, undefined])) } : prev));
  }

  return { formRef, errors, saving, onSubmit, clear };
}

function FormButtons({ saving, onCancel, children }: { saving: boolean; onCancel: () => void; children: ReactNode }) {
  return (
    <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <Button type="button" variant="secondary" size="sm" disabled={saving} onClick={onCancel}>
        Ləğv et
      </Button>
      <Button type="submit" size="sm" loading={saving}>
        {children}
      </Button>
    </div>
  );
}

function PasswordInput({
  label,
  hint,
  error,
  value,
  onChange,
  shown,
  onToggle,
  autoComplete,
}: {
  label: string;
  hint?: string;
  error?: string;
  value: string;
  onChange: (value: string) => void;
  shown: boolean;
  onToggle: () => void;
  autoComplete: 'new-password' | 'current-password';
}) {
  return (
    <Field label={label} hint={hint} error={error} alert>
      {(control) => (
        <span className="relative block">
          <Input
            {...control}
            aria-label={label}
            type={shown ? 'text' : 'password'}
            autoComplete={autoComplete}
            autoCapitalize="none"
            spellCheck={false}
            className="pr-12"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder="Şifrə"
          />
          <PasswordToggle shown={shown} onToggle={onToggle} />
        </span>
      )}
    </Field>
  );
}

/** New password twice, with one show toggle for both, a generator that fills
 *  both, and a copy button. */
function NewPasswordFields({
  password,
  repeat,
  errors,
  onChange,
  labels = ['Şifrə', 'Şifrə (təkrar)'],
}: {
  password: string;
  repeat: string;
  errors: Errors;
  onChange: (password: string, repeat: string) => void;
  labels?: [string, string];
}) {
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const isCopied = !!password && copied === password;

  function generate() {
    const next = generatePassword();
    onChange(next, next);
    setShown(true);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(password);
      setCopied(password);
    } catch {
      setShown(true);
      toast.error('Kopyalamaq alınmadı. Şifrəni əl ilə seçin.');
    }
  }

  return (
    <>
      <div>
        <PasswordInput
          label={labels[0]}
          hint={`Ən azı ${MIN_PASSWORD} simvol`}
          error={errors.password}
          value={password}
          onChange={(v) => onChange(v, repeat)}
          shown={shown}
          onToggle={() => setShown((s) => !s)}
          autoComplete="new-password"
        />
        <div className="mt-2 flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={generate}>
            <Sparkles size={14} aria-hidden /> Şifrə yarat
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={!password} onClick={copy}>
            {isCopied ? <Check size={14} aria-hidden className="text-success" /> : <Copy size={14} aria-hidden />}
            <span aria-live="polite">{isCopied ? 'Kopyalandı' : 'Şifrəni kopyala'}</span>
          </Button>
        </div>
      </div>
      <PasswordInput
        label={labels[1]}
        error={errors.repeat}
        value={repeat}
        onChange={(v) => onChange(password, v)}
        shown={shown}
        onToggle={() => setShown((s) => !s)}
        autoComplete="new-password"
      />
    </>
  );
}

interface FormProps {
  onCancel: () => void;
  onBusy: (busy: boolean) => void;
}

export function AddAdminForm({
  onSend,
  ...rest
}: FormProps & { onSend: (input: { fullName: string; email: string; password: string }) => Promise<void> }) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState({ password: '', repeat: '' });
  const { formRef, errors, saving, onSubmit, clear } = useAdminForm(
    () => ({
      fullName: nameError(fullName),
      email: EMAIL.test(email.trim()) ? undefined : 'Düzgün e-poçt ünvanı yazın.',
      ...passwordErrors(pw.password, pw.repeat),
    }),
    () => onSend({ fullName: fullName.trim(), email: email.trim(), password: pw.password }),
    rest.onBusy,
  );

  return (
    <form ref={formRef} noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
      <div className="flex items-start gap-2.5 rounded-sm bg-sand-tint px-4 py-3 text-body-sm text-sand-text">
        <ShieldAlert size={18} aria-hidden className="mt-0.5 shrink-0" />
        <p>
          <strong>Hər admin tam səlahiyyətlidir.</strong> Bu şəxs tətbiqin bütün məlumatlarını (ailələr və uşaqlar daxil olmaqla)
          və ortaq e-poçt qutusunu görəcək, dəyişikliklər edə və başqa adminləri idarə edə biləcək.
        </p>
      </div>
      <Field label="Ad Soyad" error={errors.fullName} alert>
        <Input
          autoComplete="off"
          value={fullName}
          onChange={(e) => {
            setFullName(e.target.value);
            clear('fullName');
          }}
          placeholder="Ad Soyad"
        />
      </Field>
      <Field label="E-poçt" error={errors.email} alert>
        <Input
          type="email"
          inputMode="email"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            clear('email');
          }}
          placeholder="E-poçt"
        />
      </Field>
      <NewPasswordFields {...pw} errors={errors} onChange={(password, repeat) => {
          setPw({ password, repeat });
          clear('password', 'repeat');
        }} />
      <p className="text-caption text-text-500">Şifrəni yeni adminə özünüz çatdırın: e-poçt göndərilmir.</p>
      <AuthError error={errors.form ?? ''} />
      <FormButtons saving={saving} onCancel={rest.onCancel}>
        Admin əlavə et
      </FormButtons>
    </form>
  );
}

export function RenameAdminForm({
  initialName,
  onSend,
  ...rest
}: FormProps & { initialName: string; onSend: (fullName: string) => Promise<void> }) {
  const [fullName, setFullName] = useState(initialName);
  const { formRef, errors, saving, onSubmit, clear } = useAdminForm(
    () => ({ fullName: nameError(fullName) }),
    () => onSend(fullName.trim()),
    rest.onBusy,
  );

  return (
    <form ref={formRef} noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
      <Field label="Ad Soyad" error={errors.fullName} alert>
        <Input
          autoComplete="off"
          value={fullName}
          onChange={(e) => {
            setFullName(e.target.value);
            clear('fullName');
          }}
          placeholder="Ad Soyad"
        />
      </Field>
      <AuthError error={errors.form ?? ''} />
      <FormButtons saving={saving} onCancel={rest.onCancel}>
        Yadda saxla
      </FormButtons>
    </form>
  );
}

export function ResetAdminPasswordForm({
  name,
  onSend,
  ...rest
}: FormProps & { name: string; onSend: (password: string) => Promise<void> }) {
  const [pw, setPw] = useState({ password: '', repeat: '' });
  const { formRef, errors, saving, onSubmit, clear } = useAdminForm(
    () => passwordErrors(pw.password, pw.repeat),
    () => onSend(pw.password),
    rest.onBusy,
  );

  return (
    <form ref={formRef} noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
      <p className="text-body-sm text-text-500 [overflow-wrap:anywhere]">
        {name} üçün yeni şifrə təyin edin və ona özünüz çatdırın. Bu admin bütün cihazlarda dərhal hesabdan çıxarılacaq.
      </p>
      <NewPasswordFields
        {...pw}
        errors={errors}
        labels={['Yeni şifrə', 'Yeni şifrə (təkrar)']}
        onChange={(password, repeat) => {
          setPw({ password, repeat });
          clear('password', 'repeat');
        }}
      />
      <AuthError error={errors.form ?? ''} />
      <FormButtons saving={saving} onCancel={rest.onCancel}>
        Şifrəni sıfırla
      </FormButtons>
    </form>
  );
}

export function ChangeOwnPasswordForm({
  email,
  onSend,
  ...rest
}: FormProps & { email: string; onSend: (current: string, next: string) => Promise<void> }) {
  const [current, setCurrent] = useState('');
  const [currentShown, setCurrentShown] = useState(false);
  const [pw, setPw] = useState({ password: '', repeat: '' });
  const { formRef, errors, saving, onSubmit, clear } = useAdminForm(
    () => ({ current: current ? undefined : 'Cari şifrənizi yazın.', ...passwordErrors(pw.password, pw.repeat) }),
    () => onSend(current, pw.password),
    rest.onBusy,
  );

  return (
    <form ref={formRef} noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
      <p className="text-body-sm text-text-500">
        Bu səhifədə daxil olmuş qalacaqsınız. Digər açıq sessiyalar, o cümlədən e-poçt səhifəsi, bağlanacaq: orada yeni şifrə ilə
        yenidən daxil olmalısınız.
      </p>
      {/* Tells a password manager which account the new password is for. */}
      <input type="email" autoComplete="username" value={email} readOnly hidden />
      <PasswordInput
        label="Cari şifrə"
        error={errors.current}
        value={current}
        onChange={(v) => {
          setCurrent(v);
          clear('current');
        }}
        shown={currentShown}
        onToggle={() => setCurrentShown((s) => !s)}
        autoComplete="current-password"
      />
      <NewPasswordFields
        {...pw}
        errors={errors}
        labels={['Yeni şifrə', 'Yeni şifrə (təkrar)']}
        onChange={(password, repeat) => {
          setPw({ password, repeat });
          clear('password', 'repeat');
        }}
      />
      <AuthError error={errors.form ?? ''} />
      <FormButtons saving={saving} onCancel={rest.onCancel}>
        Şifrəni dəyiş
      </FormButtons>
    </form>
  );
}
