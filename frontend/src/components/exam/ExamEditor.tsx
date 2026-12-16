import { useState } from 'react';
import { ArrowDown, ArrowUp, Lock, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import Modal from '../ui/Modal';
import Button from '../ui/Button';
import Switch from '../ui/Switch';
import { FIELD_BASE, FIELD_VARIANT, TEXTAREA_SIZE } from '../ui/fieldStyles';
import Input from '../ui/Input';
import Select from '../ui/Select';
import {
  createExam,
  updateExam,
  type ExamDetail,
  type ExamInput,
  type ExamKind,
  type ExamQuestion,
  type QuestionType,
} from '../../lib/examService';

// The shared field look (visible focus ring, invalid state), as in <Input>/<Textarea>.
const textareaClass = `block w-full resize-y ${FIELD_VARIANT.default} ${TEXTAREA_SIZE.md} ${FIELD_BASE}`;
const selectClass = `h-11 px-3 text-body-sm ${FIELD_VARIANT.default} ${FIELD_BASE}`;

const TYPE_LABEL: Record<QuestionType, string> = {
  single: 'Tək düzgün cavab',
  multiple: 'Bir neçə düzgün cavab',
  open: 'Açıq sual (yazılı cavab)',
};

function blankQuestion(kind: ExamKind, type: QuestionType = 'single'): ExamQuestion {
  return {
    type,
    text: '',
    points: 1,
    timeLimitSeconds: kind === 'quiz' ? 20 : undefined,
    modelAnswer: '',
    options: type === 'open' ? [] : [{ text: '', isCorrect: true }, { text: '', isCorrect: false }],
  };
}

/** Client-side check, so the form can point at the problem before saving.
 *  The backend validates the same rules and has the final word. */
function problem(kind: ExamKind, title: string, questions: ExamQuestion[]): string {
  if (!title.trim()) return 'Başlıq daxil edin.';
  if (questions.length === 0) return 'Ən azı bir sual əlavə edin.';
  for (const [i, q] of questions.entries()) {
    const n = `Sual ${i + 1}`;
    if (!q.text.trim()) return `${n}: mətn daxil edin.`;
    if (q.type === 'open') continue;
    if (q.options.some((o) => !o.text.trim())) return `${n}: boş variant var.`;
    const correct = q.options.filter((o) => o.isCorrect).length;
    if (q.type === 'single' && correct !== 1) return `${n}: bir düzgün variant seçin.`;
    if (q.type === 'multiple' && correct < 1) return `${n}: ən azı bir düzgün variant seçin.`;
    if (kind === 'exam' && (q.points < 1 || q.points > 100)) return `${n}: bal 1–100 olmalıdır.`;
  }
  return '';
}

export default function ExamEditor({
  kind,
  exam,
  token,
  onClose,
  onSaved,
}: {
  kind: ExamKind;
  /** null = a new exam/quiz. */
  exam: ExamDetail | null;
  token: string;
  onClose: () => void;
  onSaved: (exam: ExamDetail) => void;
}) {
  const [title, setTitle] = useState(exam?.title ?? '');
  const [description, setDescription] = useState(exam?.description ?? '');
  const [timeLimit, setTimeLimit] = useState(exam?.timeLimitMinutes ? String(exam.timeLimitMinutes) : '');
  const [questions, setQuestions] = useState<ExamQuestion[]>(
    exam?.questions.length ? exam.questions.map((q) => ({ ...q, options: q.options.map((o) => ({ ...o })) })) : [blankQuestion(kind)],
  );
  const [showResults, setShowResults] = useState(exam?.showResultsImmediately ?? true);
  const [revealEach, setRevealEach] = useState(exam?.quizRevealEach ?? true);
  const [revealEnd, setRevealEnd] = useState(exam?.quizRevealEnd ?? true);
  const [autoAdvance, setAutoAdvance] = useState(exam?.quizAutoAdvance ?? false);
  const [saving, setSaving] = useState(false);
  const locked = !!exam?.locked;
  const noun = kind === 'quiz' ? 'viktorina' : 'imtahan';

  const setQ = (i: number, patch: Partial<ExamQuestion>) =>
    setQuestions((qs) => qs.map((q, j) => (j === i ? { ...q, ...patch } : q)));

  function changeType(i: number, type: QuestionType) {
    const q = questions[i];
    let options = q.options;
    if (type === 'open') options = [];
    else if (q.type === 'open' || options.length < 2) options = blankQuestion(kind, type).options;
    else if (type === 'single') {
      const first = options.findIndex((o) => o.isCorrect);
      options = options.map((o, j) => ({ ...o, isCorrect: j === Math.max(first, 0) }));
    }
    setQ(i, { type, options });
  }

  function toggleCorrect(i: number, j: number) {
    const q = questions[i];
    const options = q.options.map((o, k) =>
      q.type === 'single' ? { ...o, isCorrect: k === j } : k === j ? { ...o, isCorrect: !o.isCorrect } : o,
    );
    setQ(i, { options });
  }

  function move(i: number, d: -1 | 1) {
    setQuestions((qs) => {
      const next = [...qs];
      [next[i], next[i + d]] = [next[i + d], next[i]];
      return next;
    });
  }

  async function save() {
    const msg = locked ? (title.trim() ? '' : 'Başlıq daxil edin.') : problem(kind, title, questions);
    if (msg) {
      toast.error(msg);
      return;
    }
    const minutes = timeLimit.trim() ? Number(timeLimit) : null;
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > 300)) {
      toast.error('Vaxt limiti 1–300 dəqiqə olmalıdır.');
      return;
    }
    const input: ExamInput = {
      kind,
      title: title.trim(),
      description: description.trim(),
      timeLimitMinutes: kind === 'exam' ? minutes : null,
      showResultsImmediately: showResults,
      quizRevealEach: revealEach,
      quizRevealEnd: revealEnd,
      quizAutoAdvance: autoAdvance,
      questions: questions.map((q) => ({
        type: q.type,
        text: q.text.trim(),
        points: kind === 'exam' ? q.points : 1,
        timeLimitSeconds: kind === 'quiz' ? q.timeLimitSeconds : undefined,
        modelAnswer: q.type === 'open' ? (q.modelAnswer ?? '').trim() : '',
        options: q.options.map((o) => ({ text: o.text.trim(), isCorrect: !!o.isCorrect })),
        doublePoints: kind === 'quiz' ? !!q.doublePoints : false,
      })),
    };
    setSaving(true);
    try {
      const saved = exam ? await updateExam(exam.id, input, token) : await createExam(input, token);
      toast.success(exam ? 'Yadda saxlanıldı.' : `Yeni ${noun} yaradıldı.`);
      onSaved(saved);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Yadda saxlamaq alınmadı.');
    } finally {
      setSaving(false);
    }
  }

  const totalPoints = questions.reduce((sum, q) => sum + (q.points || 0), 0);

  return (
    <Modal open onClose={onClose} size="lg" title={exam ? `${kind === 'quiz' ? 'Viktorinanı' : 'İmtahanı'} redaktə et` : `Yeni ${noun}`}>
      <div className="flex flex-col gap-4">
        {locked && (
          <div className="flex items-start gap-3 rounded-md bg-sand-tint p-4 text-body-sm text-sand-text">
            <Lock size={16} aria-hidden className="mt-0.5 shrink-0" />
            <span>
              Bu imtahana artıq başlanılıb, ona görə suallar dəyişdirilə bilməz — yalnız başlıq və təsvir. Sualları dəyişmək
              üçün siyahıda "Kopyala" ilə yeni nüsxə yaradın.
            </span>
          </div>
        )}
        <label className="block">
          <span className="mb-1.5 block text-body-sm font-semibold text-text-700">Başlıq</span>
          <Input autoComplete="off" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Başlıq" maxLength={150} />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-body-sm font-semibold text-text-700">Təsvir (istəyə bağlı)</span>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Qısa təsvir"
            rows={2}
            className={textareaClass}
          />
        </label>
        {kind === 'exam' && (
          <label className="block max-w-xs">
            <span className="mb-1.5 block text-body-sm font-semibold text-text-700">Vaxt limiti, dəqiqə (istəyə bağlı)</span>
            <Input
              value={timeLimit}
              onChange={(e) => setTimeLimit(e.target.value)}
              type="number"
              inputMode="numeric"
              min={1}
              max={300}
              placeholder="Limitsiz"
              disabled={locked}
            />
          </label>
        )}

        <div className="flex flex-col gap-2 rounded-md border border-border p-4">
          <p className="text-body-sm font-semibold text-text-900">Nəticələr</p>
          {kind === 'exam' ? (
            <Switch
                tone="success"
              checked={showResults}
              onChange={setShowResults}
              label="Təhvildən dərhal sonra nəticəni göstər"
              hint={
                showResults
                  ? 'Uşaq təhvil verən kimi balını, düzgün cavabları və XP-ni görür (açıq suallar yoxlanandan sonra).'
                  : 'Bal, düzgün cavablar, rəylər və XP gizli qalır — siz "Nəticələri elan et" düyməsini basana qədər.'
              }
            />
          ) : (
            <>
              <Switch
                tone="success"
                checked={revealEach}
                onChange={setRevealEach}
                label="Hər sualdan sonra düzgün cavabı və xalları göstər"
                hint={revealEach ? 'Kahoot kimi: hər sualdan sonra düzgün cavab və liderlər.' : 'Oyun boyu nə düzgün cavab, nə xal, nə də sıra görünür.'}
              />
              <Switch
                tone="success"
                checked={autoAdvance}
                onChange={setAutoAdvance}
                label="Vaxt bitəndə avtomatik növbəti suala keç"
                hint={
                  autoAdvance
                    ? 'Vaxt bitəndə (və ya hamı cavab verəndə) nəticə 5 saniyə göstərilir, sonra növbəti sual özü başlayır.'
                    : 'Vaxt bitəndə oyun dayanır; növbəti suala siz keçirsiniz.'
                }
              />
              <Switch
                tone="success"
                checked={revealEnd}
                onChange={setRevealEnd}
                label="Sonda nəticələri və bütün cavabları avtomatik göstər"
                hint={revealEnd ? 'Oyun bitən kimi qaliblər və hər sualın düzgün cavabı görünür.' : 'Oyun bitəndə nəticələr gizli qalır; siz ekranda "Nəticələri elan et" basanda görünür.'}
              />
            </>
          )}
        </div>

        <div className="mt-2 flex items-center justify-between">
          <h4 className="font-display text-body-lg font-semibold text-text-900">Suallar ({questions.length})</h4>
          {kind === 'exam' && <span className="text-body-sm text-text-500">Cəmi: {totalPoints} bal</span>}
        </div>

        <fieldset disabled={locked} className="flex flex-col gap-4 disabled:opacity-70">
          {questions.map((q, i) => (
            <div key={i} className="rounded-md border border-border bg-surface-alt p-4">
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <span className="flex size-8 items-center justify-center rounded-full bg-primary text-body-sm font-bold text-white">
                  {i + 1}
                </span>
                <Select
                  value={q.type}
                  onChange={(v) => changeType(i, v as QuestionType)}
                  fullWidth={false}
                  className="w-60 max-w-full"
                  aria-label="Sualın növü"
                  options={(kind === 'quiz' ? (['single', 'multiple'] as const) : (['single', 'multiple', 'open'] as const)).map((t) => ({
                    value: t,
                    label: TYPE_LABEL[t],
                  }))}
                />
                {kind === 'exam' ? (
                  <label className="flex items-center gap-2 text-body-sm text-text-700">
                    Bal
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={100}
                      value={q.points}
                      onChange={(e) => setQ(i, { points: Number(e.target.value) })}
                      className={`${selectClass} w-20 tabular-nums`}
                    />
                  </label>
                ) : (
                  <label className="flex items-center gap-2 text-body-sm text-text-700">
                    Vaxt
                    <Select
                      value={String(q.timeLimitSeconds ?? 20)}
                      onChange={(v) => setQ(i, { timeLimitSeconds: Number(v) })}
                      fullWidth={false}
                      className="w-28"
                      options={[5, 10, 20, 30, 60, 90, 120].map((s) => ({ value: String(s), label: `${s} san` }))}
                    />
                  </label>
                )}
                {kind === 'quiz' && (
                  <button
                    type="button"
                    onClick={() => setQ(i, { doublePoints: !q.doublePoints })}
                    aria-pressed={!!q.doublePoints}
                    title="Düzgün cavab iki qat xal qazandırır"
                    className={`press h-11 rounded-sm border px-3 text-body-sm font-bold transition-colors ${
                      q.doublePoints ? 'border-[#a86f00] bg-[#a86f00] text-white' : 'border-border bg-surface text-text-500 hover:text-text-900'
                    }`}
                  >
                    2× xal
                  </button>
                )}
                <div className="ml-auto flex gap-1">
                  <button
                    type="button"
                    onClick={() => move(i, -1)}
                    disabled={i === 0}
                    aria-label={`${i + 1}-ci sualı yuxarı apar`}
                    title="Yuxarı"
                    className="press flex size-10 items-center justify-center rounded-sm text-text-500 transition-colors hover:bg-surface hover:text-text-900 disabled:opacity-30"
                  >
                    <ArrowUp size={16} aria-hidden />
                  </button>
                  <button
                    type="button"
                    onClick={() => move(i, 1)}
                    disabled={i === questions.length - 1}
                    aria-label={`${i + 1}-ci sualı aşağı apar`}
                    title="Aşağı"
                    className="press flex size-10 items-center justify-center rounded-sm text-text-500 transition-colors hover:bg-surface hover:text-text-900 disabled:opacity-30"
                  >
                    <ArrowDown size={16} aria-hidden />
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuestions((qs) => qs.filter((_, j) => j !== i))}
                    disabled={questions.length === 1}
                    aria-label={`${i + 1}-ci sualı sil`}
                    title="Sualı sil"
                    className="press flex size-10 items-center justify-center rounded-sm text-error transition-colors hover:bg-error-tint disabled:opacity-30"
                  >
                    <Trash2 size={16} aria-hidden />
                  </button>
                </div>
              </div>

              <textarea
                value={q.text}
                onChange={(e) => setQ(i, { text: e.target.value })}
                placeholder="Sualın mətni"
                aria-label={`${i + 1}-ci sualın mətni`}
                rows={2}
                className={textareaClass}
              />

              {q.type === 'open' ? (
                <textarea
                  value={q.modelAnswer ?? ''}
                  onChange={(e) => setQ(i, { modelAnswer: e.target.value })}
                  placeholder="Nümunə cavab (yalnız yoxlayan görür, istəyə bağlı)"
                  aria-label="Nümunə cavab"
                  rows={2}
                  className={`${textareaClass} mt-3`}
                />
              ) : (
                <div className="mt-3 flex flex-col gap-2">
                  <p className="text-caption text-text-500">
                    {q.type === 'single' ? 'Düzgün variantı seçin.' : 'Bütün düzgün variantları işarələyin.'}
                  </p>
                  {q.options.map((o, j) => (
                    <div key={j} className="flex items-center gap-2">
                      <input
                        type={q.type === 'single' ? 'radio' : 'checkbox'}
                        name={`correct-${i}`}
                        checked={!!o.isCorrect}
                        onChange={() => toggleCorrect(i, j)}
                        aria-label={`Variant ${j + 1} düzgündür`}
                        className="size-5 shrink-0 cursor-pointer accent-success"
                      />
                      <Input
                        value={o.text}
                        onChange={(e) =>
                          setQ(i, { options: q.options.map((x, k) => (k === j ? { ...x, text: e.target.value } : x)) })
                        }
                        placeholder={`Variant ${j + 1}`}
                        aria-label={`Variant ${j + 1}`}
                        size="sm"
                        autoComplete="off"
                      />
                      <button
                        type="button"
                        onClick={() => setQ(i, { options: q.options.filter((_, k) => k !== j) })}
                        disabled={q.options.length <= 2}
                        aria-label={`Variant ${j + 1} — sil`}
                        title="Variantı sil"
                        className="press flex size-10 shrink-0 items-center justify-center rounded-sm text-text-500 transition-colors hover:bg-surface hover:text-error disabled:opacity-30"
                      >
                        <Trash2 size={15} aria-hidden />
                      </button>
                    </div>
                  ))}
                  {q.options.length < 6 && (
                    <button
                      type="button"
                      onClick={() => setQ(i, { options: [...q.options, { text: '', isCorrect: false }] })}
                      className="-ml-2 h-10 self-start rounded-sm px-2 text-body-sm font-semibold text-text-700 transition-colors hover:bg-surface hover:text-text-900"
                    >
                      + Variant əlavə et
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
          {questions.length < 100 && (
            <Button type="button" variant="secondary" onClick={() => setQuestions((qs) => [...qs, blankQuestion(kind)])}>
              <Plus size={16} aria-hidden /> Sual əlavə et
            </Button>
          )}
        </fieldset>

        <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-3">
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            Ləğv et
          </Button>
          <Button type="button" onClick={save} loading={saving}>
            Yadda saxla
          </Button>
        </div>
      </div>
    </Modal>
  );
}

