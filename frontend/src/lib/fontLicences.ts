// Build step: ships the font licence texts (file name → text) as /fonts/<name> in the app.
type Asset = { type: 'asset'; fileName: string; source: string };

export function fontLicences(texts: Record<string, string>) {
  return {
    name: 'font-licences',
    apply: 'build' as const,
    generateBundle(this: { emitFile(file: Asset): string }) {
      if (Object.keys(texts).length === 0) throw new Error('No font licence texts found next to the fonts');
      for (const [name, source] of Object.entries(texts)) {
        this.emitFile({ type: 'asset', fileName: `fonts/${name}`, source });
      }
    },
  };
}
