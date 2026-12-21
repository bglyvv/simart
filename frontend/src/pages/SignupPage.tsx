import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { ShieldCheck, ArrowRight, ArrowLeft, Check, Heart, Clock, Gift, Gamepad2, Trophy, Users } from 'lucide-react';
import { toast } from 'sonner';
import AuthLayout, { AuthError, PasswordToggle } from '../components/AuthLayout';
import AccountKindSwitch from '../components/AccountKindSwitch';
import ChildOnlyBadge from '../components/ChildOnlyBadge';
import { EASE_OUT } from '../components/ui/motion';
import Button from '../components/ui/Button';
import Field from '../components/ui/Field';
import Input from '../components/ui/Input';
import Select from '../components/ui/Select';
import SchoolField from '../components/SchoolField';
import PinPad from '../components/ui/PinPad';
import { useAppStore } from '../store/useAppStore';
import { signUpFamily, signUpChild, IdentityApiError, type AccountKind } from '../lib/identityService';
import { isOffline } from '../lib/net';
import { safeNext, authQuery, initialKind, isChildOnlyNext } from '../lib/authNext';
import { MONTHS_AZ, toIsoDate } from '../lib/dob';
import { regionOptions } from '../lib/regions';
import data from '../data/familyAuth.json';
import { NoAvatarTileContent } from '../components/ui/AvatarGlyph';

const { signup, addChild: avatarCopy } = data;

const CURRENT_YEAR = new Date().getFullYear();
const DAYS = Array.from({ length: 31 }, (_, i) => String(i + 1));
const REGION_OPTIONS = regionOptions();
const YEARS = Array.from({ length: 18 }, (_, i) => String(CURRENT_YEAR - 2 - i));

const STEP_COUNT = 3;

// Step switch: the new step comes in while the old one leaves (popLayout),
// so it never waits for the exit to finish.
const STEP_MOTION = {
  initial: { opacity: 0, x: 12 },
  animate: { opacity: 1, x: 0, transition: { duration: 0.18, ease: EASE_OUT } },
  exit: { opacity: 0, x: -12, transition: { duration: 0.12, ease: EASE_OUT } },
} as const;

// A short, concrete preview of what each kind of account can do.
const PARENT_HIGHLIGHTS = [
  { icon: Users, text: 'Uşağınız öz hesabını yaradır — onu kod, link və ya QR ilə ailənizə qoşun.' },
  { icon: Heart, text: 'Gündəlik vərdişləri izləyin və uşağınızla birlikdə XP qazanın.' },
  { icon: Gift, text: 'Toplanan XP-ni real mükafatlara dəyişin — hər sorğu sizin təsdiqinizi gözləyir.' },
];
const CHILD_HIGHLIGHTS = [
  { icon: Gamepad2, text: 'Vərdişlər, oyunlar, videolar və imtahanlar artıq açıqdır.' },
  { icon: Trophy, text: 'XP qazan, liqalarda irəlilə və mükafatlar seç.' },
  { icon: Clock, text: 'Sosial bölmə üçün valideynini əlavə et — kodunu ona göndər.' },
];

/** Azerbaijani text for a failed signup. The child signup's texts are
 *  already Azerbaijani; the parent signup's 409 is English. */
function signupErrorText(err: unknown): string {
  if (isOffline(err)) return (err as Error).message;
  const message = err instanceof Error ? err.message : '';
  if (message.includes('already registered')) return 'Bu e-poçt artıq qeydiyyatdan keçib.';
  if (err instanceof IdentityApiError && /[əğıöüşçİ]/i.test(message)) return message;
  return 'Hesab yaradıla bilmədi.';
}

/** The fields a step's validation can point at (see `edited`). */
type SignupField = 'fullName' | 'childName' | 'city' | 'email' | 'password' | 'pin' | 'agree';

