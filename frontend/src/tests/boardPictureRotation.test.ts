import { it, expect } from 'vitest';
import background from '../components/editor/quiz/board/BackgroundModal.svelte?raw';
import picture from '../components/editor/quiz/board/BoardPicture.svelte?raw';

// Spec: board pictures are drawn with image-orientation none in the editor, the picker's thumbnails too.
it.each([
  ['BackgroundModal .bd-thumb', background, '.bd-thumb'],
  ['BoardPicture img', picture, 'img'],
])('%s ignores the EXIF rotation', (_, src, sel) => {
  const rules = [...src.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1]!.split(',').some((s) => s.trim().endsWith(sel)));
  expect(rules.some((m) => /image-orientation:\s*none/.test(m[2]!))).toBe(true);
});
