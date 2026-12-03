// The Home gallery and the copy buttons. No autoplay.

export function step(index, delta, count) {
  return (((index + delta) % count) + count) % count;
}

const TYPING = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

export function shouldHandleKey(event) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return false;
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return false;
  const target = event.target ?? {};
  return !TYPING.has(target.tagName) && !target.isContentEditable;
}

// The gallery's box against the window: any part on screen counts.
export function inView(rect, height) {
  return rect.bottom > 0 && rect.top < height;
}

export function initGallery(root) {
  const track = root.querySelector('.slides');
  const slides = [...track.children];
  const caption = root.querySelector('.caption');
  const dots = root.querySelector('.dots');
  let index = 0;

  const buttons = slides.map((_, n) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'dot';
    b.setAttribute('aria-label', `Screenshot ${n + 1} of ${slides.length}`);
    b.addEventListener('click', () => show(n));
    dots.append(b);
    return b;
  });

  function show(n) {
    index = n;
    track.style.transform = `translateX(${-100 * n}%)`;
    slides.forEach((s, k) => {
      s.setAttribute('aria-hidden', String(k !== n));
      s.inert = k !== n;
    });
    buttons.forEach((b, k) => b.setAttribute('aria-current', String(k === n)));
    const text = slides[n].dataset.caption ?? '';
    if (caption.textContent !== text) caption.textContent = text;  // no announcement on load
  }

  root.querySelector('.prev').addEventListener('click', () => show(step(index, -1, slides.length)));
  root.querySelector('.next').addEventListener('click', () => show(step(index, 1, slides.length)));
  document.addEventListener('keydown', (e) => {
    if (shouldHandleKey(e) && inView(root.getBoundingClientRect(), window.innerHeight)) {
      show(step(index, e.key === 'ArrowLeft' ? -1 : 1, slides.length));
    }
  });
  // Load the later pictures once the page is in, so switching shows them at once.
  window.addEventListener('load', () => {
    for (const img of root.querySelectorAll('img[loading="lazy"]')) img.loading = 'eager';
  });
  show(0);
  root.classList.add('ready');
}

export function initCopyButtons(doc) {
  const buttons = doc.querySelectorAll('button[data-copy]');
  if (!buttons.length) return;
  const status = doc.createElement('p');
  status.className = 'visually-hidden';
  status.setAttribute('role', 'status');
  doc.body.append(status);
  for (const button of buttons) {
    let timer;
    button.addEventListener('click', async () => {
      const code = doc.getElementById(button.dataset.copy);
      let said;
      try {
        await navigator.clipboard.writeText(code.textContent.trim());
        button.textContent = said = 'Copied';
      } catch {
        // No clipboard (an old browser or plain http): select the text instead.
        getSelection().selectAllChildren(code);
        button.textContent = 'Selected';
        said = 'Selected; copy it with the keyboard';
      }
      status.textContent = '';  // empty first, so a repeat is announced again
      setTimeout(() => { status.textContent = said; }, 50);
      clearTimeout(timer);
      timer = setTimeout(() => { button.textContent = 'Copy'; status.textContent = ''; }, 1600);
    });
  }
}

if (typeof document !== 'undefined') {
  document.querySelectorAll('[data-gallery]').forEach(initGallery);
  initCopyButtons(document);
}
