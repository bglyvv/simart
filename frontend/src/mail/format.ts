import copy from '../data/mail.json';
import { formatAzTime } from '../lib/date';
import type { MailAddress } from '../lib/mailService';

/** Fills `{name}` slots in a mail.json text. */
export function fill(text: string, values: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (slot, key: string) => (key in values ? String(values[key]) : slot));
}

function sameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** List rows: the time today, "12 dek" this year, "12.03.2025" before that. */
export function shortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  if (sameDay(date, now)) return formatAzTime(date);
  if (date.getFullYear() === now.getFullYear()) return `${date.getDate()} ${copy.months[date.getMonth()]}`;
  return `${String(date.getDate()).padStart(2, '0')}.${String(date.getMonth() + 1).padStart(2, '0')}.${date.getFullYear()}`;
}

/** "23 dekabr 2026, 10:39" */
export function longDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getDate()} ${copy.monthsLong[date.getMonth()]} ${date.getFullYear()}, ${formatAzTime(date)}`;
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.0', '').replace('.', ',')} MB`;
}

/** The name to show or send for an address, or ''. Anyone can put anything in
 *  their name, so one that looks like an e-mail address ("director@bank.az"
 *  <someone@else>) is dropped, and the real address is seen instead. The same
 *  goes for invisible characters that reorder the text around them. */
export function safeName(address: MailAddress): string {
  // eslint-disable-next-line no-control-regex
  const name = address.name.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/[\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, '').trim();
  return /[@\uff20\ufe6b]/.test(name) ? '' : name;
}

export function displayName(address: MailAddress): string {
  return safeName(address) || address.email;
}

/** "Ad Soyad <ad@example.com>", or just the address. For people to read. */
export function fullAddress(address: MailAddress): string {
  const name = safeName(address);
  return name ? `${name} <${address.email}>` : address.email;
}

/** The same for the server: the name is quoted, so a comma, a dot or a quote
 *  in it can't be read as part of the address. */
export function mailboxString(address: MailAddress): string {
  const name = safeName(address);
  return name ? `"${name.replace(/["\\]/g, '\\$&')}" <${address.email}>` : address.email;
}

export function sameEmail(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

export function isEmail(value: string): boolean {
  return value.length <= 254 && EMAIL.test(value);
}

function unquoted(name: string): string {
  return /^".*"$/.test(name) ? name.slice(1, -1).replace(/\\(.)/g, '$1') : name;
}

/** Splits typed or pasted text into addresses: "a@x.az, Ad Soyad <b@y.az>;
 *  c@z.az". A comma inside quotes belongs to the name. Anything that isn't an address is kept as it is, so it shows up
 *  as an invalid chip instead of vanishing. */
export function parseAddresses(input: string): MailAddress[] {
  return (input.match(/(?:"(?:[^"\\\n]|\\.)*"|[^,;\n\t])+/g) ?? [])
    .map((part) => part.trim())
    .filter(Boolean)
    .flatMap((part) => {
      const named = /^(.*?)<([^<>]+)>$/.exec(part);
      if (named) return [{ name: unquoted(named[1].trim()), email: named[2].trim() }];
      const words = part.split(/\s+/);
      // "a@x.az b@y.az" is two addresses; "Ad Soyad" is one mistake.
      return words.every(isEmail) ? words.map((email) => ({ name: '', email })) : [{ name: '', email: part }];
    });
}
