import { describe, it, expect, vi } from 'vitest';
import { fullLoad, reloadPage, reloadHere } from '../lib/preview/pageNav';

// A stand-in for window.location, which jsdom does not let tests spy on.
function fakeLocation(href: string) {
  const u = new URL(href);
  return { href: u.href, pathname: u.pathname, search: u.search, hash: u.hash, assign: vi.fn(), reload: vi.fn() };
}

describe('page loads', () => {
  it('a full load of the current address reloads, also with a fragment', () => {
    const loc = fakeLocation('http://localhost/courses/alg/seq/2#item=5');
    const hist = { state: null, replaceState: vi.fn() };
    fullLoad('/courses/alg/seq/2#item=5', loc, hist);
    expect(loc.reload).toHaveBeenCalledTimes(1);
    expect(loc.assign).not.toHaveBeenCalled();
    expect(hist.replaceState).not.toHaveBeenCalled();
  });

  it('a full load that differs only in the fragment sets the address, then reloads', () => {
    const loc = fakeLocation('http://localhost/preview/v/6/seq/2#item=5');
    const hist = { state: null, replaceState: vi.fn() };
    fullLoad('/preview/v/6/seq/2#item=9', loc, hist);
    expect(hist.replaceState.mock.calls).toEqual([[null, '', 'http://localhost/preview/v/6/seq/2#item=9']]);
    expect(loc.reload).toHaveBeenCalledTimes(1);
    expect(loc.assign).not.toHaveBeenCalled();
  });

  it('a full load of another address assigns it', () => {
    const loc = fakeLocation('http://localhost/preview/v/5/seq/2#item=5');
    fullLoad('/courses', loc, { state: null, replaceState: vi.fn() });
    fullLoad('/courses/alg/seq/2#item=5', loc, { state: null, replaceState: vi.fn() });
    expect(loc.assign.mock.calls).toEqual([['/courses'], ['/courses/alg/seq/2#item=5']]);
    expect(loc.reload).not.toHaveBeenCalled();
  });

  it('the current address without a fragment assigns it, which loads a new page', () => {
    const loc = fakeLocation('http://localhost/preview/v/5');
    fullLoad('/preview/v/5', loc, { state: null, replaceState: vi.fn() });
    expect(loc.assign.mock.calls).toEqual([['/preview/v/5']]);
  });

  it('reloadHere takes no arguments, so a click event cannot stand in for the location', () => {
    expect(reloadHere.length).toBe(0);
  });

  it('a reload of the page reloads, so a fragment cannot turn it into a jump', () => {
    const loc = fakeLocation('http://localhost/preview/v/5/seq/2#item=11');
    reloadPage(loc);
    expect(loc.reload).toHaveBeenCalledTimes(1);
    expect(loc.assign).not.toHaveBeenCalled();
  });
});
