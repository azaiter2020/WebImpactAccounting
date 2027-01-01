import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEmailTransport } from './email.js';

/**
 * A minimal SMTP server on localhost (no TLS, no auth): enough for nodemailer
 * to hand over one message, which it records. No email leaves the machine.
 */
function fakeSmtpServer() {
  const received: Array<{ from: string; to: string[]; data: string }> = [];
  const server: Server = createServer((socket: Socket) => {
    let from = '';
    let to: string[] = [];
    let data: string | null = null;
    let buffer = '';
    socket.write('220 localhost test SMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let end: number;
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data !== null) {
          if (line === '.') {
            received.push({ from, to, data });
            data = null;
            socket.write('250 OK queued\r\n');
          } else {
            data += `${line.startsWith('..') ? line.slice(1) : line}\n`;
          }
          continue;
        }
        const command = line.slice(0, 4).toUpperCase();
        if (command === 'EHLO' || command === 'HELO') socket.write('250-localhost\r\n250 8BITMIME\r\n');
        else if (command === 'MAIL') { from = /<([^>]*)>/.exec(line)?.[1] ?? ''; to = []; socket.write('250 OK\r\n'); }
        else if (command === 'RCPT') { to.push(/<([^>]*)>/.exec(line)?.[1] ?? ''); socket.write('250 OK\r\n'); }
        else if (command === 'DATA') { data = ''; socket.write('354 End data with <CR><LF>.<CR><LF>\r\n'); }
        else if (command === 'QUIT') { socket.write('221 Bye\r\n'); socket.end(); }
        else if (command === 'RSET' || command === 'NOOP') socket.write('250 OK\r\n');
        else socket.write('502 Not implemented\r\n');
      }
    });
  });
  return { server, received };
}

it('is in the worker bundle, which runs without node_modules', async () => {
  const { build } = await import('esbuild');
  const { metafile } = await build({
    entryPoints: [fileURLToPath(new URL('./email.ts', import.meta.url))],
    bundle: true, platform: 'node', target: 'node22', write: false, metafile: true, logLevel: 'silent',
  });
  expect(Object.keys(metafile.inputs).some((path) => path.includes('node_modules/nodemailer/'))).toBe(true);
});

describe('sending email through SMTP (nodemailer)', () => {
  const { server, received } = fakeSmtpServer();
  let url = '';

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `smtp://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('hands the message to the SMTP server', async () => {
    const log = { info: () => {} };
    const transport = await createEmailTransport({ NODE_ENV: 'production', MAIL_TRANSPORT: 'smtp', SMTP_URL: url }, log);
    expect(transport?.name).toBe('smtp');
    await transport!.send({
      from: 'Impact Accounting System <no-reply@impact-erp.local>', to: 'controller@example.test',
      subject: 'Period 2026-11 has ended', text: 'Close it when ready.',
    } as never);

    expect(received).toHaveLength(1);
    expect(received[0]!.from).toBe('no-reply@impact-erp.local');
    expect(received[0]!.to).toEqual(['controller@example.test']);
    expect(received[0]!.data).toContain('Subject: Period 2026-11 has ended');
    expect(received[0]!.data).toContain('Close it when ready.');
  });
});
