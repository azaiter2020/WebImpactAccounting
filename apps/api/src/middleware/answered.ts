/**
 * Thrown by a check that has already answered the request (a 401, 403 or 404) to stop it
 * going further. Nothing may answer the request again: the error handler ignores it, and
 * authenticateToken passes it on.
 *
 * Why not test reply.sent instead: an async onSend hook defers the write, so reply.sent is
 * still false while the answer is on its way, and a second answer would replace the status.
 */
export class RequestAnswered extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'RequestAnswered';
  }
}
