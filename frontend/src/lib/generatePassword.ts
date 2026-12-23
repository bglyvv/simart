// No look-alikes (0/O, 1/l/I): the password may be read out or retyped.
const GROUPS = ['abcdefghijkmnpqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789'];
const ALL = GROUPS.join('');

/** A uniform random index below `n` (rejection sampling, no modulo bias). */
function randomBelow(n: number): number {
  const limit = 256 - (256 % n);
  const byte = new Uint8Array(1);
  do crypto.getRandomValues(byte);
  while (byte[0] >= limit);
  return byte[0] % n;
}

/** A random password with lower case, upper case and digits. */
export function generatePassword(length = 16): string {
  for (;;) {
    const password = Array.from({ length }, () => ALL[randomBelow(ALL.length)]).join('');
    if (GROUPS.every((group) => [...group].some((c) => password.includes(c)))) return password;
  }
}
