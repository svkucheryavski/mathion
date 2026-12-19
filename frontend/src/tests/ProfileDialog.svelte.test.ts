// The Your profile dialog: a person changes their own name and photo (own-name design, photos spec §9).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';

vi.mock('../lib/photoPrep', async (orig) => ({
  ...(await orig<typeof import('../lib/photoPrep')>()),
  preparePhoto: vi.fn(),
}));

import ProfileDialog from '../components/chrome/ProfileDialog.svelte';
import { preparePhoto, PhotoPrepError, PHOTO_TOO_BIG_FILE } from '../lib/photoPrep';
import { bumpSession, onUnauthorized, setSessionBusy } from '../lib/events';
import { pageReload } from '../lib/profile';
import { session } from '../stores/session.svelte';
import { settle } from './support/settle';

const user = (full_name: string | null, photo: string | null = null) => ({
  id: 1, email: 'u@x', full_name, is_superuser: false, is_disabled: false, photo,
  has_course_admin: true, has_main_admin: false, has_run_teacher: true,
});

let target: HTMLDivElement;
let component: ReturnType<typeof mount> | null = null;
let onClose: ReturnType<typeof vi.fn>;
let fetchMock: ReturnType<typeof vi.fn>;
const signedOut = vi.fn();
const JPEG = new Blob(['j'], { type: 'image/jpeg' });
const OLD = '/api/users/1/photo?v=a';
const NEW = '/api/users/1/photo?v=b';

