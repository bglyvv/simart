import { useRef, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ShieldCheck, ArrowRight } from 'lucide-react';
import { toast } from 'sonner';
import AuthLayout, { AuthError, PasswordToggle } from '../components/AuthLayout';
import AccountKindSwitch, { type AccountKindSwitchHandle } from '../components/AccountKindSwitch';
import ChildOnlyBadge from '../components/ChildOnlyBadge';
import Button from '../components/ui/Button';
import Field from '../components/ui/Field';
import Input from '../components/ui/Input';
import { useAppStore } from '../store/useAppStore';
import { loginFamily, loginChild, fetchMe, type AccountKind } from '../lib/identityService';
import { isOffline } from '../lib/net';
import { safeNext, authQuery, initialKind, isChildOnlyNext, KIND_REQUIRED } from '../lib/authNext';
import data from '../data/familyAuth.json';

const { login } = data;

// Shown before we know who is reading (an invite link opened while logged
// out), so worded without «sən» or «siz».
const KIND_PROMPT = 'Uşaq hesabı, yoxsa valideyn hesabı? Növü yuxarıda seçilir; girişdən sonra dəvət linki açılacaq.';

/** Azerbaijani text for a failed login. Both logins answer a wrong email or
 *  password with the same English text on purpose. */
function loginErrorText(err: unknown, kind: AccountKind): string {
  if (isOffline(err)) return (err as Error).message;
  const message = err instanceof Error ? err.message : '';
  if (message.includes('Incorrect email or password')) return 'E-poçt və ya şifrə yanlışdır.';
  if (message.includes('E-poçt və şifrə tələb olunur')) return emptyFieldsText(kind);
  return 'Daxil olmaq mümkün olmadı.';
}

function emptyFieldsText(kind: AccountKind | null): string {
  return kind === 'child' ? 'E-poçtunu və şifrəni daxil et.' : 'E-poçt və şifrənizi daxil edin.';
}

export default function LoginPage() {
  const navigate = useNavigate();
  // ?next=: where to go after login (only known in-app paths, see authNext).
  const [params, setParams] = useSearchParams();
  const next = safeNext(params.get('next'));
  // The exam panel's login: child accounts only, no switch.
  const childOnly = isChildOnlyNext(next);
  const setParent = useAppStore((s) => s.setParent);
  const applyMe = useAppStore((s) => s.applyMe);
  const startChildSession = useAppStore((s) => s.startChildSession);

  // null: an invite link opened while logged out, the visitor picks (see initialKind).
  const [kind, setKind] = useState<AccountKind | null>(() => initialKind(params.get('kind'), next));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const kindSwitch = useRef<AccountKindSwitchHandle>(null);
  const isChild = kind === 'child';

  function changeKind(k: AccountKind) {
    setKind(k);
    setError('');
    // Keep the pick in the URL, so it survives a reload and the switch to
    // signup or forgot-password.
    setParams(
      (p) => {
        const q = new URLSearchParams(p);
        q.set('kind', k);
        return q;
      },
      { replace: true },
    );
  }

  async function loginAsParent() {
    const account = await loginFamily({ email: email.trim(), password });
    setParent({
      familyId: account.familyId,
      parentId: account.parentId,
      name: account.fullName,
      email: account.email,
      token: account.token,
    });
    // Login returns only the parent: /me brings the family's children and
    // parents (and restores the children on a fresh device).
    const me = await fetchMe(account.token);
    applyMe(me);
    const childCount = me.kind === 'parent' ? me.children.length : 0;
    toast.success(`Xoş gəldiniz, ${account.fullName}!`);
    if (next?.startsWith('/qosul/')) navigate(next);
    else if (childCount > 0) navigate(next ?? '/aile-qapisi');
    else navigate('/usaq-elave-et');
  }

  async function loginAsChild() {
    const account = await loginChild({ email: email.trim(), password });
    if (!account.token) throw new Error('no token');
    startChildSession({ ...account, token: account.token });
    toast.success(`Xoş gəldin, ${account.child.name}!`);
    navigate(next ?? '/ana-sehife');
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!kind) {
      setError(KIND_REQUIRED);
      kindSwitch.current?.focus();
      return;
    }
    if (!email.trim() || !password) {
      setError(emptyFieldsText(kind));
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      await (kind === 'child' ? loginAsChild() : loginAsParent());
    } catch (err) {
      setError(loginErrorText(err, kind));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout
      eyebrow={login.eyebrow}
      title={login.title}
      description={login.description}
      stats={login.stats}
      artPanel={
        childOnly
          ? { art: 'exam', title: data.examPanel.login.greeting, subtitle: data.examPanel.login.subtitle }
          : isChild
          ? { art: 'child', title: login.childPanel.greeting, subtitle: login.childPanel.subtitle }
          : kind === null
            ? { art: 'family', title: login.familyPanel.neutralGreeting, subtitle: login.familyPanel.neutralSubtitle }
            : { art: 'family', title: login.familyPanel.greeting, subtitle: login.familyPanel.subtitle }
      }
    >
      <form onSubmit={handleSubmit}>
        {childOnly ? (
          <ChildOnlyBadge className="mb-7" />
        ) : (
          <AccountKindSwitch ref={kindSwitch} value={kind} onChange={changeKind} label="Kim daxil olur?" className="mb-7" />
        )}

        <h2 className="font-display text-h2 font-semibold text-text-900">{kind === null ? login.form.titleNeutral : isChild ? login.form.titleChild : login.form.title}</h2>
        <p className="mt-2 text-text-500">{kind === null ? KIND_PROMPT : kind === 'child' ? login.form.subtitleChild : login.form.subtitle}</p>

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
              placeholder="E-poçt"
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
            onClick={() => navigate(`/sifre-unutdum${authQuery(next, kind ?? undefined)}`)}
            className="-mt-1 self-end text-body-sm font-semibold text-text-700 hover:text-text-900"
          >
            {kind === null ? 'Şifrə yadda deyil?' : isChild ? 'Şifrəni unutmusan?' : 'Şifrəni unutmusunuz?'}
          </button>
        </div>

        <AuthError error={error} />

        <Button type="submit" full size="lg" className="mt-6" loading={submitting}>
          {login.form.cta.replace(' →', '')} <ArrowRight size={18} aria-hidden />
        </Button>

        <button
          type="button"
          onClick={() => navigate(`/qeydiyyat${authQuery(next, kind ?? undefined)}`)}
          className="mt-5 block w-full text-center text-body-sm font-semibold text-text-700 hover:text-text-900"
        >
          {kind === null ? login.form.switchTextNeutral : isChild ? login.form.switchTextChild : login.form.switchText}
        </button>

        <p className="mt-6 flex items-center justify-center gap-1.5 text-body-sm text-text-400">
          <ShieldCheck size={14} aria-hidden /> {isChild ? data.securityNoteChild : data.securityNote}
        </p>
      </form>
    </AuthLayout>
  );
}
