import { useCallback, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowLeft, ArrowRight, MailCheck } from 'lucide-react';
import AuthLayout, { AuthError, PasswordToggle } from '../components/AuthLayout';
import Select from '../components/ui/Select';
import { EASE_OUT } from '../components/ui/motion';
import Button from '../components/ui/Button';
import Field from '../components/ui/Field';
import Input from '../components/ui/Input';
import { usePartnerStore } from '../store/usePartnerStore';
import { signupPartner, PartnerApiError, type PartnerBusinessType } from '../lib/partnerService';
import { isOffline } from '../lib/net';
import data from '../data/partnerAuth.json';

const copy = data.signup;
const MIN_PASSWORD = 8;
const MAX_NAME = 100;
const BUSINESS_TYPES = data.businessTypes;

type FieldKey = 'businessName' | 'email' | 'phone' | 'businessType' | 'password' | 'confirm';

/** The server's phone rule: digits, spaces, `-`, parentheses and a leading
 *  `+` only, with 7–20 digits. */
function looksLikePhone(value: string): boolean {
  if (!/^\+?[\d\s()-]+$/.test(value)) return false;
  const digits = value.replace(/\D/g, '').length;
  return digits >= 7 && digits <= 20;
}

/** The server's email rule: one `@`, a dot in the domain, no spaces. */
function looksLikeEmail(value: string): boolean {
  const parts = value.split('@');
  if (parts.length !== 2 || !parts[0] || /\s/.test(value) || value.length > 200) return false;
  const domain = parts[1];
  const dot = domain.indexOf('.');
  return dot > 0 && dot < domain.length - 1;
}

/** Azerbaijani text for a failed signup. The server's 400s are Azerbaijani
 *  already; 409 and 429 get our own wording. */
function signupErrorText(err: unknown): string {
  if (isOffline(err)) return (err as Error).message;
  if (err instanceof PartnerApiError) {
    if (err.code === 'email_taken' || err.status === 409) return copy.errors.emailTaken;
    if (err.status === 429) return copy.errors.rateLimited;
    if (err.status === 400 && /[əöüğışçƏÖÜĞİŞÇ]/.test(err.message)) return err.message;
  }
  return copy.errors.generic;
}

/** /partners/qeydiyyat — public partner (shop, sponsor) signup. The account
 *  waits for the admin's approval, so success is a "request sent" screen,
 *  not a login. */
