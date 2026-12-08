import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import AskSlot from '../components/ui/AskSlot.svelte';
import { ApiError } from '../lib/api';
import { InPlaceAsk, settleTo, type Ask } from '../lib/askInPlace.svelte';
import { ChangeWindow, sendChecked } from '../lib/changedElsewhere.svelte';
import { settle } from './support/settle';

const at = new Date(Date.now() - 5 * 60_000).toISOString();
const refused = (no: number, unit = 'item') =>
  new ApiError(412, 'Someone else changed this meanwhile.', 'changed_elsewhere', { unit, by: 'Lars Holm', at, no });
const status = (s: number) => new ApiError(s, `status ${s}`);

let target: HTMLDivElement;
let slot: ReturnType<typeof mount> | null = null;
let ask: InPlaceAsk;
let errorEl: HTMLButtonElement;
beforeEach(() => {
  target = document.createElement('div');
  document.body.appendChild(target);
  errorEl = document.createElement('button');
  errorEl.textContent = 'trash';
  document.body.appendChild(errorEl);
  ask = new InPlaceAsk();
  slot = mount(AskSlot, { target, props: { ask } });
  flushSync();
});
afterEach(() => {
  if (slot) unmount(slot);
  slot = null;
  target.remove();
  errorEl.remove();
});

const warning = () => target.querySelector('.inline-confirm .warning')?.textContent?.trim() ?? null;
const labels = () => [...target.querySelectorAll<HTMLButtonElement>('.inline-confirm .actions button')].map((b) => b.textContent!.trim());
const button = (cls: 'alt' | 'confirm' | 'cancel') => target.querySelector<HTMLButtonElement>(`.inline-confirm button.${cls}`)!;
const click = async (cls: 'alt' | 'confirm' | 'cancel') => { button(cls).click(); await settle(); };

// A send that answers from a script: an Error rejects, anything else resolves.
function scripted(...answers: unknown[]) {
  const send = vi.fn(async (_base: number, _answered?: unknown) => {
    const a = answers.shift();
    if (a instanceof Error) throw a;
    return a;
  });
  return send;
}

