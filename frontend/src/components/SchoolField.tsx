import { useMemo, useState } from 'react';
import Field from './ui/Field';
import Input from './ui/Input';
import Select, { type SelectGroup, type SelectOption } from './ui/Select';
import type { FieldVariant } from './ui/fieldStyles';
import { regionOptions } from '../lib/regions';
import { loadSchools, useSchools, type SchoolsByRegion } from '../lib/schools';

/** The «Digər» entry's value; never stored (the typed name is). */
const OTHER = '\u0000other';
/** A placeholder row while the list loads; never selectable. */
const LOADING = '\u0000loading';
export const SCHOOL_MAX_LENGTH = 200;

const NONE: SelectOption = { value: '', label: 'Seçilməyib', sticky: true };
const OTHER_OPTION: SelectOption = { value: OTHER, label: 'Digər', sticky: true };
const LOADING_OPTION: SelectOption = { value: LOADING, label: 'Siyahı yüklənir…', disabled: true, sticky: true };

type Built = { options: Array<SelectOption | SelectGroup>; names: Set<string> };
let built: Built | null = null;

/** Every school, grouped by region in the region list's order, built once
 *  (the data never changes). */
function allSchools(data: SchoolsByRegion): Built {
  if (built) return built;
  const names = new Set<string>();
  const groups: SelectGroup[] = regionOptions()
    // The Naxçıvan MR rayons answer to "Naxçıvan MR" too, so a search for
    // "naxc" finds their schools as well as the city's.
    .flatMap((g) => g.options.map((o) => ({ region: o.value, keywords: g.label === 'Naxçıvan MR' ? g.label : undefined })))
    .filter(({ region }) => (data[region]?.length ?? 0) > 0)
    .map(({ region: r, keywords }) => ({
      label: r,
      keywords,
      options: data[r].map((s) => {
        names.add(s);
        return { value: s, label: s };
      }),
    }));
  built = { options: [NONE, ...groups, OTHER_OPTION], names };
  return built;
}

/** The optional "Məktəb" field: a searchable list of every school in the
 *  country, grouped by region, with «Seçilməyib» first and «Digər» last;
 *  «Digər» shows a text input for the name. `value` is the plain school name
 *  ('' = none). It doesn't depend on the city.
 *
 *  The list (its own chunk) loads when the browser is idle after the field
 *  mounts, or at once when the field is hovered, touched or focused. Until
 *  then a saved name still shows.
 *
 *  `layout="field"` renders labelled Fields (forms); `"inline"` renders the
 *  two controls bare, with aria-labels (compact rows). */
export default function SchoolField({
  value,
  onChange,
  label = 'Məktəb',
  otherLabel = 'Məktəbin adı',
  hint,
  variant = 'default',
  layout = 'field',
  className = '',
}: {
  value: string;
  onChange: (school: string) => void;
  label?: string;
  otherLabel?: string;
  hint?: string;
  variant?: FieldVariant;
  layout?: 'field' | 'inline';
  className?: string;
}) {
  const schools = useSchools();
  const data = schools.status === 'ready' ? allSchools(schools.data) : null;
  const trimmed = value.trim();
  const [otherPicked, setOtherPicked] = useState(false);

  // A saved name that isn't in the list was typed after «Digər».
  const showOther = otherPicked || (!!data && trimmed !== '' && !data.names.has(value));
  const selectValue = showOther ? OTHER : value;

  const options = useMemo((): Array<SelectOption | SelectGroup> => {
    if (data) return data.options;
    // Not loaded yet: keep the saved name visible and selectable.
    const saved: SelectOption[] = trimmed && !otherPicked ? [{ value, label: value }] : [];
    return schools.status === 'error' ? [NONE, ...saved, OTHER_OPTION] : [NONE, ...saved, LOADING_OPTION, OTHER_OPTION];
  }, [data, trimmed, value, otherPicked, schools.status]);

  function pick(v: string) {
    if (v === LOADING) return;
    if (v === OTHER) {
      setOtherPicked(true);
      onChange('');
    } else {
      setOtherPicked(false);
      onChange(v);
    }
  }

  // Start loading as soon as someone heads for the field.
  const warm = () => void loadSchools().catch(() => {});

  const select = (id?: string) => (
    <div onPointerEnter={warm} onPointerDown={warm} onFocusCapture={warm}>
      <Select
        id={id}
        value={selectValue}
        onChange={pick}
        options={options}
        placeholder="Məktəb seç"
        searchable
        searchPlaceholder="Məktəb və ya rayon axtar…"
        onOpen={warm}
        variant={variant}
        size={layout === 'inline' ? 'sm' : 'md'}
        aria-label={layout === 'inline' ? label : undefined}
      />
    </div>
  );

  const otherInput = (
    <Input
      variant={variant}
      size={layout === 'inline' ? 'sm' : 'md'}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      maxLength={SCHOOL_MAX_LENGTH}
      placeholder="Məktəbin adı"
      autoComplete="off"
      aria-label={layout === 'inline' ? otherLabel : undefined}
    />
  );

  if (layout === 'inline') {
    return (
      <div className={`flex min-w-0 flex-col gap-2 ${className}`}>
        {select()}
        {showOther && otherInput}
      </div>
    );
  }

  return (
    <div className={`flex flex-col gap-4 ${className}`}>
      <Field label={label} hint={hint}>
        {(control) => select(control.id)}
      </Field>
      {showOther && <Field label={otherLabel}>{otherInput}</Field>}
    </div>
  );
}
