// The Your name dialog: a person changes their own name (own-name design).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import OwnNameDialog from '../components/chrome/OwnNameDialog.svelte';
import { session } from '../stores/session.svelte';
import { settle } from './support/settle';

const user = (full_name: string | null) => ({
  id: 1, email: 'u@x', full_name, is_superuser: false, is_disabled: false, photo_url: null,
  has_course_admin: true, has_main_admin: false, has_run_teacher: true,
});

let target: HTMLDivElement;
let component: ReturnType<typeof mount> | null = null;
let onClose: ReturnType<typeof vi.fn>;
let fetchMock: ReturnType<typeof vi.fn>;

function open(name: string | null) {
  session.user = user(name);
  onClose = vi.fn();
  component = mount(OwnNameDialog, { target, props: { onClose } });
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
});

afterEach(() => {
  if (component) { unmount(component); component = null; }
  document.body.removeChild(target);
  vi.unstubAllGlobals();
  session.user = null;
});

describe('OwnNameDialog', () => {
  it('is titled Your name, with a Name field holding the current name', () => {
    open('Anna Berg');
    const dialog = target.querySelector('[role="dialog"]')!;
    const title = document.getElementById(dialog.getAttribute('aria-labelledby')!);
    expect(title?.textContent).toBe('Your name');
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
    fetchMock.mockResolvedValue(answer(200, user('Anna Berg')));
    type(' Anna Berg ');
    button('Save').click();
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe('/api/auth/me?for=1');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ full_name: 'Anna Berg' });
    expect(session.user?.full_name).toBe('Anna Berg');
    expect(session.user?.has_run_teacher).toBe(true);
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
