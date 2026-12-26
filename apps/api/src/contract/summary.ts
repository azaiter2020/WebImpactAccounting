/**
 * The published API contract (T-016): a compact summary of the OpenAPI description
 * that clients rely on, one entry per operation, and the rules for what breaks them.
 *
 * For each operation it keeps the path, query and header parameters (required or not),
 * every request body field (required or not, nested fields as `lines[].accountId`) and,
 * for each response status, the fields the response always has. Descriptions, formats
 * and limits are left out: changing them is not what breaks a client.
 */

type Schema = {
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
  $ref?: string;
};

type Parameter = { in: string; name: string; required?: boolean };
type Operation = {
  parameters?: Parameter[];
  requestBody?: { required?: boolean; content?: Record<string, { schema?: Schema }> };
  responses?: Record<string, { content?: Record<string, { schema?: Schema }> }>;
};
export type OpenApi = { paths: Record<string, Record<string, Operation>> };

export type OperationContract = {
  /** `name` or `name?` per path, query and header parameter, sorted. */
  parameters: string[];
  /** Request body fields: `field` when required, `field?` when optional; `(body)` alone when the body has no fields. */
  body: string[] | null;
  /** Per response status, the fields every such response carries. */
  responses: Record<string, string[]>;
};
export type Contract = Record<string, OperationContract>;

const METHODS = ['get', 'put', 'post', 'patch', 'delete'];
const MAX_DEPTH = 6;

/** Every field of a schema with whether it is always there, nested fields dotted, array items as `[]`. */
function fields(schema: Schema | undefined, prefix = '', depth = 0, out = new Map<string, boolean>(), required = true): Map<string, boolean> {
  if (!schema || depth > MAX_DEPTH) return out;
  for (const part of schema.allOf ?? []) fields(part, prefix, depth, out, required);
  const branches = schema.anyOf ?? schema.oneOf;
  if (branches) {
    // A field of a union is always there only when every branch has it.
    const maps = branches.map((b) => fields(b, prefix, depth, new Map(), required));
    for (const key of new Set(maps.flatMap((m) => [...m.keys()]))) {
      const always = maps.every((m) => m.get(key) === true);
      out.set(key, (out.get(key) ?? false) || always);
    }
  }
  if (schema.items) fields(schema.items, `${prefix}[]`, depth + 1, out, required);
  for (const [name, child] of Object.entries(schema.properties ?? {})) {
    const path = prefix ? `${prefix}.${name}` : name;
    const isRequired = required && (schema.required ?? []).includes(name);
    out.set(path, (out.get(path) ?? false) || isRequired);
    fields(child, path, depth + 1, out, isRequired);
  }
  return out;
}

const jsonSchemaOf = (content: Record<string, { schema?: Schema }> | undefined) =>
  content?.['application/json']?.schema ?? Object.values(content ?? {})[0]?.schema;

export function contractOf(spec: OpenApi): Contract {
  const contract: Contract = {};
  for (const path of Object.keys(spec.paths).sort()) {
    const item = spec.paths[path]!;
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      const parameters = (op.parameters ?? [])
        .filter((p) => p.in !== 'cookie')
        .map((p) => `${p.in}:${p.name}${p.required ? '' : '?'}`)
        .sort();
      let body: string[] | null = null;
      if (op.requestBody) {
        const all = fields(jsonSchemaOf(op.requestBody.content));
        body = [...all].map(([k, req]) => (req ? k : `${k}?`)).sort();
        if (body.length === 0) body = ['(body)'];
      }
      const responses: Record<string, string[]> = {};
      for (const status of Object.keys(op.responses ?? {}).sort()) {
        const schema = jsonSchemaOf(op.responses![status]!.content);
        responses[status] = [...fields(schema)].filter(([, req]) => req).map(([k]) => k).sort();
      }
      contract[`${method.toUpperCase()} ${path}`] = { parameters, body, responses };
    }
  }
  return contract;
}

/**
 * What in `next` would break a client written against `published`: an operation or
 * response status gone, a response field no longer always there, a request field or
 * parameter removed, or one newly required. Additions are not breaking.
 */
export function breakingChanges(published: Contract, next: Contract): string[] {
  const problems: string[] = [];
  const name = (s: string) => s.replace(/\?$/, '');
  for (const [op, was] of Object.entries(published)) {
    const now = next[op];
    if (!now) { problems.push(`${op}: removed`); continue; }
    const check = (what: string, before: string[], after: string[]) => {
      const afterByName = new Map(after.map((s) => [name(s), s]));
      const beforeNames = new Set(before.map(name));
      for (const b of before) {
        const a = afterByName.get(name(b));
        if (a === undefined) problems.push(`${op}: ${what} ${name(b)} removed`);
        else if (b.endsWith('?') && !a.endsWith('?')) problems.push(`${op}: ${what} ${name(b)} is now required`);
      }
      for (const a of after) {
        if (!beforeNames.has(name(a)) && !a.endsWith('?') && a !== '(body)') problems.push(`${op}: new required ${what} ${a}`);
      }
    };
    check('parameter', was.parameters, now.parameters);
    if (was.body && !now.body) problems.push(`${op}: request body no longer accepted`);
    else if (!was.body && now.body && now.body.some((f) => !f.endsWith('?') && f !== '(body)')) problems.push(`${op}: now needs a request body`);
    else if (was.body && now.body) check('body field', was.body, now.body);
    for (const [status, fieldsBefore] of Object.entries(was.responses)) {
      const fieldsAfter = now.responses[status];
      if (!fieldsAfter) { problems.push(`${op}: response ${status} removed`); continue; }
      const after = new Set(fieldsAfter);
      for (const f of fieldsBefore) if (!after.has(f)) problems.push(`${op}: response ${status} no longer always has ${f}`);
    }
  }
  return problems;
}

/** Schema objects that are not JSON Schema: zod's own objects leak through when the transform is missing. */
export function notJsonSchema(spec: OpenApi): string[] {
  const found: string[] = [];
  // Field names (the keys of `properties`) may be anything, `shape` included: only schema objects are checked.
  const walk = (value: unknown, where: string, isFieldMap: boolean) => {
    if (found.length > 20 || value === null || typeof value !== 'object') return;
    if (!isFieldMap && !Array.isArray(value) && ('def' in value || 'shape' in value || '_def' in value)) found.push(where);
    for (const [k, v] of Object.entries(value)) walk(v, `${where}/${k}`, !isFieldMap && k === 'properties');
  };
  walk(spec.paths, '#/paths', false);
  return found;
}

/** Operations whose path parameters do not match the `{names}` in their path. */
export function pathParameterMismatches(spec: OpenApi): string[] {
  const out: string[] = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    const want = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      const got = (op.parameters ?? []).filter((p) => p.in === 'path').map((p) => p.name).sort().join(',');
      if (got !== want) out.push(`${method.toUpperCase()} ${path}: has [${got}], path names [${want}]`);
    }
  }
  return out;
}
