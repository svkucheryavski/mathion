import { test, expect } from 'vitest';
import { TimeZoneForm } from '../lib/panelForms/timeZoneForm.svelte';

const Z = ['Asia/Kolkata', 'Europe/Copenhagen', 'UTC'];

test('nothing saved: the browser zone is chosen and can be saved, but is no change', () => {
  const f = new TimeZoneForm('', Z, 'Europe/Copenhagen');
  expect([f.value, f.changed, f.savable]).toEqual(['Europe/Copenhagen', false, true]);
  expect(f.body()).toEqual({ time_zone: 'Europe/Copenhagen' });
});

test('a browser zone the server does not know: nothing is chosen', () => {
  const f = new TimeZoneForm('', Z, 'Mars/Base');
  expect([f.value, f.changed, f.savable]).toEqual(['', false, false]);
  f.value = 'UTC';
  expect([f.changed, f.savable]).toEqual([true, true]);
});

test('a saved zone is shown and is not savable until changed', () => {
  const f = new TimeZoneForm('UTC', Z, 'Europe/Copenhagen');
  expect([f.value, f.changed, f.savable]).toEqual(['UTC', false, false]);
  f.value = 'Asia/Kolkata';
  expect([f.changed, f.savable]).toEqual([true, true]);
  f.value = 'UTC';
  expect([f.changed, f.savable]).toEqual([false, false]);
});

test('a saved zone the server no longer knows: nothing is chosen', () => {
  const f = new TimeZoneForm('Mars/Base', Z, 'UTC');
  expect([f.value, f.changed, f.savable]).toEqual(['', false, false]);
});

test("the browser's own zone is used when none is given", () => {
  expect(new TimeZoneForm('', Z).value).toBe('Europe/Copenhagen');   // npm test sets TZ
});
