// A press begun while busy never acts, even if it ends after (Codex, Task 17).
export function pressGuard(busy: () => boolean) {
  let began = false;
  return {
    // Space clicks on keyup and a mouse on mouseup; note the state at the first keydown or mousedown.
    start(e: KeyboardEvent | MouseEvent): void {
      if (e instanceof KeyboardEvent) {
        if (e.key !== ' ' && e.key !== 'Enter') return;
        // Enter clicks on each repeat: a held Enter acts once. Space repeats are ignored (it clicks on keyup).
        if (e.repeat) { if (e.key === 'Enter') began = true; return; }
      }
      began = busy();
    },
    run(fn: () => void): void {
      const stale = began;
      began = false;
      if (!busy() && !stale) fn();
    },
  };
}
