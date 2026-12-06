declare const _emailBrand: unique symbol;
export type Email = string & { readonly [_emailBrand]: 'Email' };

const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

export function createEmail(value: string): Email {
  const normalized = value.trim().toLowerCase();
  if (!EMAIL_REGEX.test(normalized)) {
    throw new Error(`Invalid email format: ${value}`);
  }
  if (normalized.length > 254) {
    throw new Error('Email exceeds maximum length of 254 characters');
  }
  return normalized as Email;
}

export function isValidEmail(value: string): boolean {
  try {
    createEmail(value);
    return true;
  } catch {
    return false;
  }
}

export function assertEmail(value: unknown, fieldName: string): Email {
  if (typeof value !== 'string') {
    throw new Error(`${fieldName} must be a string`);
  }
  return createEmail(value);
}