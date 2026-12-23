import { useState, type FormEvent } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import LogoMark from '../components/LogoMark';
import Button from '../components/ui/Button';
import Field from '../components/ui/Field';
import Input from '../components/ui/Input';
import { AdminApiError, loginAdmin } from '../lib/adminService';
import { useAdminStore } from '../store/useAdminStore';
import copy from '../data/mail.json';
import { useCompose } from './composeStore';
import { useMailSession } from './session';

const text = copy.login;

export default function MailLogin() {
  const setAdmin = useAdminStore((s) => s.setAdmin);
  const expired = useMailSession((s) => s.expired);
  const hasLetter = useCompose((s) => !!s.letter);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    if (!email.trim() || !password) {
      setError(text.required);
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      const account = await loginAdmin({ email: email.trim(), password });
      useMailSession.setState({ expired: false });
      setAdmin({ name: account.fullName, email: account.email, token: account.token });
    } catch (err) {
      // A wrong login is known by its English text, "too many tries" comes with
      // text of ours, and fetch throws a TypeError when there is no connection.
      const message = err instanceof Error ? err.message : '';
      if (message.includes('Incorrect email or password')) setError(text.wrong);
      else if (err instanceof AdminApiError && err.status === 429) setError(message);
      else setError(err instanceof TypeError ? text.offline : text.failed);
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-bg px-4 py-10">
      <LogoMark height={44} />
      <div className="mt-8 w-full max-w-sm rounded-md border border-border bg-surface p-6 sm:p-8">
        <h1 className="font-display text-h2 font-semibold text-text-900">{text.title}</h1>
        <p className="mt-1.5 text-body-sm text-text-500">{text.subtitle}</p>

        {expired && !error && (
          <p role="status" className="mt-5 rounded-sm bg-sand-tint px-4 py-2.5 text-body-sm font-medium text-sand-text">
            {hasLetter ? text.expiredCompose : text.expired}
          </p>
        )}

        <form onSubmit={handleSubmit} noValidate className="mt-6 flex flex-col gap-4">
          <Field label={text.email}>
            <Input
              type="email"
              name="email"
              inputMode="email"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={text.emailPlaceholder}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          <Field label={text.password}>
            {(control) => (
              <span className="relative block">
                <Input
                  {...control}
                  type={showPassword ? 'text' : 'password'}
                  name="password"
                  autoComplete="current-password"
                  placeholder={text.passwordPlaceholder}
                  className="pr-12"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? text.hidePassword : text.showPassword}
                  aria-pressed={showPassword}
                  className="absolute top-1/2 right-0.5 flex size-11 -translate-y-1/2 items-center justify-center rounded-sm text-text-500 hover:text-text-900"
                >
                  {showPassword ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
                </button>
              </span>
            )}
          </Field>
          {error && (
            <p role="alert" className="rounded-sm bg-error-tint px-4 py-2.5 text-body-sm font-medium text-error">
              {error}
            </p>
          )}
          <Button type="submit" full loading={submitting}>
            {text.submit}
          </Button>
        </form>
      </div>
    </main>
  );
}
