/**
 * Writing HTML documents (the PDFs of services/pdf.ts) from data that may hold anything a
 * user typed. `html` is a tagged template: every value put into it is escaped, unless it is
 * itself `html` (or a list of them), so a customer named `<script>` prints as just that.
 *
 *   html`<td>${line.description}</td>`             escaped text
 *   html`<tbody>${lines.map((l) => html`<tr>…</tr>`)}</tbody>`   nested, not escaped again
 *   null, undefined and false print nothing.
 */

/** HTML that is already safe to put in a document. */
export class SafeHtml {
  constructor(readonly value: string) {}
  toString(): string {
    return this.value;
  }
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

function render(value: unknown): string {
  if (value === null || value === undefined || value === false) return '';
  if (value instanceof SafeHtml) return value.value;
  if (Array.isArray(value)) return value.map(render).join('');
  return escapeHtml(String(value));
}

export function html(strings: TemplateStringsArray, ...values: unknown[]): SafeHtml {
  let out = strings[0] ?? '';
  values.forEach((value, i) => { out += render(value) + (strings[i + 1] ?? ''); });
  return new SafeHtml(out);
}
