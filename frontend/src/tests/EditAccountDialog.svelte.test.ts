import { it, expect, vi, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import EditAccountDialog from '../components/superuser/EditAccountDialog.svelte';
import { ApiError } from '../lib/api';
import type { PanelUser } from '../lib/superuser';
import { settle } from './support/settle';

let target: HTMLDivElement;
let cmp: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (cmp) unmount(cmp); cmp = null; target?.remove();
  document.documentElement.style.overflow = '';
  vi.restoreAllMocks();
});

const ANNA: PanelUser = {
  id: 9, email: 'aho@uni.dk', full_name: 'Anna Holm', photo: null, is_superuser: false, is_disabled: false,
  created_at: '2026-11-01T10:00:00Z', last_seen_at: null, admin_of: [], co_admin_of: [], teacher_runs: [{ id: 1, title: 'R1', course_name: 'Stat' }, { id: 2, title: 'R2', course_name: 'Stat' }], student_runs: [], has_data: true,
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function render(over: Record<string, any> = {}) {
  target = document.createElement('div');
  document.body.appendChild(target);
  const props = { user: ANNA, onSave: vi.fn(() => Promise.resolve()), onRemovePhoto: vi.fn(() => Promise.resolve()), onClose: vi.fn(), onAuth: vi.fn(), ...over };
  cmp = mount(EditAccountDialog, { target, props });
  flushSync();
  return props;
}
const panel = () => document.querySelector<HTMLElement>('section.modal-panel')!;
const field = (label: string) => [...panel().querySelectorAll<HTMLInputElement>('input')].find((i) => i.labels?.[0]?.textContent?.trim() === label)!;
const save = () => [...panel().querySelectorAll<HTMLButtonElement>('footer.modal-foot button')].find((b) => b.textContent!.trim() === 'Save')!;
function type(el: HTMLInputElement, v: string) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); flushSync(); }
const SIGN_IN = 'They will need to sign in again with the new address.';

it('is titled Edit account, with the name focused and both fields filled in (D24)', async () => {
  render(); await settle();
  expect(document.getElementById(panel().getAttribute('aria-labelledby')!)?.textContent).toBe('Edit account');
  expect(document.activeElement).toBe(field('Name'));
  expect(field('Name').value).toBe('Anna Holm');
  expect(field('Email').value).toBe('aho@uni.dk');
  expect(field('Email').type).toBe('email');
});

it('a nameless account starts with an empty name', async () => {
  render({ user: { ...ANNA, full_name: null } }); await settle();
  expect(field('Name').value).toBe('');
});

it('Save is blocked until something changes, and while the email is empty', async () => {
  const p = render(); await settle();
  expect(save().getAttribute('aria-disabled')).toBe('true');
  type(field('Name'), ' Anna Holm ');
  expect(save().getAttribute('aria-disabled')).toBe('true');
  type(field('Email'), 'x@uni.dk');
  expect(save().getAttribute('aria-disabled')).toBeNull();
  type(field('Email'), ' ');
  expect(save().getAttribute('aria-disabled')).toBe('true');
  save().click(); await settle();
  expect(p.onSave).not.toHaveBeenCalled();
});

it('Save sends only the changed fields, trimmed (D19)', async () => {
  const p = render(); await settle();
  type(field('Name'), ' Anna B. Holm ');
  save().click(); await settle();
  expect(p.onSave).toHaveBeenCalledWith({ full_name: 'Anna B. Holm' });
});

it('clearing the name sends no name', async () => {
  const p = render(); await settle();
  type(field('Name'), '  ');
  save().click(); await settle();
  expect(p.onSave).toHaveBeenCalledWith({ full_name: null });
});

it('a changed email says they will sign in again, and sends the email (D19)', async () => {
  const p = render(); await settle();
  expect(panel().textContent).not.toContain(SIGN_IN);
  type(field('Email'), ' anna@uni.dk ');
  expect(panel().textContent).toContain(SIGN_IN);
  save().click(); await settle();
  expect(p.onSave).toHaveBeenCalledWith({ email: 'anna@uni.dk' });
});

it('an email that differs only in case is no change: no warning, nothing to save', async () => {
  render(); await settle();
  type(field('Email'), ANNA.email.toUpperCase());
  expect(panel().textContent).not.toContain(SIGN_IN);
  expect(save().getAttribute('aria-disabled')).toBe('true');
});

it("a 409 keeps the dialog open with the server's sentence and the input", async () => {
  const p = render({ onSave: vi.fn(() => Promise.reject(new ApiError(409, 'An account with this email already exists'))) }); await settle();
  type(field('Email'), 'ole@uni.dk');
  save().click(); await settle();
  expect(panel().querySelector('[role="alert"]')?.textContent?.trim()).toBe('An account with this email already exists');
  expect(field('Email').value).toBe('ole@uni.dk');
  expect(p.onClose).not.toHaveBeenCalled();
});

it("a superuser's email can't be changed here; the name can (D21)", async () => {
  const p = render({ user: { ...ANNA, is_superuser: true } }); await settle();
  expect(field('Email').readOnly).toBe(true);
  expect(panel().textContent).toContain("A superuser's email can't be changed here.");
  type(field('Name'), 'Sergey');
  save().click(); await settle();
  expect(p.onSave).toHaveBeenCalledWith({ full_name: 'Sergey' });
});

