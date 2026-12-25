import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import AuthLayout, { AuthError, PasswordToggle, type ArtPanelCopy } from '../components/AuthLayout';
import Button from '../components/ui/Button';
import Field from '../components/ui/Field';
import Input from '../components/ui/Input';
import { resetPassword, IdentityStatusError, type AccountKind } from '../lib/identityService';
import { authQuery } from '../lib/authNext';
import data from '../data/familyAuth.json';
import teacherData from '../data/teacherAuth.json';
import partnerData from '../data/partnerAuth.json';

const { resetPassword: copy } = data;

/** Everything that differs between the accounts this page resets. The email
 *  link says which with `&kind=…`: `parent` and `child` are the family page
 *  with that kind preselected on login and forgot-password; no `kind` (older
 *  links) or an unknown one is the plain family page; `teacher` and `partner`
 *  have 8 characters, their own art and login. */
type ResetVariant = {
  /** The old purple panel when absent (family); the illustrated panel when set. */
  artPanel?: ArtPanelCopy;
  layout: { eyebrow?: string; title: string; description: string; stats?: typeof copy.stats };
  minLength: number;
  loginPath: string;
  forgotPath: string;
  text: {
    title: string;
    subtitle: string;
    passwordHint?: string;
    cta: string;
    success: string;
    short: string;
    mismatch: string;
    generic: string;
    /** For a fetch that never reached the server; family has none (generic). */
    offline?: string;
    invalidTitle: string;
    invalidText: string;
    invalidCta: string;
    /** A secondary link back to login on the invalid-link screen. */
    invalidBack?: string;
  };
  /** A rejected token (unknown, used, expired) swaps the form for the
   *  invalid-link screen; family keeps its inline error line. */
  invalidAsScreen: boolean;
};

const FAMILY: ResetVariant = {
  layout: { eyebrow: copy.eyebrow, title: copy.title, description: copy.description, stats: copy.stats },
  minLength: 6,
  loginPath: '/giris',
  forgotPath: '/sifre-unutdum',
  text: {
    title: copy.form.title,
    subtitle: copy.form.subtitle,
    cta: copy.form.cta,
    success: copy.form.successMessage,
    short: 'Şifrə ən azı 6 simvol olmalıdır.',
    mismatch: 'Şifrələr uyğun gəlmir.',
    generic: 'Şifrə yenilənə bilmədi — bir az sonra yenidən cəhd edin.',
    invalidTitle: 'Link yanlışdır',
    invalidText: copy.form.invalidLinkMessage,
    invalidCta: 'Yeni Link İstə',
  },
  invalidAsScreen: false,
};

/** The family page, going back to login with the account's own kind picked. */
function familyVariant(kind: AccountKind): ResetVariant {
  const query = authQuery(null, kind);
  return { ...FAMILY, loginPath: `${FAMILY.loginPath}${query}`, forgotPath: `${FAMILY.forgotPath}${query}` };
}

/** A child is addressed as «sən»; texts without «siz» are the family's. */
const CHILD: ResetVariant = {
  ...familyVariant('child'),
  layout: { ...FAMILY.layout, title: copy.titleChild, description: copy.descriptionChild },
  text: {
    ...FAMILY.text,
    title: copy.form.titleChild,
    subtitle: copy.form.subtitleChild,
    success: copy.form.successMessageChild,
    generic: copy.form.genericErrorChild,
    invalidText: copy.form.invalidLinkMessageChild,
  },
};

/** Teacher and partner copy share one shape. */
type StaffResetCopy = typeof teacherData.resetPassword;

function staffVariant(c: StaffResetCopy, art: ArtPanelCopy['art'], loginPath: string, forgotPath: string): ResetVariant {
  return {
    artPanel: { art, title: c.panel.greeting, subtitle: c.panel.subtitle },
    layout: { title: c.panel.greeting, description: c.panel.subtitle },
    minLength: 8,
    loginPath,
    forgotPath,
    text: {
      title: c.title,
      subtitle: c.subtitle,
      passwordHint: c.passwordHint,
      cta: c.cta,
      success: c.success,
      short: c.errors.short,
      mismatch: c.errors.mismatch,
      generic: c.errors.generic,
      offline: c.errors.offline,
      invalidTitle: c.invalid.title,
      invalidText: c.invalid.text,
      invalidCta: c.invalid.cta,
      invalidBack: c.invalid.back,
    },
    invalidAsScreen: true,
  };
}

