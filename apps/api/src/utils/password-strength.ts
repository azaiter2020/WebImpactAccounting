/**
 * Passwords that are long enough but easy to guess: made from the person's own
 * email address, from a word every password list starts with, or from a run of
 * one character, a counting sequence or a keyboard row. Checked here, with no
 * outside service, wherever a person chooses their own password.
 */
export type GuessableReason = 'password_from_email' | 'password_common_word' | 'password_pattern';

const COMMON_WORDS = [
  'password', 'qwerty', 'letmein', 'welcome', 'administrator', 'admin', 'iloveyou', 'monkey', 'dragon', 'football',
  'baseball', 'sunshine', 'princess', 'master', 'login', 'changeme', 'secret', 'default', 'test', 'impact', 'lebanon', 'beirut',
];
const KEYBOARD_ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', 'azertyuiop', 'qsdfghjklm', 'wxcvbn'];

/** Letters a password writer swaps in for others: p@ssw0rd reads as password. */
const unleet = (s: string) => s.replace(/[@4]/g, 'a').replace(/3/g, 'e').replace(/[1!|]/g, 'i').replace(/0/g, 'o').replace(/[$5]/g, 's').replace(/7/g, 't');

/** Whether the text is made of steps of one (abcd, 4321) for most of its length. */
function counting(text: string): boolean {
  if (text.length < 4) return false;
  let steps = 0;
  for (let i = 1; i < text.length; i += 1) {
    if (Math.abs(text.charCodeAt(i) - text.charCodeAt(i - 1)) <= 1) steps += 1;
  }
  return steps >= (text.length - 1) * 0.8;
}

/** Removes every keyboard-row run of four or more (forwards or backwards) from the text. */
function withoutKeyboardRuns(text: string): string {
  let rest = text;
  for (const row of KEYBOARD_ROWS) {
    for (const line of [row, [...row].reverse().join('')]) {
      for (let len = line.length; len >= 4; len -= 1) {
        for (let at = 0; at + len <= line.length; at += 1) rest = rest.split(line.slice(at, at + len)).join('');
      }
    }
  }
  return rest;
}

/** What a person is told when their chosen password is refused. */
export const GUESSABLE_MESSAGE: Record<GuessableReason, string> = {
  password_from_email: 'Choose a password that does not contain your email address',
  password_common_word: 'Choose a password that is not built on a common word such as "password"',
  password_pattern: 'Choose a password that is not one repeated character, a sequence or a keyboard row',
};

/** Why a password would be easy to guess, or null when it is not. */
export function guessablePassword(password: string, email: string | null | undefined): GuessableReason | null {
  const lower = password.toLowerCase();
  const local = (email ?? '').toLowerCase().split('@')[0] ?? '';
  const parts = [local, ...local.split(/[._+-]+/)].filter((p) => p.length >= 4);
  if (parts.some((p) => lower.includes(p))) return 'password_from_email';

  // Read both as written and with swapped letters put back (p@ssw0rd), since digits after a word are not letters.
  for (const letters of [lower.replace(/[^a-z]/g, ''), unleet(lower).replace(/[^a-z]/g, '')]) {
    for (const word of COMMON_WORDS) {
      if (letters.includes(word) && letters.replace(word, '').length <= 3) return 'password_common_word';
    }
  }

  if (new Set(lower).size <= 3) return 'password_pattern';
  if (counting(lower)) return 'password_pattern';
  if (withoutKeyboardRuns(lower).replace(/[^a-z0-9]/g, '').length <= 3) return 'password_pattern';
  return null;
}
