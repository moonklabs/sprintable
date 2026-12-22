/**
 * story 4847 — a room with no project (it outlives its project since 4846 PR1) cannot take a NEW attachment: the server says so with 400 `ATTACHMENT_NEEDS_PROJECT`
 * (on the message send that registers the attachment) and the web's own upload route says the same before it puts a file in storage (it does not pass through the server).
 * The envelope is the one every coded refusal has: `{ data: null, error: { code, message }, meta: null }`. The web branches on the CODE only and speaks in its own words
 * (the server's `message` is not shown). 4846 PR2 (AC6) lifts the refusal; nothing here needs to change then — the code simply stops coming.
 */
export const ATTACHMENT_NEEDS_PROJECT = 'ATTACHMENT_NEEDS_PROJECT';

export class AttachmentNeedsProjectError extends Error {
  constructor() {
    super(ATTACHMENT_NEEDS_PROJECT);
    this.name = 'AttachmentNeedsProjectError';
  }
}

/** story 5225 — the organization was moved to another server: nothing written here is kept, and sending again cannot help. `movedTo` = its new address ('' when the server does not know it). */
export const ORG_MOVED = 'ORG_MOVED';

export class OrgMovedError extends Error {
  constructor(readonly movedTo: string) {
    super(ORG_MOVED);
    this.name = 'OrgMovedError';
  }
}

/** the `error.code` of a refusal body, or null (anything that is not that envelope) */
export function refusalCode(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const error = (body as { error?: unknown }).error;
  if (!error || typeof error !== 'object') return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

/** the new address when a refusal body says the organization was moved ('' = the server does not know it) — null for any other body */
export function movedToOf(body: unknown): string | null {
  if (refusalCode(body) !== ORG_MOVED) return null;
  const to = (body as { error: { moved_to?: unknown } }).error.moved_to;
  return typeof to === 'string' ? to : '';
}

/** Read a failed response: throw the typed error for a code the web speaks for, else the given plain error. */
export async function throwForFailedResponse(res: Response, plain: string): Promise<never> {
  const body = await res.json().catch(() => null);
  if (refusalCode(body) === ATTACHMENT_NEEDS_PROJECT) throw new AttachmentNeedsProjectError();
  const movedTo = movedToOf(body);
  if (movedTo !== null) throw new OrgMovedError(movedTo);
  throw new Error(plain);
}
