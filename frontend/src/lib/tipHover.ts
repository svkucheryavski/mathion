// A hover tip the pointer can move onto: leaving the anchor waits, entering the tip stays.
export function tipHover(close: () => void, delayMs = 150): {
  leaveAnchor(): void;
  enterTip(): void;
  leaveTip(): void;
  cancel(): void;
} {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return {
    leaveAnchor() {
      cancel();
      timer = setTimeout(() => { timer = null; close(); }, delayMs);
    },
    enterTip: cancel,
    leaveTip() { cancel(); close(); },
    cancel,
  };
}
