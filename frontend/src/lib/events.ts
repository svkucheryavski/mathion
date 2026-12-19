/// <reference types="vite/client" />
// Tiny callback registry, plain `.ts` (no runes). Lives outside both
// `lib/api.ts` and `lib/auth.svelte.ts` so neither imports the other —
// breaks the api↔auth↔router cycle that ESM partial-init would expose.

type UnauthorizedHandler = (path: string) => void;

let handler: UnauthorizedHandler | null = null;
let pendingUnauthorized: { path: string; startNo: number } | null = null;

// One rule for late answers: the number goes up at every sign-in and sign-out.
let sessionNo = 0;
let busy = false;

export function sessionNumber(): number { return sessionNo; }
export function bumpSession(): void { sessionNo++; }
/** On while a Log out or an account switch runs: no "signed out" signal counts. */
export function setSessionBusy(b: boolean): void { busy = b; }

export function onUnauthorized(cb: UnauthorizedHandler): void {
  handler = cb;
  if (pendingUnauthorized !== null) {
    const { path, startNo } = pendingUnauthorized;
    pendingUnauthorized = null;
    if (startNo === sessionNo && !busy) cb(path);
  }
}

/** `startNo` is sessionNumber() when the request started; a 401 from an older session is dropped. */
export function emitUnauthorized(path: string, startNo: number): void {
  if (startNo !== sessionNo || busy) return;
  if (handler !== null) {
    handler(path);
    return;
  }
  // Coalescing single slot — multiple pre-wire emits collapse to the most
  // recent path. We never replay more than one redirect; the wired handler
  // clears the session and navigates on first replay.
  pendingUnauthorized = { path, startNo };
  if (import.meta.env.DEV) {
    console.error(
      '[events] emitUnauthorized called before onUnauthorized was wired:',
      path,
    );
  }
}
