// Full page loads, in one place so tests can stand in for them.
type Loc = Pick<Location, 'href' | 'assign' | 'reload'>;
type Hist = Pick<History, 'state' | 'replaceState'>;

export function fullLoad(address: string, loc: Loc = location, hist: Hist = history): void {
  // Without a fragment, assign always loads a new page.
  if (!address.includes('#')) {
    loc.assign(address);
    return;
  }
  const to = new URL(address, loc.href);
  const here = new URL(loc.href);
  if (to.pathname + to.search !== here.pathname + here.search) {
    loc.assign(address);
    return;
  }
  // Same page address: assign would only jump to the fragment, so reload.
  if (to.hash !== here.hash) hist.replaceState(hist.state, '', to.href);
  loc.reload();
}

// Loads the current address as a new page, fragment or not.
export function reloadPage(loc: Loc): void {
  loc.reload();
}

// No parameters, so it is safe as an event handler.
export function reloadHere(): void {
  reloadPage(location);
}
