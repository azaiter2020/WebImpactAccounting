import { describe, expect, it } from 'vitest';
import { SafeHtml, escapeHtml, html } from './html-template.js';
import { browserCandidates, findBrowser } from './pdf.js';

describe('html templates', () => {
  it('escapes every value, and only once when nested', () => {
    const name = `<script>alert("x")</script> & 'co'`;
    expect(escapeHtml(name)).toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;co&#39;');
    expect(html`<td title="${name}">${name}</td>`.value)
      .toBe('<td title="&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;co&#39;">&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;co&#39;</td>');
    const rows = ['a<b', 'c&d'].map((v) => html`<tr><td>${v}</td></tr>`);
    expect(html`<tbody>${rows}</tbody>`.value).toBe('<tbody><tr><td>a&lt;b</td></tr><tr><td>c&amp;d</td></tr></tbody>');
  });

  it('prints nothing for null, undefined and false, and numbers as written', () => {
    expect(html`[${null}${undefined}${false}${0}${12.5}]`.value).toBe('[012.5]');
  });

  it('puts in safe HTML as it is', () => {
    expect(html`<style>${new SafeHtml('body { font-family: "Noto Sans"; }')}</style>`.value).toBe('<style>body { font-family: "Noto Sans"; }</style>');
  });
});

describe('the browser that prints PDFs', () => {
  it('looks in the usual places for each system', () => {
    expect(browserCandidates('win32', { 'ProgramFiles(x86)': 'C:\\PF86', ProgramFiles: 'C:\\PF' })[0]).toMatch(/PF86.+Edge.+msedge\.exe$/);
    expect(browserCandidates('linux', {})[0]).toBe('/usr/bin/chromium');
  });

  it('uses PDF_BROWSER_PATH when set, and nothing when it is not there', () => {
    expect(findBrowser('/no/such/browser', [process.execPath])).toBeNull();
    expect(findBrowser(process.execPath, [])).toBe(process.execPath);
    expect(findBrowser(undefined, ['/no/such/browser', process.execPath])).toBe(process.execPath);
    expect(findBrowser(undefined, ['/no/such/browser'])).toBeNull();
  });
});