describe('sendChecked', () => {
  it('done: the first answer comes back, with nothing asked', async () => {
    const send = scripted('ok');
    const r = await sendChecked({ ask, base: 3, kind: 'save', send });
    expect(r).toEqual({ kind: 'done', value: 'ok', kept: false, asked: null });
    expect(send.mock.calls).toEqual([[3]]);
    expect(ask.open).toBe(false);
  });

  it('a save asks Reload · Keep mine · Cancel; Keep mine sends again with the named number', async () => {
    const send = scripted(refused(7), 'mine');
    const p = sendChecked({ ask, key: 'item-4', base: 3, kind: 'save', send });
    await settle();
    expect(warning()).toBe('Lars Holm changed this item 5 minutes ago.');
    expect(labels()).toEqual(['Reload', 'Keep mine', 'Cancel']);
    expect(button('alt').dataset.action).toBe('changed-reload');
    expect(button('alt').title).toBe('Shows their version. What you typed here and did not save is lost.');
    expect(button('confirm').dataset.action).toBe('keep-mine');
    expect(button('confirm').classList.contains('danger')).toBe(true);
    expect(ask.current?.key).toBe('item-4');
    expect(document.activeElement).toBe(button('cancel'));
    const asked = ask.current;
    await click('confirm');
    const r = await p;
    expect(send.mock.calls.map(([b]) => b)).toEqual([3, 7]);
    expect(r).toEqual({ kind: 'done', value: 'mine', kept: true, asked });
    // The site settles it, as its own question today.
    expect(ask.busy).toBe(true);
    await settleTo(ask, r.kind === 'done' ? r.asked! : ({} as Ask), () => errorEl);
    expect(ask.open).toBe(false);
    expect(document.activeElement).toBe(errorEl);
  });

  it('Keep mine meets a second change: a new question, then the newer number', async () => {
    const send = scripted(refused(7), refused(8), 'mine');
    const onAsk = vi.fn();
    const p = sendChecked({ ask, base: 3, kind: 'save', send, onAsk });
    await settle();
    const first = ask.current;
    await click('confirm');
    expect(ask.current).not.toBe(first);
    expect(ask.busy).toBe(false);
    expect(labels()).toEqual(['Reload', 'Keep mine', 'Cancel']);
    await click('confirm');
    const r = await p;
    expect(send.mock.calls.map(([b]) => b)).toEqual([3, 7, 8]);
    expect(r).toMatchObject({ kind: 'done', kept: true });
    expect(onAsk).toHaveBeenCalledTimes(2);
  });

  it('Reload answers reload and sends nothing more', async () => {
    const send = scripted(refused(7));
    const p = sendChecked({ ask, base: 3, kind: 'save', send });
    await settle();
    await click('alt');
    expect(await p).toEqual({ kind: 'reload' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(ask.open).toBe(false);
  });

  it('Cancel and Esc answer cancel', async () => {
    for (const how of ['click', 'esc'] as const) {
      const send = scripted(refused(7));
      const p = sendChecked({ ask, base: 3, kind: 'save', send });
      await settle();
      if (how === 'click') await click('cancel');
      else { button('cancel').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await settle(); }
      expect(await p).toEqual({ kind: 'cancel' });
      expect(send).toHaveBeenCalledTimes(1);
      expect(ask.open).toBe(false);
    }
  });

  it('another error is rethrown, with nothing asked', async () => {
    const send = scripted(status(409));
    await expect(sendChecked({ ask, base: 3, kind: 'save', send })).rejects.toMatchObject({ status: 409 });
    expect(ask.open).toBe(false);
  });

  it('a delete asks "… Delete anyway?"; after it succeeds and the site settles, the next question opens', async () => {
    const send = scripted(refused(7), undefined);
    const p = sendChecked({ ask, base: 3, kind: 'delete', send, layout: 'row', align: 'end' });
    await settle();
    expect(warning()).toBe('Lars Holm changed this item 5 minutes ago. Delete anyway?');
    expect(labels()).toEqual(['Delete anyway', 'Cancel']);
    expect(button('confirm').classList.contains('danger')).toBe(true);
    expect(target.querySelector('.inline-confirm')!.classList.contains('end')).toBe(true);
    await click('confirm');
    const r = await p;
    expect(r).toMatchObject({ kind: 'done', kept: true });
    await settleTo(ask, (r as { asked: Ask }).asked, () => errorEl);
    const next = ask.ask({ warning: 'Next?', confirmLabel: 'Go', tone: 'primary', confirmDataAction: 'go' });
    expect(ask.open).toBe(true);
    ask.answer('cancel');
    expect(await next).toBe('cancel');
  });

  it('send gets the answered question on the resend and nothing on the first send', async () => {
    const send = scripted(refused(7, 'settings'), refused(9, 'block'), 'ok');
    const p = sendChecked({ ask, base: 3, kind: 'publish', send });
    await settle();
    await click('confirm');
    await settle();
    await click('confirm');
    await p;
    expect(send.mock.calls[0]).toEqual([3]);
    expect(send.mock.calls[1]).toEqual([7, { unit: 'settings', by: 'Lars Holm', at, no: 7 }]);
    expect(send.mock.calls[2]).toEqual([9, { unit: 'block', by: 'Lars Holm', at, no: 9 }]);
  });

  it('a publish asks "… Publish anyway?" with a primary button', async () => {
    const send = scripted(refused(7, 'version'));
    const p = sendChecked({ ask, base: 3, kind: 'publish', send });
    await settle();
    expect(warning()).toBe('Lars Holm changed this version 5 minutes ago. Publish anyway?');
    expect(labels()).toEqual(['Publish anyway', 'Cancel']);
    expect(button('confirm').classList.contains('primary')).toBe(true);
    await click('cancel');
    expect(await p).toEqual({ kind: 'cancel' });
  });

  it.each([
    ['a 409 on Delete anyway', 'delete', 409],
    ['a 404 on Delete anyway', 'delete', 404],
    ['a 404 on Keep mine', 'save', 404],
  ] as const)('%s: the question goes, focus lands on errorTarget, the error is rethrown, the next question opens', async (_n, kind, code) => {
    const send = scripted(refused(7), status(code));
    const p = sendChecked({ ask, base: 3, kind, send, errorTarget: () => errorEl });
    const caught = p.catch((e: unknown) => e);
    await settle();
    await click('confirm');
    expect(await caught).toMatchObject({ status: code });
    expect(ask.open).toBe(false);
    expect(ask.busy).toBe(false);
    expect(document.activeElement).toBe(errorEl);
    void ask.ask({ warning: 'Next?', confirmLabel: 'Go', tone: 'primary', confirmDataAction: 'go' });
    expect(ask.open).toBe(true);
  });

  it('the site\'s own busy confirm is settled before the question opens', async () => {
    const own: Ask = { warning: 'Delete it?', confirmLabel: 'Delete', tone: 'danger', confirmDataAction: 'confirm-x', key: 4 };
    const answered = ask.ask(own);
    await settle();
    await click('confirm');
    expect(await answered).toBe('confirm');
    const send = scripted(refused(7));
    const p = sendChecked({ ask, key: 4, own, base: 3, kind: 'delete', send });
    await settle();
    expect(ask.current).not.toBe(own);
    expect(ask.current?.key).toBe(4);
    expect(labels()).toEqual(['Delete anyway', 'Cancel']);
    await click('cancel');
    expect(await p).toEqual({ kind: 'cancel' });
  });

  it('a busy question of another row is left alone; the refusal is rethrown for the site to report', async () => {
    const other: Ask = { warning: 'Delete B?', confirmLabel: 'Delete', tone: 'danger', confirmDataAction: 'confirm-x', key: 9 };
    void ask.ask(other);
    await settle();
    await click('confirm');
    const send = scripted(refused(7));
    const onAsk = vi.fn();
    await expect(sendChecked({ ask, key: 4, base: 3, kind: 'delete', send, onAsk })).rejects.toMatchObject({ status: 412 });
    expect(ask.current).toBe(other);
    expect(ask.busy).toBe(true);
    expect(onAsk).not.toHaveBeenCalled();
  });

  it('an open question without a key holds the place: the refusal is rethrown for the site to report', async () => {
    const open: Ask = { warning: 'Delete?', confirmLabel: 'Delete', tone: 'danger', confirmDataAction: 'confirm-x' };
    void ask.ask(open);
    await settle();
    const send = scripted(refused(7));
    await expect(sendChecked({ ask, base: 3, kind: 'save', send })).rejects.toMatchObject({ status: 412 });
    expect(ask.current).toBe(open);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('R49: once the subject left the screen, a refusal asks nothing and is rethrown; the site keeps its own confirm', async () => {
    const own: Ask = { warning: 'Publish?', confirmLabel: 'Publish', tone: 'primary', confirmDataAction: 'confirm-x' };
    void ask.ask(own);
    await settle();
    await click('confirm');
    const send = scripted(refused(7));
    await expect(sendChecked({ ask, own, base: 3, kind: 'publish', send, still: () => false })).rejects.toMatchObject({ status: 412 });
    expect(ask.current).toBe(own);
    expect(ask.busy).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('R49 after Keep mine: a second refusal for a subject that left settles the question asked and is rethrown', async () => {
    let here = true;
    const send = scripted(refused(7), refused(8));
    const p = sendChecked({ ask, base: 3, kind: 'save', send, still: () => here, errorTarget: () => errorEl });
    const caught = p.catch((e: unknown) => e);
    await settle();
    here = false;
    await click('confirm');
    expect(await caught).toMatchObject({ status: 412 });
    expect(ask.open).toBe(false);
    expect(document.activeElement).toBe(errorEl);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each(['cancel', 'alt'] as const)('after %s focus goes to cancelTarget', async (cls) => {
    const send = scripted(refused(7));
    const p = sendChecked({ ask, base: 3, kind: 'save', send, cancelTarget: () => errorEl });
    await settle();
    await click(cls);
    await p;
    expect(document.activeElement).toBe(errorEl);
  });
});

// A load the test releases; it reads the hold it was given once released.
function gatedLoad(result = true) {
  const runs: { release: () => void; held: boolean | null }[] = [];
  const load = vi.fn((hold?: () => boolean) => new Promise<boolean>((resolve) => {
    const run = { held: null as boolean | null, release: () => { run.held = hold?.() ?? false; resolve(result); } };
    runs.push(run);
  }));
  return { load, runs };
}

describe('ChangeWindow', () => {
  let quiet = true;
  beforeEach(() => { quiet = true; });

  it('keeps its base', () => {
    expect(new ChangeWindow(5, async () => true, () => {}, () => true).base).toBe(5);
  });

  it('calm: nothing unsaved and no question open beyond the caller\'s own', () => {
    const w = new ChangeWindow(5, async () => true, () => {}, () => quiet);
    expect(w.calm()).toBe(true);
    const close1 = w.questionOpened();
    expect(w.calm()).toBe(false);
    expect(w.calm(1)).toBe(true);
    const close2 = w.questionOpened();
    expect(w.calm(1)).toBe(false);
    close2(); close1();
    expect(w.calm()).toBe(true);
    quiet = false;
    expect(w.calm()).toBe(false);
  });

  it('maybeRebuild waits while a counted question is open or the window is not quiet, then runs once both clear', async () => {
    const { load, runs } = gatedLoad();
    const remount = vi.fn();
    const w = new ChangeWindow(5, load, remount, () => quiet);
    await w.maybeRebuild();
    expect(load).not.toHaveBeenCalled();            // nothing pending
    const close = w.questionOpened();
    w.requestRebuild();
    expect(w.rebuildPending).toBe(true);
    await w.maybeRebuild();
    expect(load).not.toHaveBeenCalled();            // a question is open
    quiet = false;
    close();                                         // the question closes: tries, but not quiet
    await settle();
    expect(load).not.toHaveBeenCalled();
    quiet = true;
    const done = w.maybeRebuild();
    expect(load).toHaveBeenCalledTimes(1);
    void w.maybeRebuild();                           // one load at a time
    expect(load).toHaveBeenCalledTimes(1);
    runs[0].release();
    await done;
    expect(remount).toHaveBeenCalledTimes(1);
    expect(w.rebuildPending).toBe(false);
  });

  it('a rebuild whose tree arrives after the person started typing does not remount', async () => {
    const { load, runs } = gatedLoad();
    const remount = vi.fn();
    const w = new ChangeWindow(5, load, remount, () => quiet);
    w.requestRebuild();
    const first = w.maybeRebuild();
    quiet = false;                                   // a field turns dirty while the tree loads
    runs[0].release();
    await first;
    expect(runs[0].held).toBe(true);
    expect(remount).not.toHaveBeenCalled();
    expect(w.rebuildPending).toBe(true);
    quiet = true;                                    // the field is saved
    const second = w.maybeRebuild();
    runs[1].release();
    await second;
    expect(runs[1].held).toBe(false);
    expect(remount).toHaveBeenCalledTimes(1);
  });

  it('a failed load clears the pending mark and keeps the window', async () => {
    const { load, runs } = gatedLoad(false);
    const remount = vi.fn();
    const w = new ChangeWindow(5, load, remount, () => quiet);
    w.requestRebuild();
    const p = w.maybeRebuild();
    runs[0].release();
    await p;
    expect(remount).not.toHaveBeenCalled();
    expect(w.rebuildPending).toBe(false);
  });

  it('requestRebuild during a rebuild load: that load is held, and a second load follows whose tree is used', async () => {
    const { load, runs } = gatedLoad();
    const remount = vi.fn();
    const w = new ChangeWindow(5, load, remount, () => quiet);
    w.requestRebuild();
    const p = w.maybeRebuild();
    w.requestRebuild();                              // a later save's Keep mine
    runs[0].release();
    await settle();
    expect(runs[0].held).toBe(true);
    expect(remount).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(2);
    runs[1].release();
    await p;
    await settle();
    expect(runs[1].held).toBe(false);
    expect(remount).toHaveBeenCalledTimes(1);
    expect(w.rebuildPending).toBe(false);
  });

  it('Reload remounts even with unsaved text and an open question', async () => {
    const { load, runs } = gatedLoad();
    const remount = vi.fn();
    const w = new ChangeWindow(5, load, remount, () => quiet);
    quiet = false;
    w.questionOpened();
    const p = w.reloadNow();
    runs[0].release();
    await p;
    expect(runs[0].held).toBe(false);
    expect(remount).toHaveBeenCalledTimes(1);
  });

  it('a load held by a question that closes before the load returns loads again, then remounts once', async () => {
    const { load, runs } = gatedLoad();
    const remount = vi.fn();
    const w = new ChangeWindow(5, load, remount, () => quiet);
    w.requestRebuild();
    const p = w.maybeRebuild();
    const close = w.questionOpened();
    runs[0].release();                               // the store asks hold() now: a question is open
    close();                                         // it closes before the rebuild resumes
    await settle();
    expect(runs[0].held).toBe(true);
    expect(remount).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(2);
    runs[1].release();
    await p;
    expect(runs[1].held).toBe(false);
    expect(remount).toHaveBeenCalledTimes(1);
    expect(w.rebuildPending).toBe(false);
  });

  it('a load that fails while held keeps the mark pending', async () => {
    const { load, runs } = gatedLoad(false);
    const remount = vi.fn();
    const w = new ChangeWindow(5, load, remount, () => quiet);
    w.requestRebuild();
    const p = w.maybeRebuild();
    quiet = false;
    runs[0].release();
    await p;
    expect(w.rebuildPending).toBe(true);
    expect(remount).not.toHaveBeenCalled();
  });

  it('a kept change during a Reload load: one more load, then exactly one remount; later calls do nothing', async () => {
    const { load, runs } = gatedLoad();
    const remount = vi.fn();
    const w = new ChangeWindow(5, load, remount, () => quiet);
    const p = w.reloadNow();
    w.requestRebuild();
    void w.maybeRebuild();
    expect(load).toHaveBeenCalledTimes(1);
    runs[0].release();
    await settle();
    expect(runs[0].held).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
    expect(remount).not.toHaveBeenCalled();
    runs[1].release();
    await p;
    expect(runs[1].held).toBe(false);
    expect(remount).toHaveBeenCalledTimes(1);
    w.requestRebuild();
    await w.maybeRebuild();
    await w.reloadNow();
    expect(load).toHaveBeenCalledTimes(2);
    expect(remount).toHaveBeenCalledTimes(1);
  });

  it('Reload during a rebuild load: a fresh load follows and remounts once, even while typing', async () => {
    const { load, runs } = gatedLoad();
    const remount = vi.fn();
    const w = new ChangeWindow(5, load, remount, () => quiet);
    w.requestRebuild();
    const first = w.maybeRebuild();
    const p = w.reloadNow();
    quiet = false;
    runs[0].release();
    await settle();
    expect(runs[0].held).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
    runs[1].release();
    await Promise.all([first, p]);
    expect(runs[1].held).toBe(false);
    expect(remount).toHaveBeenCalledTimes(1);
    expect(w.rebuildPending).toBe(false);
  });

  it('close() during a rebuild load: no remount, and every later call does nothing', async () => {
    const { load, runs } = gatedLoad();
    const remount = vi.fn();
    const w = new ChangeWindow(5, load, remount, () => quiet);
    w.requestRebuild();
    const p = w.maybeRebuild();
    w.close();
    runs[0].release();
    await p;
    expect(remount).not.toHaveBeenCalled();
    w.requestRebuild();
    await w.maybeRebuild();
    await w.reloadNow();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('a Reload whose load fails keeps the window and its text', async () => {
    const { load, runs } = gatedLoad(false);
    const remount = vi.fn();
    const w = new ChangeWindow(5, load, remount, () => quiet);
    const p = w.reloadNow();
    runs[0].release();
    await p;
    expect(remount).not.toHaveBeenCalled();
  });
});
