// Overwrite protection P4: the question after a "changed elsewhere" answer, and the window rebuilt after it.
import { focusAfter, settleTo, type Ask, type InPlaceAsk } from './askInPlace.svelte';
import { changedElsewhere, changedSentence, type Changed } from './changeMarks';

export const RELOAD_TIP = 'Shows their version. What you typed here and did not save is lost.';

type Kind = 'save' | 'delete' | 'publish';

export type CheckedResult<T> =
  | { kind: 'done'; value: T; kept: boolean; asked: Ask | null }
  | { kind: 'reload' }
  | { kind: 'cancel' };

export type CheckedSend<T> = {
  ask: InPlaceAsk;
  key?: Ask['key'];
  base: number;
  kind: Kind;
  // The site's confirm, busy while its request ran: settled before the question opens.
  own?: Ask;
  // Where focus goes when a resend fails (the question it opened is settled first).
  errorTarget?: () => HTMLElement | null;
  // Where focus goes after Cancel or Reload.
  cancelTarget?: () => HTMLElement | null;
  // R49: false once the subject left the screen; the refusal is then rethrown, nothing asked.
  still?: () => boolean;
  onAsk?: (q: Ask) => void;
  // `answered`: the refusal a resend answers; undefined on the first send.
  send: (base: number, answered?: Changed) => Promise<T>;
  layout?: Ask['layout'];
  align?: Ask['align'];
  label?: string;
};

function question(c: Changed, o: CheckedSend<unknown>): Ask {
  const said = changedSentence(c, new Date());
  const place = { key: o.key, layout: o.layout, align: o.align, label: o.label };
  if (o.kind === 'save') {
    return {
      ...place, warning: said, confirmLabel: 'Keep mine', tone: 'danger', confirmDataAction: 'keep-mine',
      altLabel: 'Reload', altDataAction: 'changed-reload', altTitle: RELOAD_TIP,
    };
  }
  if (o.kind === 'delete') {
    return { ...place, warning: `${said} Delete anyway?`, confirmLabel: 'Delete anyway', tone: 'danger', confirmDataAction: 'delete-anyway' };
  }
  return { ...place, warning: `${said} Publish anyway?`, confirmLabel: 'Publish anyway', tone: 'primary', confirmDataAction: 'publish-anyway' };
}

/** Sends a checked write; on "changed elsewhere" asks in place and, on Keep mine / … anyway, sends again with the named number.
 *  Rethrows any other error, and a refusal it cannot ask about (subject gone, or the question did not open). */
export async function sendChecked<T>(o: CheckedSend<T>): Promise<CheckedResult<T>> {
  const errorTarget = o.errorTarget ?? (() => null);
  let base = o.base;
  let asked: Ask | null = null;
  let refusal: Changed | undefined;
  for (;;) {
    try {
      const value = await (refusal ? o.send(base, refusal) : o.send(base));
      return { kind: 'done', value, kept: asked !== null, asked };
    } catch (e) {
      const c = changedElsewhere(e);
      if (!c || !(o.still?.() ?? true)) {
        if (asked) await settleTo(o.ask, asked, errorTarget);
        throw e;
      }
      // Only this site's own busy question is settled; another row's stays and the newcomer is dismissed.
      const busy = o.ask.busy ? o.ask.current : null;
      if (busy && (busy === o.own || busy === asked)) o.ask.settle();
      const q = question(c, o as CheckedSend<unknown>);
      const answered = o.ask.ask(q);
      // It did not open (another question holds the place): the site's catch reports the refusal.
      if (o.ask.current !== q) throw e;
      o.onAsk?.(q);
      const a = await answered;
      if (a === 'cancel' || a === 'alt') await focusAfter(o.cancelTarget ?? (() => null));
      if (a === 'alt') return { kind: 'reload' };
      if (a !== 'confirm') return { kind: 'cancel' };
      asked = q;
      base = c.no;
      refusal = c;
    }
  }
}

export const CHANGE_WINDOW_KEY = Symbol('changeWindow');

/** An open window's number and its rebuild from a fresh tree (Reload, and after Keep mine / Delete anyway).
 *  One load runs at a time; after its one remount the object does nothing more. */
export class ChangeWindow {
  readonly base: number;
  #load: (hold?: () => boolean) => Promise<boolean>;
  #remount: () => void;
  #quiet: () => boolean;
  #open = 0;
  #pending = $state(false);
  #loading = false;
  #running: Promise<void> | null = null;
  #again = false;     // a change landed during the load: load once more
  #reload = false;    // Reload asked: remount whatever the window holds
  #done = false;

  constructor(
    base: number,
    load: (hold?: () => boolean) => Promise<boolean>,
    remount: () => void,
    quiet: () => boolean,
  ) {
    this.base = base;
    this.#load = load;
    this.#remount = remount;
    this.#quiet = quiet;
  }

  get rebuildPending(): boolean { return this.#pending; }

  /** A rebuild waits and no load runs: the window holds an older tree until it starts. */
  get held(): boolean { return this.#pending && !this.#loading && !this.#done; }

  /** Counts a question as open; the returned function closes it (once) and tries the rebuild. */
  questionOpened(): () => void {
    this.#open++;
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      this.#open--;
      void this.maybeRebuild();
    };
  }

  /** Reload: gives up what is not saved, as its tip says. A failed load keeps the window. */
  reloadNow(): Promise<void> {
    if (this.#done) return Promise.resolve();
    this.#reload = true;
    if (this.#loading) { this.#again = true; return this.#running!; }
    return this.#start();
  }

  /** The window went away: nothing more loads or remounts. */
  close(): void { this.#done = true; }

  requestRebuild(): void {
    if (this.#done) return;
    this.#pending = true;
    if (this.#loading) this.#again = true;
  }

  async maybeRebuild(): Promise<void> {
    if (this.#done) return;
    if (this.#loading) return this.#running!;
    if (!this.#pending || !this.#ready()) return;
    return this.#start();
  }

  #ready(): boolean { return this.#open === 0 && this.#quiet(); }

  /** Nothing unsaved, and no question open beyond the caller's own `own`. */
  calm(own = 0): boolean { return this.#open <= own && this.#quiet(); }

  #start(): Promise<void> {
    const p = this.#loop();
    this.#running = p;
    return p;
  }

  async #loop(): Promise<void> {
    this.#loading = true;
    try {
      for (;;) {
        this.#again = false;
        let held = false;   // the load was told to hold: its tree was not stored
        const hold = () => {
          const h = this.#again || (!this.#reload && !this.#ready());
          if (h) held = true;
          return h;
        };
        const ok = await this.#load(hold);
        if (this.#done) return;           // closed meanwhile
        if (this.#again || held) {
          if (this.#reload || this.#ready()) continue;
          return;                         // typing or a question began meanwhile: still pending
        }
        const reload = this.#reload;
        this.#reload = false;
        if (!reload) {
          if (!this.#ready()) return;     // still pending
          this.#pending = false;
        } else if (ok) this.#pending = false;
        if (ok) { this.#done = true; this.#remount(); }
        return;
      }
    } finally {
      this.#loading = false;
    }
  }
}
