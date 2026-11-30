import { test } from 'node:test';
import assert from 'node:assert/strict';
import { step, shouldHandleKey } from '../assets/gallery.js';

test('step wraps both ways', () => {
  assert.equal(step(0, -1, 6), 5);
  assert.equal(step(5, 1, 6), 0);
  assert.equal(step(2, 1, 6), 3);
});

test('arrow keys move the gallery outside text fields', () => {
  assert.equal(shouldHandleKey({ key: 'ArrowRight', target: { tagName: 'DIV' } }), true);
  assert.equal(shouldHandleKey({ key: 'ArrowLeft', target: { tagName: 'BUTTON' } }), true);
});

test('typing, other keys and browser shortcuts are left alone', () => {
  assert.equal(shouldHandleKey({ key: 'ArrowRight', target: { tagName: 'INPUT' } }), false);
  assert.equal(shouldHandleKey({ key: 'ArrowLeft', target: { tagName: 'TEXTAREA' } }), false);
  assert.equal(shouldHandleKey({ key: 'ArrowLeft', target: { tagName: 'SELECT' } }), false);
  assert.equal(shouldHandleKey({ key: 'ArrowLeft', target: { isContentEditable: true } }), false);
  assert.equal(shouldHandleKey({ key: 'Enter', target: { tagName: 'DIV' } }), false);
  assert.equal(shouldHandleKey({ key: 'ArrowLeft', altKey: true, target: { tagName: 'DIV' } }), false);
  assert.equal(shouldHandleKey({ key: 'ArrowRight', metaKey: true, target: { tagName: 'DIV' } }), false);
});
