/**
 * SQL for the name a person is shown by, as a scalar subquery on the user a column holds:
 * their profile first and last name, else their email; null when the column is null.
 */
export const personNameSql = (column: string) =>
  `(SELECT COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email) FROM "user" u WHERE u.id = ${column})`;