async function pick() {
  const input = target.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { value: [new File(['x'], 'me.jpg', { type: 'image/jpeg' })], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
}
async function save() {
  button('Save').click();
  await settle();
}
const blocked = () => button('Save').getAttribute('aria-disabled') === 'true';
const sent = () => fetchMock.mock.calls.map(([path, init]) => `${init?.method ?? 'GET'} ${path}`);
/** The next request answers when the returned function is called. */
function held() {
  let finish!: (r: Response) => void;
  fetchMock.mockReturnValueOnce(new Promise<Response>((r) => { finish = r; }));
  return finish;
}
/** The header closes the dialog and the person opens it again. */
function reopen() {
  unmount(component!);
  component = mount(ProfileDialog, { target, props: { onClose } });
  flushSync();
}
const LOST = () => Promise.reject(new TypeError('Failed to fetch'));

function open(name: string | null, photo: string | null = null) {
  session.user = user(name, photo);
  onClose = vi.fn();
  component = mount(ProfileDialog, { target, props: { onClose } });
  flushSync();
}

const field = () => target.querySelector<HTMLInputElement>('input')!;
const button = (text: string) =>
  [...target.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text)!;
const alertText = () => target.querySelector('[role="alert"]')?.textContent?.trim() ?? null;

function type(value: string) {
  field().value = value;
  field().dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

function answer(status: number, body: unknown) {
  return { ok: status < 400, status, json: async () => body } as Response;
}

beforeEach(() => {
  target = document.createElement('div');
  document.body.appendChild(target);
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  URL.createObjectURL = vi.fn(() => 'blob:p');
  URL.revokeObjectURL = vi.fn();
  vi.mocked(preparePhoto).mockReset();
  vi.mocked(preparePhoto).mockResolvedValue(JPEG);
  vi.spyOn(pageReload, 'reload').mockImplementation(() => {});
  signedOut.mockReset();
  onUnauthorized(signedOut);
});

afterEach(() => {
  if (component) { unmount(component); component = null; }
  document.body.removeChild(target);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  session.user = null;
  session.switching = false;
  setSessionBusy(false);
});

describe('ProfileDialog: the name', () => {
  it('is titled Your profile, with a Name field holding the current name', () => {
    open('Anna Berg');
    const dialog = target.querySelector('[role="dialog"]')!;
    const title = document.getElementById(dialog.getAttribute('aria-labelledby')!);
    expect(title?.textContent).toBe('Your profile');
    const label = target.querySelector<HTMLLabelElement>(`label[for="${field().id}"]`);
    expect(label?.textContent).toBe('Name');
    expect(field().value).toBe('Anna Berg');
    expect(field().maxLength).toBe(200);
  });

  it('starts empty for a person with no name', () => {
    open(null);
    expect(field().value).toBe('');
  });

  it('refuses a blank name with "Enter your name" and sends nothing', () => {
    open('Anna');
    type('   ');
    button('Save').click();
    flushSync();
    expect(alertText()).toBe('Enter your name');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('refuses the empty field of a person with no name', () => {
    open(null);
    expect(button('Save').getAttribute('aria-disabled')).not.toBe('true');
    button('Save').click();
    flushSync();
    expect(alertText()).toBe('Enter your name');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('blocks Save while the name is unchanged', () => {
    open('Anna');
    type(' Anna ');
    expect(button('Save').getAttribute('aria-disabled')).toBe('true');
    button('Save').click();
    flushSync();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(alertText()).toBeNull();
    type('Anna B');
    expect(button('Save').getAttribute('aria-disabled')).not.toBe('true');
  });

  it('names the account it opened for, even if another one signed in meanwhile', async () => {
    open('Anna');
    session.user = { ...user('Bo'), id: 2 };
    flushSync();
    fetchMock.mockResolvedValue(answer(200, user('Anna Berg')));
    type('Anna Berg');
    button('Save').click();
    await settle();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/auth/me?for=1');
  });

  it('saves the trimmed name and takes the server answer as the session user', async () => {
    open(null);
    fetchMock.mockResolvedValue(answer(200, { ...user('Anna Berg', NEW), has_main_admin: true }));
    type(' Anna Berg ');
    button('Save').click();
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe('/api/auth/me?for=1');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ full_name: 'Anna Berg' });
    expect(session.user?.full_name).toBe('Anna Berg');
    expect(session.user?.has_main_admin).toBe(true);
    expect(session.user?.photo).toBe(NEW);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows the server's sentence for a refused name and stays open", async () => {
    open('Anna');
    fetchMock.mockResolvedValue(answer(422, { detail: [
      { type: 'value_error', loc: ['body', 'full_name'], msg: "Value error, A name can't contain line breaks or tabs" },
    ] }));
    type('Anna B');
    button('Save').click();
    await settle();
    expect(alertText()).toBe("A name can't contain line breaks or tabs");
    expect(onClose).not.toHaveBeenCalled();
    expect(session.user?.full_name).toBe('Anna');
  });

  it('says the server could not be reached when the request fails', async () => {
    open('Anna');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    type('Anna B');
    button('Save').click();
    await settle();
    expect(alertText()).toBe('Could not reach server. Check your connection.');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Enter in the field saves', async () => {
    open('Anna');
    fetchMock.mockResolvedValue(answer(200, user('Anna B')));
    type('Anna B');
    expect(field().getAttribute('aria-required')).toBe('true');
    field().form!.requestSubmit();
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Cancel closes without a request', () => {
    open('Anna');
    type('Other');
    button('Cancel').click();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Escape closes without a request', () => {
    open('Anna');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('locks the field and buttons while saving', async () => {
    open('Anna');
    let finish!: (r: Response) => void;
    fetchMock.mockReturnValue(new Promise<Response>((r) => { finish = r; }));
    type('Anna B');
    button('Save').click();
    flushSync();
    expect(field().readOnly).toBe(true);
    expect(button('Cancel').disabled).toBe(true);
    expect(button('Save').getAttribute('aria-busy')).toBe('true');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(onClose).not.toHaveBeenCalled();
    button('Save').click();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    finish(answer(200, user('Anna B')));
    await settle();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('ProfileDialog: the photo', () => {
  it('Save is allowed when only a new photo was chosen, and sends only the photo', async () => {
    open('Anna');
    expect(blocked()).toBe(true);
    await pick();
    expect(blocked()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(answer(200, user('Anna', NEW)));
    await save();
    expect(sent()).toEqual(['POST /api/auth/me/photo?for=1']);
    expect(fetchMock.mock.calls[0][1].body).toBe(JPEG);
    expect(session.user?.photo).toBe(NEW);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Remove is sent at Save, not before', async () => {
    open('Anna', OLD);
    button('Remove').click();
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(blocked()).toBe(false);
    fetchMock.mockResolvedValueOnce(answer(200, user('Anna')));
    await save();
    expect(sent()).toEqual(['DELETE /api/auth/me/photo?for=1']);
    expect(session.user?.photo).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Cancel after choosing a photo sends nothing', async () => {
    open('Anna', OLD);
    await pick();
    button('Cancel').click();
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a photo refused after the name saved keeps the dialog open; Save retries only the photo', async () => {
    open('Anna');
    type('Anna B');
    await pick();
    fetchMock.mockResolvedValueOnce(answer(200, user('Anna B')))
      .mockResolvedValueOnce(answer(413, { detail: 'This photo is too large.' }));
    await save();
    expect(alertText()).toBe('This photo is too large.');
    expect(onClose).not.toHaveBeenCalled();
    expect(session.user?.full_name).toBe('Anna B');
    expect(field().getAttribute('aria-invalid')).toBeNull();
    fetchMock.mockResolvedValueOnce(answer(200, user('Anna B', NEW)));
    await save();
    expect(sent()).toEqual(['PATCH /api/auth/me?for=1', 'POST /api/auth/me/photo?for=1', 'POST /api/auth/me/photo?for=1']);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Save waits for a picture still being prepared', async () => {
    let finish!: (b: Blob) => void;
    vi.mocked(preparePhoto).mockImplementationOnce(() => new Promise<Blob>((r) => { finish = r; }));
    open('Anna');
    await pick();
    expect(blocked()).toBe(false);
    await save();
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(answer(200, user('Anna', NEW)));
    finish(JPEG);
    await settle();
    expect(sent()).toEqual(['POST /api/auth/me/photo?for=1']);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a refused picture alone leaves nothing to save', async () => {
    vi.mocked(preparePhoto).mockRejectedValueOnce(new PhotoPrepError(PHOTO_TOO_BIG_FILE));
    open('Anna');
    await pick();
    expect(alertText()).toBe(PHOTO_TOO_BIG_FILE);
    expect(blocked()).toBe(true);
  });

  it('another account signed in elsewhere: the app reloads', async () => {
    open('Anna');
    await pick();
    fetchMock.mockResolvedValueOnce(answer(409, { detail: 'x', error_code: 'other_account' }));
    await save();
    await vi.waitFor(() => expect(pageReload.reload).toHaveBeenCalledTimes(1));
    expect(alertText()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a 401 on a save goes to sign-in', async () => {
    open('Anna');
    fetchMock.mockResolvedValueOnce(answer(401, { detail: 'x' }));
    type('Anna B');
    await save();
    expect(signedOut).toHaveBeenCalledTimes(1);
  });

  it.each([['401', 401], ['409', 409], ['200', 200]])('a late %s after a new sign-in does nothing', async (_n, status) => {
    open('Anna');
    let finish!: (r: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => { finish = r; }));
    type('Anna B');
    await pick();
    await save();
    bumpSession();     // Log out
    bumpSession();     // signed in again
    const before = session.user;
    finish(answer(status, status === 200 ? user('Anna B') : { detail: 'x', error_code: 'other_account' }));
    await settle();
    expect(session.user).toBe(before);
    expect(signedOut).not.toHaveBeenCalled();
    expect(pageReload.reload).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(sent()).toEqual(['PATCH /api/auth/me?for=1']);
  });

  it('a save answering after the dialog is gone is not written', async () => {
    open('Anna');
    let finish!: (r: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => { finish = r; }));
    type('Anna B');
    await pick();
    await save();
    unmount(component!);
    component = null;
    finish(answer(200, user('Anna B')));
    await settle();
    expect(session.user?.full_name).toBe('Anna');
    expect(onClose).not.toHaveBeenCalled();
    expect(sent()).toEqual(['PATCH /api/auth/me?for=1']);
  });
});

describe('ProfileDialog: closing after a save whose answer was lost', () => {
  it('shows what the server stored, and deletes nothing', async () => {
    open('Anna');
    await pick();
    fetchMock.mockImplementationOnce(LOST);
    await save();
    expect(alertText()).toBe('Could not reach server. Check your connection.');
    fetchMock.mockResolvedValueOnce(answer(200, user('Anna', NEW)));
    button('Cancel').click();
    expect(onClose).toHaveBeenCalledTimes(1);   // closes at once
    unmount(component!);
    component = null;
    await settle();
    expect(sent()).toEqual(['POST /api/auth/me/photo?for=1', 'GET /api/auth/me']);
    expect(session.user?.photo).toBe(NEW);
  });

  it('also after a lost name answer', async () => {
    open('Anna');
    type('Anna B');
    fetchMock.mockImplementationOnce(LOST);
    await save();
    fetchMock.mockResolvedValueOnce(answer(200, user('Anna B')));
    button('Cancel').click();
    await settle();
    expect(session.user?.full_name).toBe('Anna B');
  });

  it('a refused save needs no second look', async () => {
    open('Anna');
    await pick();
    fetchMock.mockResolvedValueOnce(answer(413, { detail: 'This photo is too large.' }));
    await save();
    button('Cancel').click();
    await settle();
    expect(sent()).toEqual(['POST /api/auth/me/photo?for=1']);
  });

  it('that read is dropped after a new sign-in', async () => {
    open('Anna');
    await pick();
    fetchMock.mockImplementationOnce(LOST);
    await save();
    const finish = held();
    button('Cancel').click();
    await settle();
    bumpSession();
    bumpSession();
    finish(answer(200, user('Anna', NEW)));
    await settle();
    expect(session.user?.photo).toBeNull();
  });

  it('that read is dropped after a newer save', async () => {
    open('Anna');
    await pick();
    fetchMock.mockImplementationOnce(LOST);
    await save();
    const finish = held();
    button('Cancel').click();
    reopen();
    type('Newer');
    fetchMock.mockResolvedValueOnce(answer(200, user('Newer', NEW)));
    await save();
    finish(answer(200, user('Anna', OLD)));
    await settle();
    expect(session.user).toMatchObject({ full_name: 'Newer', photo: NEW });
  });

  it('that read is dropped after a newer photo save', async () => {
    open('Anna');
    await pick();
    fetchMock.mockImplementationOnce(LOST);
    await save();
    const finish = held();
    button('Cancel').click();
    reopen();
    await pick();
    fetchMock.mockResolvedValueOnce(answer(200, user('Anna', NEW)));
    await save();
    finish(answer(200, user('Anna', OLD)));
    await settle();
    expect(session.user?.photo).toBe(NEW);
  });

  it.each([['first', true], ['last', false]])('of two such reads, the later one counts when the older answers %s', async (_n, olderFirst) => {
    open('Anna');
    await pick();
    fetchMock.mockImplementationOnce(LOST);
    await save();
    const first = held();
    button('Cancel').click();
    reopen();
    await pick();
    fetchMock.mockImplementationOnce(LOST);
    await save();
    const second = held();
    button('Cancel').click();
    await settle();
    const answers = [() => first(answer(200, user('Anna', OLD))), () => second(answer(200, user('Anna', NEW)))];
    if (!olderFirst) answers.reverse();
    for (const a of answers) { a(); await settle(); expect(session.user?.photo).not.toBe(OLD); }
    expect(session.user?.photo).toBe(NEW);
  });

  it('reopened before that read answers: an untouched name follows it, a typed one is compared with it', async () => {
    open('Anna');
    type('Bea');
    fetchMock.mockImplementationOnce(LOST);
    await save();
    const finish = held();
    button('Cancel').click();
    reopen();
    expect(field().value).toBe('Anna');
    finish(answer(200, user('Bea')));
    await settle();
    expect(field().value).toBe('Bea');
    expect(blocked()).toBe(true);
    type('Anna');
    expect(blocked()).toBe(false);
  });

  it('a name typed before that read answers is kept', async () => {
    open('Anna');
    type('Bea');
    fetchMock.mockImplementationOnce(LOST);
    await save();
    const finish = held();
    button('Cancel').click();
    reopen();
    type('Cleo');
    finish(answer(200, user('Bea')));
    await settle();
    expect(field().value).toBe('Cleo');
  });
});

describe('ProfileDialog: late and unsure answers of the photo', () => {
  it('a photo save answering after a new sign-in is not written', async () => {
    open('Anna');
    await pick();
    let finish!: (r: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => { finish = r; }));
    await save();
    bumpSession();
    bumpSession();
    finish(answer(200, user('Anna', NEW)));
    await settle();
    expect(session.user?.photo).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a new sign-in while the picture is prepared: nothing is sent', async () => {
    let finish!: (b: Blob) => void;
    vi.mocked(preparePhoto).mockImplementationOnce(() => new Promise<Blob>((r) => { finish = r; }));
    open('Anna');
    type('Anna B');
    await pick();
    await save();
    bumpSession();
    bumpSession();
    finish(JPEG);
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a picture refused while Save waits stops the save, also of the name', async () => {
    let refuse!: (e: Error) => void;
    vi.mocked(preparePhoto).mockImplementationOnce(() => new Promise<Blob>((_, r) => { refuse = r; }));
    open('Anna');
    type('Anna B');
    await pick();
    await save();
    refuse(new PhotoPrepError(PHOTO_TOO_BIG_FILE));
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(alertText()).toBe(PHOTO_TOO_BIG_FILE);
    expect(onClose).not.toHaveBeenCalled();
    expect(button('Save').getAttribute('aria-busy')).not.toBe('true');
  });

  it('Remove after an upload whose answer was lost deletes it at Save', async () => {
    open('Anna');
    await pick();
    fetchMock.mockImplementationOnce(LOST);
    await save();
    button('Remove').click();
    await settle();
    expect(blocked()).toBe(false);
    fetchMock.mockResolvedValueOnce(answer(200, user('Anna')));
    await save();
    expect(sent()).toEqual(['POST /api/auth/me/photo?for=1', 'DELETE /api/auth/me/photo?for=1']);
  });

  it('the old name typed back after a lost name answer is saved again', async () => {
    open('Anna');
    type('Anna B');
    fetchMock.mockImplementationOnce(LOST);
    await save();
    type('Anna');
    expect(blocked()).toBe(false);
    fetchMock.mockResolvedValueOnce(answer(200, user('Anna')));
    await save();
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ full_name: 'Anna' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a server error counts as unsure; a read naming another account is dropped', async () => {
    open('Anna');
    await pick();
    fetchMock.mockResolvedValueOnce(answer(500, { detail: 'x' }));
    await save();
    const before = session.user;
    fetchMock.mockResolvedValueOnce(answer(200, { ...user('Bo'), id: 2 }));
    button('Cancel').click();
    await settle();
    expect(sent()).toEqual(['POST /api/auth/me/photo?for=1', 'GET /api/auth/me']);
    expect(session.user).toBe(before);
  });
});

describe('ProfileDialog: a removal still to be saved', () => {
  it('keeps the photo out of the preview when the name save brings it back', async () => {
    open('Anna');
    await pick();
    fetchMock.mockImplementationOnce(LOST);
    await save();
    button('Remove').click();
    type('Anna B');
    fetchMock.mockResolvedValueOnce(answer(200, user('Anna B', NEW))).mockResolvedValueOnce(answer(500, { detail: 'x' }));
    await save();
    expect(sent().slice(1)).toEqual(['PATCH /api/auth/me?for=1', 'DELETE /api/auth/me/photo?for=1']);
    expect(target.querySelector('.photo-preview img')).toBeNull();
    expect(button('Choose photo')).toBeTruthy();
  });
});
