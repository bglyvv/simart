import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import TeacherShell from '../components/TeacherShell';
import Topbar from '../components/Topbar';
import Card from '../components/ui/Card';
import Button from '../components/ui/Button';
import Input from '../components/ui/Input';
import Field from '../components/ui/Field';
import { useOpenMobileMenu } from '../components/AdminShell';
import { useTeacherStore } from '../store/useTeacherStore';
import { changeTeacherPassword } from '../lib/teacherService';

/** /muellim/sifre — a teacher replaces the starting password the admin set. */
export default function TeacherPasswordPage() {
  const openMenu = useOpenMobileMenu();
  const token = useTeacherStore((s) => s.teacher?.token ?? '');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [saving, setSaving] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next !== repeat) {
      toast.error('Yeni şifrələr eyni deyil.');
      return;
    }
    setSaving(true);
    try {
      await changeTeacherPassword(current, next, token);
      toast.success('Şifrə dəyişdirildi.');
      setCurrent('');
      setNext('');
      setRepeat('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Alınmadı.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <TeacherShell>
      <Topbar title="Şifrə" subtitle="Admin verdiyi ilkin şifrəni dəyişin" onMenuClick={openMenu} />
      <div className="p-4 sm:p-8">
        <Card padding="lg" className="max-w-md">
          <form onSubmit={submit} className="flex flex-col gap-4">
            <Field label="Cari şifrə">
              <Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
            </Field>
            <Field label="Yeni şifrə" hint="Ən azı 8 simvol">
              <Input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
            </Field>
            <Field label="Yeni şifrə (təkrar)">
              <Input type="password" value={repeat} onChange={(e) => setRepeat(e.target.value)} autoComplete="new-password" />
            </Field>
            <Button type="submit" disabled={saving || !current || next.length < 8}>
              {saving ? 'Saxlanılır...' : 'Şifrəni dəyiş'}
            </Button>
          </form>
        </Card>
      </div>
    </TeacherShell>
  );
}
