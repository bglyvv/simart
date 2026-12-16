import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ShieldCheck, ArrowRight } from 'lucide-react';
import { toast } from 'sonner';
import AuthLayout, { AuthError, PasswordToggle } from '../components/AuthLayout';
import Button from '../components/ui/Button';
import Field from '../components/ui/Field';
import Input from '../components/ui/Input';
import { useAppStore } from '../store/useAppStore';
import { loginFamily, fetchFamilyChildren } from '../lib/identityService';
import { fromIsoDate, ageFromYear } from '../lib/dob';
import data from '../data/familyAuth.json';

const { login } = data;

export default function LoginPage() {
  const navigate = useNavigate();
  // ?next=/imtahan-paneli: where to go after login (only known in-app paths).
  const [params] = useSearchParams();
  const next = params.get('next') === '/imtahan-paneli' ? '/imtahan-paneli' : null;
  const setParent = useAppStore((s) => s.setParent);
  const setChildren = useAppStore((s) => s.setChildren);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('E-poçt və şifrənizi daxil edin.');
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      const account = await loginFamily({ email: email.trim(), password });
      setParent({
        familyId: account.familyId,
        parentId: account.parentId,
        name: account.fullName,
        email: account.email,
        token: account.token,
      });

      // Login only ever returns family/parent info — fetch this family's own
      // children to restore whichever ones this device doesn't already have
      // cached (e.g. a fresh browser/device). See identityService.ts's doc
      // comment for why the local PIN gate can't be restored the same way.
      const children = await fetchFamilyChildren(account.familyId, account.token);

      if (children.length > 0) {
        setChildren(
          children.map((c) => {
            const { day, month, year } = fromIsoDate(c.dateOfBirth);
            return {
              childId: c.childId,
              name: c.name,
              avatar: c.avatarEmoji,
              gender: c.gender === 'girl' ? 'girl' : 'boy',
              dobDay: day,
              dobMonth: month,
              dobYear: year,
              city: c.city,
              age: ageFromYear(year),
              hasPin: c.hasPin,
            };
          }),
        );
        toast.success(`Xoş gəldiniz, ${account.fullName}!`);
        navigate(next ?? '/aile-qapisi');
      } else {
        toast.success(`Xoş gəldiniz, ${account.fullName}!`, {
          description: 'İndi uşaq profilini əlavə edək.',
        });
        navigate('/usaq-elave-et');
      }
    } catch (err) {
      // The backend's error text is English by design (see InvalidCredentialsException's
      // doc comment) — this UI is Azerbaijani throughout, so the known case gets a
      // proper translation rather than leaking that string straight to the page.
      const message = err instanceof Error ? err.message : '';
      setError(
        message.includes('Incorrect email or password')
          ? 'E-poçt və ya şifrə yanlışdır.'
          : 'Daxil olmaq mümkün olmadı.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout eyebrow={login.eyebrow} title={login.title} description={login.description} stats={login.stats}>
      <form onSubmit={handleSubmit}>
        <h2 className="font-display text-h2 font-semibold text-text-900">{login.form.title}</h2>
        <p className="mt-2 text-text-500">{login.form.subtitle}</p>

        <div className="mt-7 flex flex-col gap-4">
          <Field label="E-POÇT ÜNVANI">
            <Input
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              type="email"
              inputMode="email"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="E-poçt ünvanı"
            />
          </Field>

          <Field label="ŞİFRƏ">
            {(control) => (
              <div className="relative">
                <Input
                  {...control}
                  type={showPw ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  placeholder="••••••••••"
                  className="pr-12"
                />
                <PasswordToggle shown={showPw} onToggle={() => setShowPw((v) => !v)} />
              </div>
            )}
          </Field>

          <button
            type="button"
            onClick={() => navigate('/sifre-unutdum')}
            className="-mt-1 self-end text-body-sm font-semibold text-text-700 hover:text-text-900"
          >
            Şifrəni unutmusunuz?
          </button>
        </div>

        <AuthError error={error} />

        <Button type="submit" full size="lg" className="mt-6" loading={submitting}>
          {login.form.cta.replace(' →', '')} <ArrowRight size={18} aria-hidden />
        </Button>

        <button
          type="button"
          onClick={() => navigate('/qeydiyyat')}
          className="mt-5 block w-full text-center text-body-sm font-semibold text-text-700 hover:text-text-900"
        >
          {login.form.switchText}
        </button>

        <p className="mt-6 flex items-center justify-center gap-1.5 text-body-sm text-text-400">
          <ShieldCheck size={14} aria-hidden /> {data.securityNote}
        </p>
      </form>
    </AuthLayout>
  );
}
