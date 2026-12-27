/**
 * Printing HTML to PDF with a headless Chromium (or Edge), through puppeteer-core.
 *
 * One browser is started on first use and shared; each PDF gets its own page, closed after.
 * The pages are documents the API wrote from its own templates (services/html-template.ts),
 * and they are printed with scripts off and every request refused except inline data, so
 * nothing in a customer's name or an invoice line can run or fetch anything.
 *
 * The browser is found at PDF_BROWSER_PATH, or else at the usual install places; with none
 * there, printing fails with PdfUnavailableError (the callers answer 503).
 */
import { Buffer } from 'node:buffer';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer, { type Browser } from 'puppeteer-core';
import { getEnv } from '../config/index.js';

export class PdfUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PdfUnavailableError';
  }
}

/** How long one document may take to print. */
const PRINT_TIMEOUT_MS = 30_000;
/** Documents printed at the same time; the rest wait their turn. */
const MAX_PAGES = 2;

/** Where Edge, Chrome or Chromium usually live, in the order tried. */
export function browserCandidates(platform: string = process.platform, env: Record<string, string | undefined> = process.env): string[] {
  if (platform === 'win32') {
    const roots = [env['ProgramFiles(x86)'], env['ProgramFiles'], env['LOCALAPPDATA']].filter((r): r is string => !!r);
    return roots.flatMap((root) => [
      join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ]);
  }
  if (platform === 'darwin') {
    return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'];
  }
  return ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/microsoft-edge'];
}

/** The browser to print with: PDF_BROWSER_PATH, or the first usual place that has one, or null. */
export function findBrowser(configured: string | undefined, candidates: string[] = browserCandidates()): string | null {
  if (configured) return existsSync(configured) ? configured : null;
  return candidates.find((path) => existsSync(path)) ?? null;
}

let browser: Promise<Browser> | null = null;

function startBrowser(): Promise<Browser> {
  const env = getEnv();
  const executablePath = findBrowser(env.PDF_BROWSER_PATH);
  if (!executablePath) {
    return Promise.reject(new PdfUnavailableError(env.PDF_BROWSER_PATH
      ? `No browser at PDF_BROWSER_PATH (${env.PDF_BROWSER_PATH}) to print PDFs with`
      : 'No Chromium, Chrome or Edge found to print PDFs with: install one or set PDF_BROWSER_PATH'));
  }
  const started = puppeteer.launch({
    executablePath,
    headless: true,
    args: [
      '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--no-first-run', '--mute-audio',
      ...(env.PDF_BROWSER_NO_SANDBOX === 'true' ? ['--no-sandbox'] : []),
    ],
  }).then((b) => {
    // A browser that died is started again on the next print.
    b.on('disconnected', () => { if (browser === started) browser = null; });
    return b;
  }, (error: unknown) => {
    throw new PdfUnavailableError(`The browser at ${executablePath} did not start`, { cause: error });
  });
  return started;
}

function getBrowser(): Promise<Browser> {
  if (!browser) {
    browser = startBrowser();
    // A failed start is tried again next time rather than remembered.
    browser.catch(() => { browser = null; });
  }
  return browser;
}

let printing = 0;
const waiting: Array<() => void> = [];

async function turn<T>(work: () => Promise<T>): Promise<T> {
  if (printing >= MAX_PAGES) await new Promise<void>((resolve) => waiting.push(resolve));
  printing++;
  try {
    return await work();
  } finally {
    printing--;
    waiting.shift()?.();
  }
}

/** The document as an A4 PDF (the page's own @page rules may set size and margins). */
export function htmlToPdf(html: string): Promise<Buffer> {
  return turn(async () => {
    const page = await (await getBrowser()).newPage();
    try {
      await page.setJavaScriptEnabled(false);
      await page.setRequestInterception(true);
      page.on('request', (request) => {
        const url = request.url();
        if (url.startsWith('data:') || url === 'about:blank') void request.continue();
        else void request.abort('blockedbyclient');
      });
      await page.setContent(html, { waitUntil: 'load', timeout: PRINT_TIMEOUT_MS });
      const pdf = await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true, timeout: PRINT_TIMEOUT_MS });
      return Buffer.from(pdf);
    } finally {
      await page.close().catch(() => {});
    }
  });
}

/** Closes the shared browser (on shutdown). */
export async function closePdfBrowser(): Promise<void> {
  const current = browser;
  browser = null;
  if (current) await current.then((b) => b.close(), () => {});
}
