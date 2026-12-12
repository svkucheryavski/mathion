// Inert parse (no image loads), so entities read as characters; no LaTeX annotations.
export function plainText(html: string): string {
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  body.querySelectorAll('annotation').forEach((a) => a.remove());
  return (body.textContent ?? '').replace(/\s+/g, ' ').trim();
}
