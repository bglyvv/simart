import copy from '../data/mail.json';
import type { SignatureKind } from '../lib/mailService';

/** Where a signature sits in a letter's plain text:
 *
 *      the letter
 *
 *      --␠            (the usual mark; other mail programs know it too)
 *      Ad Soyad
 *
 *      23 dekabr 2026, … yazdı:   (the original, in a reply)
 *
 *  Everything here works on the text itself, because the user can edit all of
 *  it. A signature is only ever replaced or removed while it is still exactly
 *  what was put in. */

export interface Signature {
  kind: SignatureKind;
  text: string;
}

export const MAX_SIGNATURE = 2000;
export const MAX_SIGNATURE_LINES = 20;

/** As the server keeps it. */
export function cleanSignature(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '')
    .replace(/[^\S\n]+$/gm, '')
    .trimEnd();
}

export const signatureLength = (text: string) => [...text].length;
export const signatureLines = (text: string) => (text ? text.split('\n').length : 0);

const MARK = '-- ';

/** Index of the first line for which `is` holds, or -1. */
function findLine(text: string, is: (line: string, next: string | undefined) => boolean): number {
  const lines = text.split('\n');
  let at = 0;
  for (let i = 0; i < lines.length; i++) {
    if (is(lines[i], lines[i + 1])) return at;
    at += lines[i].length + 1;
  }
  return -1;
}

/** The forwarded letter is someone's text, with a signature of its own maybe,
 *  even one of ours. Quoted replies need no such care: every line has a ">". */
function ownPart(text: string): string {
  const at = findLine(text, (line) => line === copy.compose.forwardHeader);
  return at < 0 ? text : text.slice(0, at);
}

const WROTE_END = copy.compose.wrote.split('{who}')[1];

/** Where the original starts; the end of the text if there is none. */
function originalStart(text: string): number {
  const at = findLine(
    text,
    (line, next) => line === copy.compose.forwardHeader || (line.endsWith(WROTE_END) && !!next?.startsWith('>') && !line.startsWith('>')),
  );
  return at < 0 ? text.length : at;
}

interface Placed extends Signature {
  markAt: number;
  textAt: number;
  end: number;
}

function placed(text: string, candidates: Signature[]): Placed | null {
  const own = ownPart(text);
  for (const signature of candidates) {
    if (!signature.text) continue;
    for (const mark of own.matchAll(/^-- ?$/gm)) {
      const textAt = mark.index + mark[0].length + 1;
      const end = textAt + signature.text.length;
      if (own.startsWith(signature.text, textAt) && (end === own.length || own[end] === '\n')) {
        return { ...signature, markAt: mark.index, textAt, end };
      }
    }
  }
  return null;
}

/** `edited`: something is there that is no longer ours to replace. */
export type SignatureState = SignatureKind | 'none' | 'edited';

/** `candidates`: what may be in the letter, the likeliest first. */
export function signatureState(text: string, candidates: Signature[]): SignatureState {
  const found = placed(text, candidates);
  if (found) return found.kind;
  const own = `\n${ownPart(text)}\n`;
  if (/\n-- ?\n/.test(own)) return 'edited';
  // The mark was deleted but the signature wasn't.
  return candidates.some((c) => c.text && own.includes(`\n${c.text}\n`)) ? 'edited' : 'none';
}

/** The text with `signature` in place of the current one; null takes it out.
 *  An edited signature is left as it is. */
export function putSignature(text: string, candidates: Signature[], signature: Signature | null): string {
  const now = placed(text, candidates);
  if (now) {
    if (signature?.text) return text.slice(0, now.textAt) + signature.text + text.slice(now.end);
    // With the blank line that came with it.
    return text.slice(0, now.markAt).replace(/\n{1,2}$/, '') + text.slice(now.end);
  }
  if (!signature?.text || signatureState(text, candidates) === 'edited') return text;
  const at = originalStart(text);
  const before = text.slice(0, at);
  const gap = before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const after = text.slice(at);
  return `${before}${gap}${MARK}\n${signature.text}${after ? `\n\n${after}` : ''}`;
}
