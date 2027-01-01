/**
 * The monitor (the "monitor" service in docker/docker-compose.yml): every minute it checks that the
 * API (with its database and Redis), the web app, the worker and the front proxy answer, that the last
 * backup is recent and that the disk is not nearly full. ALERT_EMAIL gets an email when one stops for
 * three minutes, once a day while it lasts, and when it is over.
 *
 * It cannot report its own server being off. For that, HEARTBEAT_URL is an address at an outside
 * service, asked every minute while all is well; the service tells you when the requests stop.
 *
 *   monitor.js         watch
 *   monitor.js --test  send one test email and stop
 *
 * It reads only the settings below, not config/index.ts: it has no database password or keys.
 */
import { readFile, statfs } from 'node:fs/promises';
import nodemailer from 'nodemailer';
import { anythingDown, assess, backupProblem, diskProblem, type CheckResult, type MonitorState } from './services/monitor.js';

const EVERY_MS = 60_000;
const TIMEOUT_MS = 10_000;

const setting = (name: string) => process.env[name]?.trim() || null;
const stateDir = setting('STATE_DIR') ?? '/state';
const site = setting('SITE_ADDRESS') ?? 'http://localhost';
const alertEmail = setting('ALERT_EMAIL');
const smtpUrl = setting('MAIL_TRANSPORT') === 'smtp' ? setting('SMTP_URL') : null;
const heartbeatUrl = setting('HEARTBEAT_URL');

const log = (message: string) => console.info(`${new Date().toISOString()} ${message}`);
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** `healthy`: which statuses count as working. */
async function answers(name: string, url: string, healthy: (status: number) => boolean): Promise<CheckResult> {
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    await response.body?.cancel();
    return { name, problem: healthy(response.status) ? null : `answers with an error (${response.status})` };
  } catch {
    return { name, problem: 'does not answer' };
  }
}

async function checkAll(startedMs: number): Promise<CheckResult[]> {
  const ok = (status: number) => status === 200;
  const lastBackup = await readFile(`${stateDir}/last-success`, 'utf8').catch(() => null);
  const disk = await statfs(stateDir).catch(() => null);
  return [
    ...await Promise.all([
      answers('API', 'http://api:3001/health/ready', ok),
      answers('Web app', 'http://app:3000/sign-in', ok),
      answers('Worker', 'http://worker:3002/health', ok),
      // Asked by its container name it may only redirect to the real address: any answer will do.
      answers('Front proxy', 'http://proxy/', (status) => status < 500),
    ]),
    { name: 'Backup', problem: backupProblem(lastBackup, Date.now(), startedMs) },
    { name: 'Disk space', problem: disk ? diskProblem(disk.bavail, disk.blocks) : null },
  ];
}

async function send(subject: string, text: string) {
  if (!alertEmail || !smtpUrl) return;
  const transport = nodemailer.createTransport(smtpUrl);
  try {
    await transport.sendMail({ from: setting('MAIL_FROM') ?? 'Impact Accounting System <no-reply@impact-erp.local>', to: alertEmail, subject, text });
  } finally {
    transport.close();
  }
}

async function main() {
  const canSend = Boolean(alertEmail && smtpUrl);
  if (process.argv.includes('--test')) {
    if (!canSend) throw new Error('Set MAIL_TRANSPORT=smtp, SMTP_URL and ALERT_EMAIL first');
    await send('Impact Accounting System: test alert', `Server: ${site}\n\nAlerts from this server reach you.`);
    log(`Test email sent to ${alertEmail}`);
    return;
  }
  log(`Watching ${site}${heartbeatUrl ? ', with an outside heartbeat' : ''}`);
  if (!canSend) log('WARNING: no alert email can be sent. Set MAIL_TRANSPORT=smtp, SMTP_URL and ALERT_EMAIL; until then problems are only written here');

  const started = Date.now();
  const state: MonitorState = new Map();
  for (;;) {
    const alert = assess(state, await checkAll(started), Date.now(), site);
    if (alert) {
      log(`${alert.subject}\n${alert.text}`);
      try {
        await send(alert.subject, alert.text);
        alert.sent();
      } catch (error) {
        log(`The alert could not be emailed, trying again in a minute: ${reason(error)}`);
      }
    }
    if (heartbeatUrl && !anythingDown(state)) {
      await fetch(heartbeatUrl, { signal: AbortSignal.timeout(TIMEOUT_MS) }).then((r) => r.body?.cancel(), () => log('The outside heartbeat address does not answer'));
    }
    await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
  }
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => process.exit(0));

main().catch((error) => {
  console.error('The monitor stopped:', reason(error));
  process.exit(1);
});
