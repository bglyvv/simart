import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import AuthLayout, { AuthError } from '../components/AuthLayout';
import Button from '../components/ui/Button';
import Field from '../components/ui/Field';
import Input from '../components/ui/Input';
import Select from '../components/ui/Select';
import { useAppStore } from '../store/useAppStore';
import { addChildAccount } from '../lib/identityService';
import { MONTHS_AZ, toIsoDate } from '../lib/dob';
import data from '../data/familyAuth.json';

const { addChild } = data;

const DAYS = Array.from({ length: 31 }, (_, i) => String(i + 1));
const CURRENT_YEAR = new Date().getFullYear();
const YEARS = Array.from({ length: 15 }, (_, i) => String(CURRENT_YEAR - 2 - i));

export default function AddChildPage() {
  const navigate = useNavigate();
  const parent = useAppStore((s) => s.parent);
  const addChildToStore = useAppStore((s) => s.addChild);

  const [avatar, setAvatar] = useState(addChild.form.selectedAvatar);
  const [name, setName] = useState('');
  const [gender, setGender] = useState<'boy' | 'girl'>('boy');
  const [dobDay, setDobDay] = useState('15');
  const [dobMonth, setDobMonth] = useState('İyul');
  const [dobYear, setDobYear] = useState(String(CURRENT_YEAR - 6));
  const [city, setCity] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || !city.trim()) {
      setError('Uşağın adını və şəhəri daxil edin.');
      return;
    }
    setError('');
    const age = Math.max(0, CURRENT_YEAR - Number(dobYear));
    let childId: string | null = null;

    // Only families created through the real signup flow have a familyId (and
    // the bearer token the backend now requires) to attach a child to — a
    // child added without one (the "davam edə bilərsən" path below) stays
    // local-only, same as before this was wired up.
    if (parent?.familyId) {
      setSubmitting(true);
      try {
        const isoDateOfBirth = toIsoDate(dobDay, dobMonth, dobYear);
        const result = await addChildAccount(
          {
            familyId: parent.familyId,
            name: name.trim(),
            avatarEmoji: avatar,
            gender,
            dateOfBirth: isoDateOfBirth,
            city: city.trim(),
          },
          parent.token,
        );
        childId = result.childId;
      } catch {
        // The backend's add-child errors are English; never show them here.
        setError('Uşaq profili yaradıla bilmədi. Yenidən cəhd edin.');
        setSubmitting(false);
        return;
      }
      setSubmitting(false);
    }

    addChildToStore({ childId, name: name.trim(), avatar, gender, dobDay, dobMonth, dobYear, city: city.trim(), age });
    toast.success(`${name.trim()} üçün profil yaradıldı! ✨`);
    navigate('/aile-qapisi');
  }

  return (
    <AuthLayout eyebrow="Ailə Profili" title={addChild.title} description={addChild.description}>
      <form onSubmit={handleSubmit}>
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="-ml-2 mb-3 flex min-h-11 items-center gap-2 rounded-sm px-2 text-body-sm font-semibold text-text-500 transition-colors hover:text-text-900"
        >
          <ArrowLeft size={16} aria-hidden /> Geri
        </button>

        <h2 className="font-display text-h2 font-semibold text-text-900">{addChild.form.title}</h2>
        <p className="mt-2 mb-7 text-text-500">{addChild.form.subtitle}</p>

        <div className="mb-7 grid grid-cols-4 gap-3 sm:grid-cols-6">
          {addChild.form.avatarOptions.map((emoji) => (
            <button
              type="button"
              key={emoji}
              onClick={() => setAvatar(emoji)}
              aria-label={`Avatar ${emoji}`}
              aria-pressed={avatar === emoji}
              className={`press-deep flex aspect-square items-center justify-center rounded-sm border-2 text-2xl transition-colors sm:text-3xl ${
                avatar === emoji ? 'border-primary bg-surface-alt' : 'border-transparent bg-surface-alt hover:bg-border-soft'
              }`}
            >
              {emoji}
            </button>
          ))}
        </div>

        <div className="flex flex-col gap-4">
          <Field label="UŞAĞIN ADI">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
              autoCapitalize="words"
              placeholder="Uşağın adı"
            />
          </Field>

          <div role="group" aria-labelledby="add-child-gender-label">
            <span id="add-child-gender-label" className="mb-1.5 block text-body-sm font-semibold text-text-700">
              CİNS
            </span>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setGender('boy')}
                aria-pressed={gender === 'boy'}
                className={`press flex h-12 flex-1 items-center justify-center gap-2 rounded-sm font-semibold transition-colors ${
                  gender === 'boy' ? 'bg-primary text-white' : 'border border-border text-text-700'
                }`}
              >
                👦 Oğlan
              </button>
              <button
                type="button"
                onClick={() => setGender('girl')}
                aria-pressed={gender === 'girl'}
                className={`press flex h-12 flex-1 items-center justify-center gap-2 rounded-sm font-semibold transition-colors ${
                  gender === 'girl' ? 'bg-primary text-white' : 'border border-border text-text-700'
                }`}
              >
                👧 Qız
              </button>
            </div>
          </div>

          <div role="group" aria-labelledby="add-child-dob-label">
            <span id="add-child-dob-label" className="mb-1.5 block text-body-sm font-semibold text-text-700">
              DOĞUM TARİXİ
            </span>
            <div className="grid grid-cols-3 gap-3">
              <DobSelect value={dobDay} onChange={setDobDay} options={DAYS} label="Gün" />
              <DobSelect value={dobMonth} onChange={setDobMonth} options={MONTHS_AZ} label="Ay" />
              <DobSelect value={dobYear} onChange={setDobYear} options={YEARS} label="İl" />
            </div>
          </div>

          <Field label="ŞƏHƏR / REGİON">
            <Input
              value={city}
              onChange={(e) => setCity(e.target.value)}
              autoComplete="address-level2"
              placeholder="Şəhər adı"
            />
          </Field>
        </div>

        <AuthError error={error} />
        {!parent && (
          <p className="mt-4 rounded-sm bg-sand-tint px-4 py-2.5 text-body-sm font-medium text-sand-text">
            Qeyd: valideyn hesabı yaradılmayıb, amma davam edə bilərsən.
          </p>
        )}

        {/* No sample name: a generic label until the parent types the child's name. */}
        <Button type="submit" variant="success" full size="lg" className="mt-6" loading={submitting}>
          <span className="min-w-0 truncate">
            {name.trim() ? addChild.form.ctaNamed.replace('{name}', name.trim()) : addChild.form.cta.replace(' ✨', '')}
          </span>
          <Sparkles size={18} aria-hidden className="shrink-0" />
        </Button>
      </form>
    </AuthLayout>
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
  return <Select value={value} onChange={onChange} size="lg" aria-label={label} options={options.map((o) => ({ value: o, label: o }))} />;
}
