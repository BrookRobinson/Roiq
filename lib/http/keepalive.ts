/**
 * `keepalive: true` only when the browser will actually accept it.
 *
 * Browsers refuse a keepalive request whose body is over 64 KiB, and the
 * refusal is a rejected fetch, which every fire-and-forget caller swallowed.
 * A finished report is ~200 KB, so from late August 2026, when reports grew
 * past the limit, NO report reached the database: the dashboard, reuse and the
 * quota count all quietly stopped working while every report still rendered
 * from sessionStorage. Found 14 December 2026.
 *
 * keepalive only matters if the page unloads mid-request; the app moves on with
 * router.push, which doesn't, so a plain request is the right fallback.
 */
const KEEPALIVE_MAX_BYTES = 60 * 1024; // the spec's 64 KiB, with headroom

export function keepaliveFor(body: string): boolean {
  return new Blob([body]).size <= KEEPALIVE_MAX_BYTES;
}
