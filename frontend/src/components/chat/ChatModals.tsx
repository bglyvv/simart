import { useEffect, useMemo, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { toast } from 'sonner';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import Input from '../ui/Input';
import { ChildAvatar, TeacherAvatar } from './ChatAvatars';
import {
  childTeachers,
  createGroup,
  openDirect,
  teacherStudents,
  updateGroup,
  type ChatClass,
  type ChatStudent,
  type ChatTeacher,
  type Conversation,
  type Viewer,
} from '../../lib/chatService';

const norm = (s: string) => s.toLocaleLowerCase('az');

function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative">
      <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-text-400" />
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="h-11 pl-9" />
    </div>
  );
}

/** Start a one-to-one chat: a teacher picks a student from their classes, a
 *  student picks one of their teachers. */
export function NewChatModal({
  viewer,
  onClose,
  onOpened,
}: {
  viewer: Viewer;
  onClose: () => void;
  onOpened: (c: Conversation) => void;
}) {
  const isTeacher = viewer.kind === 'teacher';
  const [students, setStudents] = useState<ChatStudent[] | null>(null);
  const [teachers, setTeachers] = useState<ChatTeacher[] | null>(null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState('');

  useEffect(() => {
    let cancelled = false;
    if (isTeacher) {
      teacherStudents(viewer)
        .then((r) => !cancelled && setStudents(r.students))
        .catch((e) => toast.error(e.message));
    } else {
      childTeachers(viewer)
        .then((r) => !cancelled && setTeachers(r))
        .catch((e) => toast.error(e.message));
    }
    return () => {
      cancelled = true;
    };
  }, [viewer, isTeacher]);

  const people = isTeacher
    ? (students ?? []).map((s) => ({ id: s.childId, name: s.name, sub: s.classNames.join(', '), avatar: s.avatarEmoji }))
    : (teachers ?? []).map((t) => ({ id: t.teacherId, name: t.name, sub: t.classNames.join(', '), avatar: '' }));
  const loaded = isTeacher ? students !== null : teachers !== null;
  const shown = people.filter((p) => norm(p.name).includes(norm(query.trim())));

  async function pick(id: string) {
    setBusy(id);
    try {
      onOpened(await openDirect(viewer, id));
    } catch (e) {
      toast.error((e as Error).message);
      setBusy('');
    }
  }

  return (
    <Modal open onClose={onClose} title="Yeni söhbət">
      <div className="flex flex-col gap-3">
        <SearchBox value={query} onChange={setQuery} placeholder={isTeacher ? 'Şagird axtar' : 'Müəllim axtar'} />
        <div className="scrollbar-thin -mx-2 max-h-80 overflow-y-auto">
          {!loaded ? (
            <p className="p-4 text-center text-body-sm text-text-500">Yüklənir...</p>
          ) : people.length === 0 ? (
            <p className="p-4 text-center text-body-sm text-text-500">
              {isTeacher
                ? 'Siniflərinizdə hələ şagird yoxdur. Valideynlər sinif kodu ilə qoşulduqdan sonra burada görünəcəklər.'
                : 'Hələ heç bir sinfə qoşulmamısınız. Valideyniniz Tənzimləmələrdə sinif kodunu daxil edə bilər.'}
            </p>
          ) : shown.length === 0 ? (
            <p className="p-4 text-center text-body-sm text-text-500">Heç kim tapılmadı.</p>
          ) : (
            shown.map((p) => (
              <button
                key={p.id}
                onClick={() => pick(p.id)}
                disabled={!!busy}
                className="flex w-full items-center gap-3 rounded-sm px-2 py-2.5 text-left hover:bg-surface-alt disabled:opacity-60"
              >
                {isTeacher ? <ChildAvatar emoji={p.avatar} /> : <TeacherAvatar />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-semibold text-text-900">{p.name}</span>
                  {p.sub && <span className="block truncate text-caption text-text-500">{p.sub}</span>}
                </span>
                {busy === p.id && <span className="text-caption text-text-500">Açılır...</span>}
              </button>
            ))
          )}
        </div>
      </div>
    </Modal>
  );
}

/** Create a group, or edit one (name, who may write, students). Teacher only. */
export function GroupModal({
  viewer,
  group,
  onClose,
  onSaved,
}: {
  viewer: Viewer;
  group?: Conversation;
  onClose: () => void;
  onSaved: (c: Conversation) => void;
}) {
  const [title, setTitle] = useState(group?.title ?? '');
  const [teacherOnly, setTeacherOnly] = useState(group?.teacherOnly ?? false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(group?.members.map((m) => m.childId) ?? []));
  const [roster, setRoster] = useState<{ classes: ChatClass[]; students: ChatStudent[] } | null>(null);
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    teacherStudents(viewer)
      .then((r) => !cancelled && setRoster(r))
      .catch((e) => toast.error(e.message));
    return () => {
      cancelled = true;
    };
  }, [viewer]);

  const shown = useMemo(
    () => (roster?.students ?? []).filter((s) => norm(s.name).includes(norm(query.trim()))),
    [roster, query],
  );

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleClass(cl: ChatClass) {
    setSelected((prev) => {
      const next = new Set(prev);
      const all = cl.childIds.every((id) => next.has(id));
      cl.childIds.forEach((id) => (all ? next.delete(id) : next.add(id)));
      return next;
    });
  }

  async function save() {
    setSaving(true);
    const input = { title, teacherOnly, childIds: [...selected] };
    try {
      const saved = group ? await updateGroup(viewer, group.id, input) : await createGroup(viewer, input);
      toast.success(group ? 'Qrup yeniləndi.' : 'Qrup yaradıldı.');
      onSaved(saved);
    } catch (e) {
      toast.error((e as Error).message);
      setSaving(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={group ? 'Qrupu redaktə et' : 'Yeni qrup'} size="lg">
      <div className="flex flex-col gap-5">
        <label className="flex flex-col gap-1.5">
          <span className="text-body-sm font-semibold text-text-900">Qrupun adı</span>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={60} placeholder="Qrupun adı" />
        </label>

        <label className="flex cursor-pointer items-start gap-3">
          <button
            type="button"
            role="switch"
            aria-checked={teacherOnly}
            onClick={() => setTeacherOnly(!teacherOnly)}
            className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors ${teacherOnly ? 'bg-success' : 'bg-border'}`}
          >
            <span className={`absolute top-0.5 size-5 rounded-full bg-white shadow transition-all ${teacherOnly ? 'left-[22px]' : 'left-0.5'}`} />
          </button>
          <span className="flex flex-col">
            <span className="text-body-sm font-medium text-text-900">Yalnız müəllim yaza bilər</span>
            <span className="text-caption text-text-500">Elanlar üçün: şagirdlər mesajları oxuyur, amma yaza bilmir.</span>
          </span>
        </label>

        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <span className="text-body-sm font-semibold text-text-900">Şagirdlər</span>
            <span className="text-caption text-text-500">{selected.size} seçilib</span>
          </div>
          {roster === null ? (
            <p className="text-body-sm text-text-500">Yüklənir...</p>
          ) : roster.students.length === 0 ? (
            <p className="rounded-sm bg-surface-alt p-4 text-body-sm text-text-700">
              Siniflərinizdə hələ şagird yoxdur. Valideynlər sinif kodu ilə qoşulduqdan sonra qrup yarada bilərsiniz.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                {roster.classes.map((cl) => {
                  const all = cl.childIds.every((id) => selected.has(id));
                  return (
                    <button
                      key={cl.id}
                      type="button"
                      onClick={() => toggleClass(cl)}
                      className={`rounded-full border px-3 py-1.5 text-body-sm font-semibold transition-colors ${
                        all ? 'border-primary bg-primary text-white' : 'border-border bg-surface text-text-700 hover:bg-surface-alt'
                      }`}
                    >
                      {all ? '✓ ' : '+ '}
                      {cl.name} ({cl.childIds.length})
                    </button>
                  );
                })}
              </div>
              <SearchBox value={query} onChange={setQuery} placeholder="Şagird axtar" />
              <div className="scrollbar-thin grid max-h-72 gap-1 overflow-y-auto sm:grid-cols-2">
                {shown.map((s) => {
                  const on = selected.has(s.childId);
                  return (
                    <button
                      key={s.childId}
                      type="button"
                      onClick={() => toggle(s.childId)}
                      aria-pressed={on}
                      className={`flex items-center gap-3 rounded-sm border px-3 py-2 text-left transition-colors ${
                        on ? 'border-primary bg-surface-alt' : 'border-transparent hover:bg-surface-alt'
                      }`}
                    >
                      <ChildAvatar emoji={s.avatarEmoji} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body-sm font-semibold text-text-900">{s.name}</span>
                        <span className="block truncate text-caption text-text-500">{s.classNames.join(', ')}</span>
                      </span>
                      <span
                        className={`flex size-5 shrink-0 items-center justify-center rounded border ${
                          on ? 'border-primary bg-primary text-white' : 'border-border'
                        }`}
                      >
                        {on && <Check size={13} strokeWidth={3} />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <Button variant="outline" onClick={onClose}>
            Ləğv et
          </Button>
          <Button onClick={save} disabled={saving || !title.trim() || selected.size === 0}>
            {saving ? 'Saxlanılır...' : group ? 'Yadda saxla' : 'Qrupu yarat'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** A small "are you sure" popup for removing a group or a message. */
export function ConfirmModal({
  title,
  text,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  title: string;
  text: string;
  confirmLabel: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal open onClose={onClose} title={title}>
      <p className="text-body text-text-700">{text}</p>
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          Ləğv et
        </Button>
        <Button
          variant="danger"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onConfirm();
              onClose();
            } catch (e) {
              toast.error((e as Error).message);
              setBusy(false);
            }
          }}
        >
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}

