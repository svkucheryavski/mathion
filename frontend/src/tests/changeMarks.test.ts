import { describe, it, expect } from 'vitest';
import { ApiError } from '../lib/api';
import {
  BASE_HEADER, changedElsewhere, changedSentence, lastChangeSentence, withBase, type Changed,
} from '../lib/changeMarks';

const now = new Date('2026-12-06T12:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const refused = (body: Record<string, unknown>, status = 412) =>
  new ApiError(status, 'Someone else changed this meanwhile.', body.error_code as string | undefined, body);

describe('changedSentence', () => {
  const at = ago(5 * MIN);
  it.each([
    ['item', 'Lars Holm changed this item 5 minutes ago.'],
    ['block', 'Lars Holm changed this block 5 minutes ago.'],
    ['sequence', 'Lars Holm changed this sequence 5 minutes ago.'],
    ['settings', 'Lars Holm changed the version settings 5 minutes ago.'],
    ['version', 'Lars Holm changed this version 5 minutes ago.'],
  ] as const)('names the %s', (unit, text) => {
    expect(changedSentence({ unit, by: 'Lars Holm', at, no: 2 }, now)).toBe(text);
  });

  it('says Someone when the account is gone', () => {
    expect(changedSentence({ unit: 'item', by: null, at, no: 2 }, now)).toBe('Someone changed this item 5 minutes ago.');
  });

  it('a time slightly in the future reads just now', () => {
    const c: Changed = { unit: 'item', by: 'Lars Holm', at: new Date(now.getTime() + 30_000).toISOString(), no: 2 };
    expect(changedSentence(c, now)).toBe('Lars Holm changed this item just now.');
  });

  it('a change 400 days old reads 1 year ago', () => {
    expect(changedSentence({ unit: 'version', by: 'Lars Holm', at: ago(400 * DAY), no: 2 }, now))
      .toBe('Lars Holm changed this version 1 year ago.');
  });
});

describe('lastChangeSentence', () => {
  const mark = { no: 3, by_id: 7, by: 'Lars Holm', at: ago(HOUR) };
  it('names someone else', () => {
    expect(lastChangeSentence(mark, 1, now)).toBe('Lars Holm changed it 1 hour ago.');
  });
  it('is null for my own change', () => {
    expect(lastChangeSentence(mark, 7, now)).toBeNull();
  });
  it('is null when nobody changed it since the upgrade', () => {
    expect(lastChangeSentence({ no: 0, by_id: null, by: null, at: null }, 1, now)).toBeNull();
  });
  it('says Someone for a deleted writer', () => {
    expect(lastChangeSentence({ no: 3, by_id: null, by: null, at: ago(HOUR) }, 1, now))
      .toBe('Someone changed it 1 hour ago.');
  });
  it('a deleted writer is never me, even with no one signed in', () => {
    expect(lastChangeSentence({ no: 3, by_id: null, by: null, at: ago(HOUR) }, null, now))
      .toBe('Someone changed it 1 hour ago.');
  });
});

describe('changedElsewhere', () => {
  const body = { detail: 'x', error_code: 'changed_elsewhere', unit: 'block', by: 'Lars Holm', at: ago(MIN), no: 4 };
  it('reads a 412 with the code', () => {
    expect(changedElsewhere(refused(body))).toEqual({ unit: 'block', by: 'Lars Holm', at: body.at, no: 4 });
  });
  it('a 409 is not it', () => {
    expect(changedElsewhere(refused(body, 409))).toBeNull();
  });
  it('a 412 without the code is not it', () => {
    expect(changedElsewhere(refused({ ...body, error_code: undefined }))).toBeNull();
  });
  it('anything else is not it', () => {
    expect(changedElsewhere(new TypeError('Failed to fetch'))).toBeNull();
    expect(changedElsewhere(null)).toBeNull();
  });
});

describe('withBase', () => {
  it('carries the number in the header', () => {
    expect(BASE_HEADER).toBe('X-Mathion-Base');
    expect(new Headers(withBase(5).headers).get('X-Mathion-Base')).toBe('5');
  });
});
