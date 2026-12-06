import { v7 as uuidv7, v4 as uuidv4, validate as uuidValidate } from 'uuid';

declare const _uuidBrand: unique symbol;
export type UUID = string & { readonly [_uuidBrand]: 'UUID' };

export function createUuid(): UUID {
  return uuidv7() as UUID;
}

export function createUuidV4(): UUID {
  return uuidv4() as UUID;
}

export function createUuidFromString(value: string): UUID {
  if (!uuidValidate(value)) {
    throw new Error(`Invalid UUID format: ${value}`);
  }
  return value as UUID;
}

export function isValidUuid(value: string): boolean {
  return uuidValidate(value);
}

export function assertUuid(value: unknown, fieldName: string): UUID {
  if (typeof value !== 'string' || !uuidValidate(value)) {
    throw new Error(`${fieldName} must be a valid UUID`);
  }
  return value as UUID;
}

export function uuidToString(uuid: UUID): string {
  return uuid;
}

export function uuidEquals(a: UUID, b: UUID): boolean {
  return a === b;
}

export function generateEntityId(): UUID {
  return createUuid();
}

export function generateCorrelationId(): UUID {
  return createUuid();
}