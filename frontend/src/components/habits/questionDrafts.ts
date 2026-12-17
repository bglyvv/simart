import type { AdminHabitQuestion, HabitQuestionInput } from '../../lib/habitsService';

/** A question being edited in the admin form. `key`s are local only (React
 *  list keys); the backend replaces a task's questions wholesale on save. */
export interface DraftQuestion {
  key: string;
  text: string;
  options: DraftOption[];
}

export interface DraftOption {
  key: string;
  text: string;
  isCorrect: boolean;
}

let keySeq = 0;
const nextKey = () => `d${++keySeq}`;

export function emptyOption(): DraftOption {
  return { key: nextKey(), text: '', isCorrect: false };
}

export function emptyQuestion(): DraftQuestion {
  return { key: nextKey(), text: '', options: [emptyOption(), emptyOption()] };
}

export function draftsFromAdmin(questions: AdminHabitQuestion[]): DraftQuestion[] {
  return questions.map((q) => ({
    key: nextKey(),
    text: q.text,
    options: q.options.map((o) => ({ key: nextKey(), text: o.text, isCorrect: o.isCorrect })),
  }));
}

/** Trimmed, in the API's write shape. Validation is the backend's job (its
 *  400s are Azerbaijani and shown as is). */
export function draftsToInput(drafts: DraftQuestion[]): HabitQuestionInput[] {
  return drafts.map((q) => ({
    text: q.text.trim(),
    options: q.options.map((o) => ({ text: o.text.trim(), isCorrect: o.isCorrect })),
  }));
}