it('a 422 naming the name marks that field invalid and ties the sentence to it', async () => {
  render({ onSave: vi.fn(() => Promise.reject(new ApiError(422, [{ loc: ['body', 'full_name'], msg: 'Value error, The name is too long', type: 'value_error' }]))) });
  await settle();
  type(field('Name'), 'A very long name');
  save().click(); await settle();
  const err = panel().querySelector<HTMLElement>('[role="alert"]')!;
  expect(err.textContent?.trim()).toBe('The name is too long');
  expect(field('Name').getAttribute('aria-invalid')).toBe('true');
  expect(field('Name').getAttribute('aria-describedby')).toBe(err.id);
  expect(field('Email').hasAttribute('aria-invalid')).toBe(false);
  expect(panel().querySelector('form')!.hasAttribute('aria-describedby')).toBe(false);
});

const PHOTO = '/api/superuser/T/users/9/photo?v=a';
const press = (label: string) => {
  [...panel().querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent!.trim() === label)!.click();
  flushSync();
};
const has = (label: string) => [...panel().querySelectorAll('button')].some((b) => b.textContent!.trim() === label);

it('shows the photo with Remove photo; without a photo, the silhouette alone', async () => {
  render({ user: { ...ANNA, photo: PHOTO } }); await settle();
  expect(panel().querySelector('.avatar img')?.getAttribute('src')).toBe(PHOTO);
  expect(has('Remove photo')).toBe(true);
  unmount(cmp!); cmp = null; target.remove();
  render(); await settle();
  expect(panel().querySelector('.avatar svg')).not.toBeNull();
  expect(panel().querySelector('.avatar img')).toBeNull();
  expect(has('Remove photo')).toBe(false);
});

it('Remove photo asks first; Cancel goes back to its button', async () => {
  const onRemovePhoto = vi.fn(() => Promise.resolve());
  render({ user: { ...ANNA, photo: PHOTO }, onRemovePhoto }); await settle();
  press('Remove photo'); await settle();
  expect(panel().textContent).toContain('Remove this photo?');
  [...panel().querySelectorAll<HTMLButtonElement>('.inline-confirm button')].find((b) => b.textContent!.trim() === 'Cancel')!.click();
  await settle();
  expect(onRemovePhoto).not.toHaveBeenCalled();
  expect((document.activeElement as HTMLElement).textContent?.trim()).toBe('Remove photo');
});

it('a removal keeps what was typed, and Save waits for it', async () => {
  let finish!: () => void;
  const props = $state({ user: { ...ANNA, photo: PHOTO as string | null }, onSave: vi.fn(() => Promise.resolve()), onClose: vi.fn(), onAuth: vi.fn(),
    onRemovePhoto: vi.fn(() => new Promise<void>((r) => { finish = r; })) });
  target = document.createElement('div');
  document.body.appendChild(target);
  cmp = mount(EditAccountDialog, { target, props });
  await settle();
  type(field('Name'), 'Anna B'); type(field('Email'), 'b@uni.dk');
  press('Remove photo'); await settle();
  press('Remove'); await settle();
  expect(props.onRemovePhoto).toHaveBeenCalledTimes(1);
  save().click(); await settle();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(props.onSave).not.toHaveBeenCalled();
  expect(props.onClose).not.toHaveBeenCalled();
  props.user = { ...props.user, photo: null };
  finish(); await settle();
  expect(has('Remove photo')).toBe(false);
  expect(panel().querySelector('[role="status"]')?.textContent).toBe('Photo removed.');
  expect(field('Name').value).toBe('Anna B');
  expect(field('Email').value).toBe('b@uni.dk');
  expect(document.activeElement).toBe(field('Name'));
  save().click(); await settle();
  expect(props.onSave).toHaveBeenCalledWith({ full_name: 'Anna B', email: 'b@uni.dk' });
});

it('a removal that ends while the person types elsewhere leaves the focus there', async () => {
  let finish!: () => void;
  render({ user: { ...ANNA, photo: PHOTO }, onRemovePhoto: vi.fn(() => new Promise<void>((r) => { finish = r; })) }); await settle();
  press('Remove photo'); await settle();
  press('Remove'); await settle();
  field('Email').focus();
  finish(); await settle();
  expect(panel().querySelector('[role="status"]')?.textContent).toBe('Photo removed.');
  expect(document.activeElement).toBe(field('Email'));
});

it('a failed removal says why and keeps the photo', async () => {
  render({ user: { ...ANNA, photo: PHOTO }, onRemovePhoto: vi.fn(() => Promise.reject(new ApiError(500, 'Boom'))) }); await settle();
  press('Remove photo'); await settle();
  press('Remove'); await settle();
  expect(panel().querySelector('[role="alert"]')?.textContent?.trim()).toBeTruthy();
  expect(panel().querySelector('.avatar img')).not.toBeNull();
  expect(has('Remove photo')).toBe(true);
  expect((document.activeElement as HTMLElement).textContent?.trim()).toBe('Remove photo');
  expect(panel().querySelector('[role="status"]')?.textContent).toBe('');
});
