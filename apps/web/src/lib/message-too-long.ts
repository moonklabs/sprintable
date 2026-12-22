/**
 * story 5215 — a message whose words are more than one request may carry. On the second computer that is 16,358 bytes (about 5,400 Korean letters): its app answers 413 before anything is sent. «Try again» is wrong
 * there, the same words fail every time; the person has to split them, so the screen says that.
 *
 * Only a 413 on the SEND, and only of a message with no file: the send route itself answers no 413 (a file that is too large is refused where it is uploaded, on another request with its own line), so with no file in it
 * the only thing that can be too large is the text.
 */
export class MessageTooLongError extends Error {
  constructor() {
    super('MESSAGE_TOO_LONG');
    this.name = 'MessageTooLongError';
  }
}

export function throwIfTooLong(res: Response, hasFile: boolean): void {
  if (res.status === 413 && !hasFile) throw new MessageTooLongError();
}
