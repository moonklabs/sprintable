/**
 * story 5263 — the ONE place the size of an attachment and of the request that carries it come from.
 *
 * The limit of one attachment is 100 MiB (the backend's `HUMAN_ATTACHMENT_MAX_BYTES`). A file goes up inside a multipart body: the file PLUS a frame (the boundary, the field name, the file name, the kind).
 * The desktop app's own web server (next.config.ts) buffers a request body only up to a limit, and cuts it there: a limit of exactly 100 MiB cut the body of a file of exactly 100 MiB — «expected boundary after body» —
 * and the message never stood (the two-app walk's row d1, twice in two runs). So the request limit is the file limit PLUS room for the frame, and both come from here, not from two numbers typed apart.
 */
export const ATTACHMENT_MAX_BYTES = 100 * 1024 * 1024;
/** room for the multipart frame of ONE file (the route takes one file a request): measured at ~0.4 KiB for a 255-letter Korean name; 64 KiB is far over that and far under a second file */
export const MULTIPART_FRAME_ALLOWANCE_BYTES = 64 * 1024;
/** the biggest request body the desktop app's web server takes: the largest allowed file + its frame */
export const UPLOAD_BODY_LIMIT_BYTES = ATTACHMENT_MAX_BYTES + MULTIPART_FRAME_ALLOWANCE_BYTES;
