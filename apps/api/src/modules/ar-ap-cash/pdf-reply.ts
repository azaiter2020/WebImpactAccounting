/**
 * Answering with a document's PDF, and attaching it to an email (invoice-emails.ts,
 * statement-emails.ts). When this server cannot print PDFs (services/pdf.ts), the request is
 * answered 503 pdf_unavailable and the reason logged.
 */
import type { Buffer } from 'node:buffer';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { refusal } from '../../utils/refusal.js';
import { contentDisposition } from '../../services/file-storage.js';
import { PdfUnavailableError } from '../../services/pdf.js';

export type MadePdf = { filename: string; pdf: Buffer };

const pdfUnavailable = (error: PdfUnavailableError) =>
  refusal('pdf_unavailable', `The PDF cannot be made on this server: ${error.message}`);

/** What `make` gives, or the 503 refusal when this server cannot print a PDF (logged). */
export async function makePdf<T>(request: FastifyRequest, make: () => Promise<T>): Promise<{ made: T } | { refused: ReturnType<typeof pdfUnavailable> }> {
  try {
    return { made: await make() };
  } catch (error) {
    if (!(error instanceof PdfUnavailableError)) throw error;
    request.log.error({ err: error }, 'PDF not made');
    return { refused: pdfUnavailable(error) };
  }
}

/** The PDF as an email's attachments (email_message.attachments). */
export const attachment = (made: MadePdf | null) =>
  JSON.stringify(made ? [{ filename: made.filename, contentType: 'application/pdf', contentBase64: made.pdf.toString('base64') }] : []);

/** Answers with the PDF as a file to save. The route must declare no 200 schema, or the serializer would write the bytes as JSON. */
export function sendPdf(reply: FastifyReply, made: MadePdf) {
  return reply
    .header('Content-Type', 'application/pdf')
    .header('Content-Length', made.pdf.length)
    .header('Content-Disposition', contentDisposition(made.filename))
    .header('X-Content-Type-Options', 'nosniff')
    .header('Cache-Control', 'private, no-store')
    .send(made.pdf);
}
