import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import AuthLayout, { AuthError, PasswordToggle } from '../components/AuthLayout';
import Button from '../components/ui/Button';
import Field from '../components/ui/Field';
import Input from '../components/ui/Input';
import { resetPassword } from '../lib/identityService';
import data from '../data/familyAuth.json';

const { resetPassword: copy } = data;

export default function ResetPasswordPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (password.length < 6) {
      setError('Şifrə ən azı 6 simvol olmalıdır.');
      return;
    }
    if (password !== confirm) {
      setError('Şifrələr uyğun gəlmir.');
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      await resetPassword(token, password);
      toast.success(copy.form.successMessage);
      navigate('/giris');
    } catch (err) {
      // The backend's reset-token error text is English by design (same
      // anti-enumeration shape InvalidCredentialsException already uses) — this
      // UI is Azerbaijani throughout, so map it rather than leak it.
      const message = err instanceof Error ? err.message : '';
      setError(
        message.includes('invalid or has expired')
          ? copy.form.invalidLinkMessage
          : 'Şifrə yenilənə bilmədi — bir az sonra yenidən cəhd edin.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout eyebrow={copy.eyebrow} title={copy.title} description={copy.description} stats={copy.stats}>
      <div>
        {!token ? (
          <div className="text-center">
            <div className="mx-auto flex size-16 items-center justify-center rounded-full bg-error-tint text-error">
              <AlertTriangle size={28} />
            </div>
            <h2 className="mt-5 font-display text-h2 font-semibold text-text-900">Link yanlışdır</h2>
            <p className="mt-3 text-text-500">{copy.form.invalidLinkMessage}</p>
            <Button type="button" full size="lg" className="mt-7" onClick={() => navigate('/sifre-unutdum')}>
              Yeni Link İstə
            </Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit}>
            <h2 className="font-display text-h2 font-semibold text-text-900">{copy.form.title}</h2>
            <p className="mt-2 text-text-500">{copy.form.subtitle}</p>

            <div className="mt-7 flex flex-col gap-4">
              <Field label="YENİ ŞİFRƏ">
                {(control) => (
                  <div className="relative">
                    <Input
                      {...control}
                      type={showPw ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="new-password"
                      placeholder="••••••••••"
                      className="pr-12"
                    />
                    <PasswordToggle shown={showPw} onToggle={() => setShowPw((v) => !v)} />
                  </div>
                )}
              </Field>

              <Field label="ŞİFRƏNİN TƏKRARI">
                <Input
                  type={showPw ? 'text' : 'password'}
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  autoComplete="new-password"
                  placeholder="••••••••••"
                />
              </Field>
            </div>

            <AuthError error={error} />

            <Button type="submit" full size="lg" className="mt-6" loading={submitting}>
              {copy.form.cta} <ArrowRight size={18} aria-hidden />
            </Button>
          </form>
        )}
      </div>
    </AuthLayout>
  );
}