export default function SignupPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const next = safeNext(params.get('next'));
  // The exam panel's signup: child accounts only, no switch.
  const childOnly = isChildOnlyNext(next);
  const pickHeadingId = useId();
  const setParent = useAppStore((s) => s.setParent);
  const setChildren = useAppStore((s) => s.setChildren);
  const setPin = useAppStore((s) => s.setPin);
  const startChildSession = useAppStore((s) => s.startChildSession);

  // null: an invite link opened while logged out, the visitor picks (see initialKind).
  const [kind, setKind] = useState<AccountKind | null>(() => initialKind(params.get('kind'), next));
  const [step, setStep] = useState(0);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Parent, step 0
  const [fullName, setFullName] = useState('');

  // Child, step 0 — the profile
  const [childAvatar, setChildAvatar] = useState(avatarCopy.form.selectedAvatar);
  const [childName, setChildName] = useState('');
  const [childGender, setChildGender] = useState<'boy' | 'girl'>('boy');
  const [dobDay, setDobDay] = useState('15');
  const [dobMonth, setDobMonth] = useState('İyul');
  const [dobYear, setDobYear] = useState(String(CURRENT_YEAR - 8));
  const [city, setCity] = useState('');
  const [school, setSchool] = useState('');

  // Both, step 1 — email, password and the master PIN
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pin, setPinValue] = useState('');
  const [pinResetKey, setPinResetKey] = useState(0);
  const [showPw, setShowPw] = useState(false);
  const [agree, setAgree] = useState(false);
  const [createdName, setCreatedName] = useState('');

  const isChild = kind === 'child';

  // Which field the shown validation error is about, so fixing that field
  // clears the alert at once instead of on the next submit.
  const [errorField, setErrorField] = useState<SignupField | null>(null);

  function fail(field: SignupField, message: string) {
    setErrorField(field);
    setError(message);
  }

  /** Called when a field changes: drops the alert if it was about it. */
  function edited(field: SignupField) {
    if (errorField === field) {
      setError('');
      setErrorField(null);
    }
  }

  function goToStep(n: number) {
    setError('');
    setErrorField(null);
    setStep(n);
  }

  function changeKind(k: AccountKind) {
    setKind(k);
    goToStep(0);
    // Keep the pick in the URL, so it survives a reload and the switch to login.
    setParams(
      (p) => {
        const q = new URLSearchParams(p);
        q.set('kind', k);
        return q;
      },
      { replace: true },
    );
  }

  function handleStep0Submit(e: FormEvent) {
    e.preventDefault();
    if (isChild) {
      if (!childName.trim()) return fail('childName', 'Adını daxil et.');
      if (!city) return fail('city', 'Şəhərini və ya rayonunu seç.');
    } else if (!fullName.trim()) {
      return fail('fullName', 'Zəhmət olmasa adınızı daxil edin.');
    }
    goToStep(1);
  }

  async function handleStep1Submit(e: FormEvent) {
    e.preventDefault();
    if (!email.trim() || !email.includes('@'))
      return fail('email', isChild ? 'Düzgün e-poçt ünvanı daxil et.' : 'Zəhmət olmasa düzgün e-poçt ünvanı daxil edin.');
    if (password.length < 6) return fail('password', 'Şifrə ən azı 6 simvoldan ibarət olmalıdır.');
    if (password !== confirm) return fail('password', 'Şifrələr uyğun gəlmir.');
    if (pin.length !== 4) return fail('pin', isChild ? '4 rəqəmli PIN daxil et.' : 'Zəhmət olmasa 4 rəqəmli PIN daxil edin.');
    if (!agree) return fail('agree', isChild ? 'Davam etmək üçün razılaşmanı qəbul et.' : 'Davam etmək üçün razılaşmanı qəbul edin.');
    setError('');
    setErrorField(null);
    setSubmitting(true);
    try {
      if (isChild) {
        const account = await signUpChild({
          name: childName.trim(),
          email: email.trim(),
          password,
          pin,
          avatarEmoji: childAvatar,
          gender: childGender,
          dateOfBirth: toIsoDate(dobDay, dobMonth, dobYear),
          city: city.trim(),
          school: school.trim() || null,
        });
        if (!account.token) throw new Error('no token');
        startChildSession({ ...account, token: account.token });
        setCreatedName(account.child.name);
      } else {
        const account = await signUpFamily({ fullName: fullName.trim(), email: email.trim(), password, pin });
        setParent({
          familyId: account.familyId,
          parentId: account.parentId,
          name: account.fullName,
          email: account.email,
          token: account.token,
        });
        // A brand-new account starts with an empty family: a previous
        // session's children on this device must not leak into it.
        setChildren([]);
        // Bridges the local PIN gate to the PIN just registered (see
        // identityService.ts).
        setPin(pin);
        setCreatedName(account.fullName);
      }
      goToStep(2);
    } catch (err) {
      setError(signupErrorText(err));
    } finally {
      setSubmitting(false);
    }
  }

  function finish() {
    toast.success(isChild ? 'Xoş gəldin!' : 'Xoş gəlmisiniz!');
    if (isChild) navigate(next ?? '/ana-sehife');
    else navigate(next?.startsWith('/qosul/') ? next : '/usaq-elave-et');
  }

  const highlights = isChild ? CHILD_HIGHLIGHTS : PARENT_HIGHLIGHTS;
  // The child panel greets the child by the name as it's typed: only the
  // first word, so «Salam, Murad!» stays one line on the panel.
  const childFirstName = childName.trim().split(/\s+/)[0] ?? '';
  const childGreeting = childFirstName
    ? signup.childPanel.greetingNamed.replace('{name}', childFirstName)
    : signup.childPanel.greeting;

  return (
    <AuthLayout
      eyebrow={signup.eyebrow}
      title={signup.title}
      description={signup.description}
      stats={signup.stats}
      artPanel={
        childOnly
          ? {
              art: 'exam',
              title: childFirstName ? data.examPanel.signup.greetingNamed.replace('{name}', childFirstName) : data.examPanel.signup.greeting,
              subtitle: data.examPanel.signup.subtitle,
            }
          : isChild
          ? { art: 'child', title: childGreeting, subtitle: signup.childPanel.subtitle }
          : kind === null
            ? { art: 'family', title: signup.familyPanel.neutralGreeting, subtitle: signup.familyPanel.neutralSubtitle }
            : { art: 'family', title: signup.familyPanel.greeting, subtitle: signup.familyPanel.subtitle }
      }
    >
      {step < 2 && childOnly && <ChildOnlyBadge className="mb-6" />}
      {step < 2 && !childOnly && (
        <AccountKindSwitch
          value={kind}
          onChange={changeKind}
          label="Kim qeydiyyatdan keçir?"
          labelledBy={kind === null ? pickHeadingId : undefined}
          className="mb-6"
        />
      )}

      <div className="mb-7 flex gap-2" aria-hidden>
        {Array.from({ length: STEP_COUNT }).map((_, i) => (
          <div
            key={i}
            className={`h-1.5 flex-1 rounded-full transition-colors duration-200 ${i <= step ? 'bg-primary' : 'bg-border'}`}
          />
        ))}
      </div>

      <div className="relative">
        <AnimatePresence mode="popLayout" initial={false}>
          {step === 0 && kind === null && (
            <motion.div key="pick" {...STEP_MOTION}>
              <h2 id={pickHeadingId} className="font-display text-h2 font-semibold text-text-900">
                Kim qeydiyyatdan keçir?
              </h2>
              <p className="mt-2 text-text-500">
                Uşaq hesabı, yoxsa valideyn hesabı? Növü yuxarıda seçilir; qeydiyyatdan sonra dəvət linki açılacaq.
              </p>
              <SwitchToLogin neutral onClick={() => navigate(`/giris${authQuery(next)}`)} />
            </motion.div>
          )}

          {step === 0 && kind === 'parent' && (
            <motion.form key="p0" {...STEP_MOTION} onSubmit={handleStep0Submit}>
              <h2 className="font-display text-h2 font-semibold text-text-900">Valideyn Məlumatları</h2>
              <p className="mt-2 text-text-500">Addım 1/{STEP_COUNT} — sizi necə çağıraq?</p>

              <div className="mt-7">
                <Field label="VALİDEYNİN ADI VƏ SOYADI">
                  <Input
                    value={fullName}
                    onChange={(e) => {
                      setFullName(e.target.value);
                      edited('fullName');
                    }}
                    autoComplete="name"
                    autoCapitalize="words"
                    placeholder="Ad Soyad"
                  />
                </Field>
              </div>

              <AuthError error={error} />

              <Button type="submit" full size="lg" className="mt-6">
                Növbəti <ArrowRight size={18} />
              </Button>
              <SwitchToLogin onClick={() => navigate(`/giris${authQuery(next, kind ?? undefined)}`)} />
            </motion.form>
          )}

          {step === 0 && kind === 'child' && (
            <motion.form key="c0" {...STEP_MOTION} onSubmit={handleStep0Submit}>
              <h2 className="font-display text-h2 font-semibold text-text-900">Mənim Profilim</h2>
              <p className="mt-2 text-text-500">Addım 1/{STEP_COUNT} — avatarını seç və özün haqqında yaz</p>

              <div className="mt-6 mb-5 grid grid-cols-5 gap-3 sm:grid-cols-7" role="group" aria-label="Avatar">
                {/* «Heç biri»: no avatar; the app shows the name's initials instead. */}
                <button
                  type="button"
                  onClick={() => setChildAvatar('')}
                  aria-label="Heç biri"
                  aria-pressed={childAvatar === ''}
                  title="Avatarsız — adının baş hərfləri göstərilir"
                  className={`press-deep flex aspect-square items-center justify-center rounded-sm border-2 transition-colors ${
                    childAvatar === '' ? 'border-primary bg-surface-alt' : 'border-transparent bg-surface-alt hover:bg-border-soft'
                  }`}
                >
                  <NoAvatarTileContent />
                </button>
                {avatarCopy.form.avatarOptions.map((emoji) => (
                  <button
                    type="button"
                    key={emoji}
                    onClick={() => setChildAvatar(emoji)}
                    aria-label={`Avatar ${emoji}`}
                    aria-pressed={childAvatar === emoji}
                    className={`press-deep flex aspect-square items-center justify-center rounded-sm border-2 text-xl transition-colors ${
                      childAvatar === emoji ? 'border-primary bg-surface-alt' : 'border-transparent bg-surface-alt hover:bg-border-soft'
                    }`}
                  >
                    {emoji}
                  </button>
                ))}
              </div>

              <div className="flex flex-col gap-4">
                <Field label="ADIN">
                  <Input
                    value={childName}
                    onChange={(e) => {
                      setChildName(e.target.value);
                      edited('childName');
                    }}
                    autoComplete="given-name"
                    autoCapitalize="words"
                    placeholder="Ad"
                  />
                </Field>

                <div role="group" aria-labelledby="signup-gender-label">
                  <span id="signup-gender-label" className="mb-1.5 block text-body-sm font-semibold text-text-700">
                    CİNS
                  </span>
                  <div className="flex gap-3">
                    <GenderButton selected={childGender === 'boy'} onClick={() => setChildGender('boy')}>
                      👦 Oğlan
                    </GenderButton>
                    <GenderButton selected={childGender === 'girl'} onClick={() => setChildGender('girl')}>
                      👧 Qız
                    </GenderButton>
                  </div>
                </div>

                <div role="group" aria-labelledby="signup-dob-label">
                  <span id="signup-dob-label" className="mb-1.5 block text-body-sm font-semibold text-text-700">
                    DOĞUM TARİXİ
                  </span>
                  <div className="grid grid-cols-3 gap-3">
                    <DobSelect value={dobDay} onChange={setDobDay} options={DAYS} label="Gün" />
                    <DobSelect value={dobMonth} onChange={setDobMonth} options={MONTHS_AZ} label="Ay" />
                    <DobSelect value={dobYear} onChange={setDobYear} options={YEARS} label="İl" />
                  </div>
                </div>

                <Field label="ŞƏHƏR / RAYON">
                  {(control) => (
                    <Select
                      id={control.id}
                      value={city}
                      onChange={(v) => {
                        setCity(v);
                        edited('city');
                      }}
                      size="md"
                      options={REGION_OPTIONS}
                      placeholder="Şəhər / rayon seç"
                      searchable
                      searchPlaceholder="Şəhər və ya rayon axtar…"
                    />
                  )}
                </Field>

                <SchoolField
                  value={school}
                  onChange={setSchool}
                  label="MƏKTƏB"
                  otherLabel="MƏKTƏBİN ADI"
                  hint="İstəyə bağlı — siyahıda yoxdursa, «Digər»i seç."
                />
              </div>

              <AuthError error={error} />

              <Button type="submit" full size="lg" className="mt-6">
                Növbəti <ArrowRight size={18} />
              </Button>
              <SwitchToLogin child onClick={() => navigate(`/giris${authQuery(next, kind ?? undefined)}`)} />
            </motion.form>
          )}

          {step === 1 && (
            <motion.form key={`${kind}1`} {...STEP_MOTION} onSubmit={handleStep1Submit}>
              <h2 className="font-display text-h2 font-semibold text-text-900">Hesab Təhlükəsizliyi</h2>
              <p className="mt-2 text-text-500">Addım 2/{STEP_COUNT} — e-poçt, şifrə və PIN təyin {isChild ? 'et' : 'edin'}</p>

              <div className="mt-7 flex flex-col gap-4">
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
                  />
                </Field>

                <Field label="ŞİFRƏ" hint="Min. 6 simvol">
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
                      edited('password');
                    }}
                    autoComplete="new-password"
                    placeholder="••••••••••"
                  />
                </Field>

                <Field
                  label={isChild ? 'MASTER PIN' : 'VALİDEYN PANELİ ÜÇÜN PIN'}
                  hint={
                    isChild
                      ? '4 rəqəm — paylaşılan cihazda profilini qoruyur'
                      : '4 rəqəm — Analitika panelinə daxil olmaq üçün istifadə olunacaq'
                  }
                >
                  <PinPad key={pinResetKey} length={4} dark={false} onComplete={(v) => {
                      setPinValue(v);
                      edited('pin');
                    }} />
                  {pin.length === 4 && (
                    <button
                      type="button"
                      onClick={() => {
                        setPinValue('');
                        setPinResetKey((k) => k + 1);
                      }}
                      className="mt-3 text-body-sm font-semibold text-text-700 hover:text-text-900"
                    >
                      Yenidən daxil et
                    </button>
                  )}
                </Field>
              </div>

              <label className="mt-5 flex cursor-pointer items-start gap-3">
                <input
                  type="checkbox"
                  checked={agree}
                  onChange={(e) => {
                    setAgree(e.target.checked);
                    edited('agree');
                  }}
                  className="mt-0.5 size-5 shrink-0 accent-primary"
                />
                <span className="text-body-sm text-text-500">{signup.form.termsText}</span>
              </label>

              <AuthError error={error} />

              <div className="mt-6 flex gap-3">
                <Button type="button" variant="outline" onClick={() => goToStep(0)} aria-label="Geri">
                  <ArrowLeft size={16} aria-hidden />
                </Button>
                <Button type="submit" full loading={submitting}>
                  Hesabı Yarat <ArrowRight size={18} aria-hidden />
                </Button>
              </div>

              <p className="mt-6 flex items-center justify-center gap-1.5 text-body-sm text-text-400">
                <ShieldCheck size={14} aria-hidden /> {isChild ? data.securityNoteWithPinChild : data.securityNoteWithPin}
              </p>
            </motion.form>
          )}

          {step === 2 && (
            <motion.div key="done" {...STEP_MOTION} className="text-center">
              <div className="mx-auto flex size-16 items-center justify-center rounded-full bg-success-tint text-success">
                <Check size={28} />
              </div>
              <h2 className="mt-5 font-display text-h2 font-semibold text-text-900">{isChild ? 'Hazırsan!' : 'Hazırsınız!'}</h2>
              <p className="mt-3 break-words text-text-500">
                {isChild
                  ? `${createdName}, hesabın yaradıldı.`
                  : 'Ailə hesabınız yaradıldı. İndi uşağınızı ailənizə qoşun.'}
              </p>

              <div className="mt-6 flex flex-col gap-3 text-left">
                {highlights.map((h) => (
                  <div key={h.text} className="flex items-start gap-3 rounded-sm border border-border p-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-sm bg-surface-alt text-text-700">
                      <h.icon size={17} />
                    </span>
                    <p className="text-body-sm text-text-700">{h.text}</p>
                  </div>
                ))}
              </div>

              <Button type="button" full size="lg" className="mt-7" onClick={finish}>
                Davam Et <ArrowRight size={18} />
              </Button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </AuthLayout>
  );
}

/** «sən» for a child, «siz» for a parent, neither while the kind is unknown. */
function SwitchToLogin({ onClick, child = false, neutral = false }: { onClick: () => void; child?: boolean; neutral?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mt-5 block w-full text-center text-body-sm font-semibold text-text-700 hover:text-text-900"
    >
      {neutral ? signup.form.switchTextNeutral : child ? signup.form.switchTextChild : signup.form.switchText}
    </button>
  );
}

function GenderButton({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={`press flex h-11 flex-1 items-center justify-center gap-2 rounded-sm font-semibold transition-colors ${
        selected ? 'bg-primary text-white' : 'border border-border text-text-700'
      }`}
    >
      {children}
    </button>
  );
}

function DobSelect({
  value,
  onChange,
  options,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  label: string;
}) {
  return <Select value={value} onChange={onChange} size="md" aria-label={label} options={options.map((o) => ({ value: o, label: o }))} />;
}
