import { describe, expect, it } from 'vitest';
import { guessablePassword } from './password-strength';

describe('guessable passwords', () => {
  it('refuses one made from the email address', () => {
    expect(guessablePassword('maya.haddad2026!', 'maya.haddad@example.com')).toBe('password_from_email');
    expect(guessablePassword('Haddad-Is-Great-9', 'maya.haddad@example.com')).toBe('password_from_email');
  });

  it('refuses a common word dressed up with digits, symbols or swapped letters', () => {
    expect(guessablePassword('Password1234', null)).toBe('password_common_word');
    expect(guessablePassword('P@ssw0rd!2026', null)).toBe('password_common_word');
    expect(guessablePassword('welcome123456', null)).toBe('password_common_word');
    expect(guessablePassword('Beirut2026!!!', null)).toBe('password_common_word');
  });

  it('refuses runs, counting sequences and keyboard rows', () => {
    expect(guessablePassword('aaaaaaaaaaaa', null)).toBe('password_pattern');
    expect(guessablePassword('121212121212', null)).toBe('password_pattern');
    expect(guessablePassword('123456789012', null)).toBe('password_pattern');
    expect(guessablePassword('abcdefghijkl', null)).toBe('password_pattern');
    expect(guessablePassword('qwertyuiop12', null)).toBe('password_pattern');
    expect(guessablePassword('asdfghjkl;123', null)).toBe('password_pattern');
    expect(guessablePassword('zxcvbnm!@#$%^', null)).toBe('password_pattern');
  });

  it('takes passwords that are none of these', () => {
    expect(guessablePassword('cedar-river-lamp-42', 'maya.haddad@example.com')).toBeNull();
    expect(guessablePassword('Tq7#vLm2!xZp', 'ali@example.com')).toBeNull();
    expect(guessablePassword('correct horse battery staple', null)).toBeNull();
    // A short email part (under four letters) is not looked for.
    expect(guessablePassword('ali-river-lamp-42', 'ali@example.com')).toBeNull();
  });
});