const RESET_VARIANTS = new Map<string | null, ResetVariant>(Object.entries({
  parent: familyVariant('parent'),
  child: CHILD,
  teacher: staffVariant(teacherData.resetPassword, 'teacher', '/muellim/giris', '/muellim/sifre-unutdum'),
  partner: staffVariant(partnerData.resetPassword, 'partner', '/partners/login', '/partners/sifre-unutdum'),
}));

/** The backend's rejected-token text is English by design (one message for
 *  unknown, used and expired tokens). */
const INVALID_TOKEN = 'invalid or has expired';

export default function ResetPasswordPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';
  const v = RESET_VARIANTS.get(searchParams.get('kind')) ?? FAMILY;

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [tokenRejected, setTokenRejected] = useState(false);
  const invalidHeading = useRef<HTMLHeadingElement>(null);

  // A rejected token swaps the form for the invalid-link screen: move focus
  // to its heading so keyboard and screen-reader users aren't left on body.
  useEffect(() => {
    if (tokenRejected) invalidHeading.current?.focus();
  }, [tokenRejected]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (password.length < v.minLength) {
      setError(v.text.short);
      return;
    }
    if (password !== confirm) {
      setError(v.text.mismatch);
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      await resetPassword(token, password);
      toast.success(v.text.success);
      navigate(v.loginPath);
    } catch (err) {
      // Map the backend's English token error rather than leak it; this UI
      // is Azerbaijani throughout.
      const message = err instanceof Error ? err.message : '';
      if (message.includes(INVALID_TOKEN)) {
        if (v.invalidAsScreen) setTokenRejected(true);
        else setError(v.text.invalidText);
      } else if (v.text.offline && !(err instanceof IdentityStatusError)) {
        setError(v.text.offline);
      } else if (err instanceof IdentityStatusError && err.status === 400 && message === v.text.short) {
        // The server's own length rule, already Azerbaijani (teacher tokens).
        setError(v.text.short);
      } else {
        setError(v.text.generic);
      }
    } finally {
      setSubmitting(false);
    }
  }

  const invalid = !token || tokenRejected;

  return (
    <AuthLayout
      eyebrow={v.layout.eyebrow}
      title={v.layout.title}
      description={v.layout.description}
      stats={v.layout.stats}
      artPanel={v.artPanel}
    >
      <div>
        {invalid ? (
          <div className="text-center" role={tokenRejected ? 'alert' : undefined}>
            <div className="mx-auto flex size-16 items-center justify-center rounded-full bg-error-tint text-error">
              <AlertTriangle size={28} aria-hidden />
            </div>
            <h2
              ref={invalidHeading}
              tabIndex={-1}
              className="mt-5 font-display text-h2 font-semibold text-text-900 outline-none"
            >
              {v.text.invalidTitle}
            </h2>
            <p className="mt-3 text-text-500">{v.text.invalidText}</p>
            <Button type="button" full size="lg" className="mt-7" onClick={() => navigate(v.forgotPath)}>
              {v.text.invalidCta}
            </Button>
            {v.text.invalidBack && (
              <button
                type="button"
                onClick={() => navigate(v.loginPath)}
                className="mt-5 block w-full text-center text-body-sm font-semibold text-text-700 hover:text-text-900"
              >
                {v.text.invalidBack}
              </button>
            )}
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate>
            <h2 className="font-display text-h2 font-semibold text-text-900">{v.text.title}</h2>
            <p className="mt-2 text-text-500">{v.text.subtitle}</p>

            <div className="mt-7 flex flex-col gap-4">
              <Field label="YENİ ŞİFRƏ" hint={v.text.passwordHint}>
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
                    <PasswordToggle shown={showPw} onToggle={() => setShowPw((s) => !s)} />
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
              {v.text.cta} <ArrowRight size={18} aria-hidden />
            </Button>
          </form>
        )}
      </div>
    </AuthLayout>
  );
}