export default function PartnerSignupPage() {
  const navigate = useNavigate();
  const signedIn = usePartnerStore((s) => s.authedAsPartner);
  const reduceMotion = useReducedMotion();
  const [businessName, setBusinessName] = useState('');
  const [phone, setPhone] = useState('');
  const [businessType, setBusinessType] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [errorField, setErrorField] = useState<FieldKey | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  // The result's heading takes focus when it mounts (after the form's exit
  // animation), so keyboard and screen-reader users land on it.
  const focusOnMount = useCallback((el: HTMLHeadingElement | null) => el?.focus(), []);

  if (signedIn) return <Navigate to="/partners" replace />;

  function fail(field: FieldKey | null, message: string) {
    setErrorField(field);
    setError(message);
  }

  /** Fixing the field an error was about clears the error at once. */
  function edited(field: FieldKey) {
    if (errorField === field || (field === 'confirm' && errorField === 'password')) {
      setError('');
      setErrorField(null);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const name = businessName.trim();
    const mail = email.trim().toLowerCase();
    const tel = phone.trim().replace(/\s+/g, ' ');
    if (!name || name.length > MAX_NAME) return fail('businessName', copy.errors.businessName);
    if (!looksLikeEmail(mail)) return fail('email', copy.errors.email);
    if (!looksLikePhone(tel)) return fail('phone', copy.errors.phone);
    if (!BUSINESS_TYPES.some((t) => t.value === businessType)) return fail('businessType', copy.errors.businessType);
    if (password.length < MIN_PASSWORD) return fail('password', copy.errors.password);
    if (password !== confirm) return fail('confirm', copy.errors.confirm);
    setError('');
    setErrorField(null);
    setSubmitting(true);
    try {
      await signupPartner({
        businessName: name,
        email: mail,
        password,
        phone: tel,
        businessType: businessType as PartnerBusinessType,
      });
      setSentTo(mail);
    } catch (err) {
      fail(null, signupErrorText(err));
    } finally {
      setSubmitting(false);
    }
  }

  const swap = reduceMotion
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.12 } }
    : {
        initial: { opacity: 0, y: 8 },
        animate: { opacity: 1, y: 0 },
        exit: { opacity: 0, y: -6 },
        transition: { duration: 0.22, ease: EASE_OUT },
      };

  return (
    <AuthLayout
      title={copy.panel.greeting}
      description={copy.panel.subtitle}
      artPanel={{ art: 'partner', title: copy.panel.greeting, subtitle: copy.panel.subtitle }}
    >
      <AnimatePresence mode="wait" initial={false}>
        {sentTo ? (
          <motion.div key="sent" {...swap} className="text-center lg:text-left">
            <span
              aria-hidden
              className="mx-auto mb-5 flex size-14 items-center justify-center rounded-full bg-purple-100 text-primary lg:mx-0"
            >
              <MailCheck size={26} />
            </span>
            <h2 ref={focusOnMount} tabIndex={-1} className="font-display text-h2 font-semibold text-text-900 outline-none">
              {copy.success.title}
            </h2>
            <p role="status" className="mt-3 text-text-500 [overflow-wrap:anywhere]">
              {copy.success.text.replace('{email}', sentTo)}
            </p>
            <Button type="button" size="lg" className="mt-7" onClick={() => navigate('/partners/login')}>
              <ArrowLeft size={18} aria-hidden /> {copy.success.cta}
            </Button>
          </motion.div>
        ) : (
          <motion.form key="form" {...swap} onSubmit={handleSubmit} noValidate>
            <h2 className="font-display text-h2 font-semibold text-text-900">{copy.title}</h2>
            <p className="mt-2 text-text-500">{copy.subtitle}</p>

            <div className="mt-7 flex flex-col gap-4">
              <Field label="BİZNESİN ADI">
                <Input
                  value={businessName}
                  onChange={(e) => {
                    setBusinessName(e.target.value);
                    edited('businessName');
                  }}
                  autoComplete="organization"
                  maxLength={MAX_NAME}
                  placeholder="Biznesin adı"
                  aria-invalid={errorField === 'businessName' || undefined}
                />
              </Field>

              <Field label="E-POÇT ÜNVANI">
                <Input
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    edited('email');
                  }}
                  placeholder="E-poçt"
                  aria-invalid={errorField === 'email' || undefined}
                />
              </Field>

              <Field label="TELEFON" hint={copy.phoneHint}>
                <Input
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  value={phone}
                  onChange={(e) => {
                    setPhone(e.target.value);
                    edited('phone');
                  }}
                  maxLength={40}
                  placeholder="Telefon"
                  aria-invalid={errorField === 'phone' || undefined}
                />
              </Field>

              <Field label="BİZNESİN NÖVÜ">
                {(control) => (
                  <Select
                    id={control.id}
                    value={businessType}
                    onChange={(v) => {
                      setBusinessType(v);
                      edited('businessType');
                    }}
                    aria-describedby={control['aria-describedby']}
                    aria-invalid={errorField === 'businessType'}
                    size="lg"
                    options={BUSINESS_TYPES}
                    placeholder={copy.businessTypePlaceholder}
                  />
                )}
              </Field>

              <Field label="ŞİFRƏ" hint={copy.passwordHint}>
                {(control) => (
                  <div className="relative">
                    <Input
                      {...control}
                      type={showPw ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        edited('password');
                      }}
                      autoComplete="new-password"
                      placeholder="••••••••••"
                      className="pr-12"
                      aria-invalid={errorField === 'password' || undefined}
                    />
                    <PasswordToggle shown={showPw} onToggle={() => setShowPw((v) => !v)} />
                  </div>
                )}
              </Field>

              <Field label="ŞİFRƏNİN TƏKRARI">
                <Input
                  type={showPw ? 'text' : 'password'}
                  value={confirm}
                  onChange={(e) => {
                    setConfirm(e.target.value);
                    edited('confirm');
                  }}
                  autoComplete="new-password"
                  placeholder="••••••••••"
                  aria-invalid={errorField === 'confirm' || undefined}
                />
              </Field>
            </div>

            <AuthError error={error} />

            <Button type="submit" full size="lg" className="mt-6" loading={submitting}>
              {copy.cta} <ArrowRight size={18} aria-hidden />
            </Button>

            <p className="mt-5 text-center text-body-sm text-text-500">
              {copy.loginPrompt}{' '}
              <Link to="/partners/login" className="font-semibold text-text-700 hover:text-text-900 hover:underline">
                {copy.loginLink}
              </Link>
            </p>
          </motion.form>
        )}
      </AnimatePresence>
    </AuthLayout>
  );
}
