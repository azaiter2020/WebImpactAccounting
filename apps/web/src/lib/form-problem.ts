/**
 * What stops a form from being saved, and the field it is about. `field` is the id of the
 * field's input without the form's own prefix: 'date' for `je-date`, 'line-2-account' for
 * the account on line 2 (`je-line-2-account`). Left out when no single field is wrong.
 */
export interface Problem { text: string; field?: string }

/** A problem in one field, or in the form as a whole when `field` is left out. */
export const problemIn = (field: string | undefined, text: string): Problem => (field ? { text, field } : { text });
