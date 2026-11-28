// Whether this page started on a preview address (a "preview document").

export function isPreviewPath(path: string): boolean {
  const s = path.split('/').filter(Boolean);
  return s[0] === 'preview' && s[1] === 'v' && (s.length === 3 || (s.length === 5 && s[3] === 'seq'));
}

let previewDocument = typeof location !== 'undefined' && isPreviewPath(location.pathname);

export function isPreviewDocument(): boolean {
  return previewDocument;
}

export function __setPreviewDocumentForTests(v: boolean): void {
  previewDocument = v;
}
