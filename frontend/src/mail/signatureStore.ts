import { create } from 'zustand';
import copy from '../data/mail.json';
import {
  fetchSignatures,
  mailErrorCode,
  saveSignature,
  saveSignatureSettings,
  type MailErrorCode,
  type MailSignatures,
  type SignatureChoice,
  type SignatureKind,
} from '../lib/mailService';
import { isCurrentSession, mailToken } from './session';

/** The admin's own signature, the shared one, and when to use which. Writing
 *  a letter never waits for them: without them it simply has no signature. */
export const useSignatures = create<{
  data: MailSignatures | null;
  loading: boolean;
  error: MailErrorCode | null;
}>(() => ({ data: null, loading: false, error: null }));

let running: Promise<void> | null = null;

/** Never rejects. */
export function loadSignatures(): Promise<void> {
  running ??= load().finally(() => {
    running = null;
  });
  return running;
}

async function load() {
  const token = mailToken();
  useSignatures.setState({ loading: true });
  try {
    const data = await fetchSignatures(token);
    if (isCurrentSession(token)) useSignatures.setState({ data, loading: false, error: null });
  } catch (err) {
    if (isCurrentSession(token)) useSignatures.setState({ loading: false, error: mailErrorCode(err) });
  }
}

/** For a letter being opened: tries again if they never arrived. */
export function ensureSignatures() {
  if (!useSignatures.getState().data) void loadSignatures();
}

/** The next admin has a signature of their own. */
export function resetSignatures() {
  running = null;
  useSignatures.setState({ data: null, loading: false, error: null });
}

export interface SignatureChanges {
  personal?: string;
  shared?: string;
  settings?: { default: SignatureChoice; useInReplies: boolean };
}

/** Saves what changed. Each part that went through stays saved even if a later
 *  one fails. Resolves to the error, or null. */
export async function saveSignatures(changes: SignatureChanges): Promise<MailErrorCode | null> {
  const token = mailToken();
  const keep = (data: MailSignatures) => {
    if (isCurrentSession(token)) useSignatures.setState({ data, error: null });
  };
  try {
    for (const kind of ['personal', 'shared'] satisfies SignatureKind[]) {
      const text = changes[kind];
      if (text !== undefined) keep(await saveSignature(kind, text, token));
    }
    if (changes.settings) keep(await saveSignatureSettings(changes.settings, token));
    return null;
  } catch (err) {
    return mailErrorCode(err);
  }
}

/** The general texts speak of the mail server, which has no part in this. */
export function signatureError(code: MailErrorCode): string {
  if (code === 'invalid') return copy.signatures.errors.invalid;
  if (code === 'offline' || code === 'forbidden' || code === 'unauthorized') return copy.errors[code];
  return copy.signatures.errors.unavailable;
}
