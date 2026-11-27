// Read a Mathion course archive (.tar.gz or .tar) in the browser: mathion-course.json and the assets/ files.
import {
  READ_CAPS, ReadError, WHITESPACE, chunksOf, cleanPath, isOsJunk, joined, openArchive, wellFormed, type ReadCaps,
} from '../olx/readExport';
import { readTar, TarError, type TarEntry } from '../olx/tar';
import { blobKey, type ArchiveSource, type ImportLimits } from '../olx/types';

export type ArchiveFile = { name: string; size: number };
export type ImportBody = { document: unknown; files: ArchiveFile[] };
export type ArchiveRead = { body: ImportBody; blobs: Map<string, Blob> };

const MB = 1024 * 1024;
const DOC = 'mathion-course.json';
const ASSETS = 'assets/';
const MAX_NAME = 255; // the server's file-name length, in code points
const MAX_DEPTH = 64; // the server's JSON parser stops near 200 levels; a real document has about 15

const NOT_ARCHIVE = 'This file is not a Mathion course archive. Pick a .tar.gz file made by Download on a version.';
const TRUNCATED = 'The archive ends too early. Download it again.';
const DAMAGED = 'The archive is damaged. Download it again.';
const UNREADABLE = 'The file could not be read. Pick it again.';
const NO_GZIP = 'This browser cannot open .tar.gz files. Update it, or unpack the archive and pick the .tar file.';
const UNSAFE = 'The archive has an entry with an unsafe path, so it was not read.';
const DOC_DAMAGED = 'mathion-course.json is damaged, so the archive cannot be imported.';
const docInvalid = (where: string) => `mathion-course.json holds text that is not valid (${where}), so the archive cannot be imported.`;
const TOO_LARGE_JSON = 'The course text is too large to send (over 40 MB), so it cannot be imported.';
const TOO_MANY_FILES = 'The archive holds more than 20 000 files, so it cannot be imported.';

const mb = (n: number) => `${(n / MB).toFixed(1)} MB`;
const shown = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, '?');

type Path = (string | number)[];
const LISTS: Record<string, string> = { blocks: 'Block', sequences: 'Sequence', items: 'Item', questions: 'Question', options: 'Option' };

/** A place in the document as the server's reasons name it: "Block 1 › Item 2: title". */
function place(path: Path): string {
  const parts: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < path.length; i++) {
    const k = path[i];
    if (typeof k === 'string' && Object.hasOwn(LISTS, k) && typeof path[i + 1] === 'number') {
      parts.push(`${LISTS[k]} ${(path[++i] as number) + 1}`);
    } else if (!parts.length && !rest.length && (k === 'version' || k === 'course')) {
      parts.push(k === 'version' ? 'Version' : 'Course');
    } else {
      rest.push([...String(k)].slice(0, 100).join(''));
    }
  }
  const where = parts.join(' › ') || 'The archive';
  return rest.length ? `${where}: ${rest.join('.')}` : where;
}

/** What in the parsed document the server's JSON parser would refuse with a bare 422. */
function badValue(value: unknown): string | null {
  // only containers are stacked; a path is built when one is
  const leaf = (v: unknown, path: () => Path): string | null => {
    if (typeof v === 'string') return wellFormed(v) ? null : docInvalid(place(path()));
    if (typeof v === 'number' && !Number.isFinite(v)) return DOC_DAMAGED; // 1e400 would be sent as null
    return null;
  };
  if (value === null || typeof value !== 'object') return leaf(value, () => []);
  const stack: [object, Path][] = [[value, []]];
  while (stack.length) {
    const [v, path] = stack.pop()!;
    if (path.length > MAX_DEPTH) return DOC_DAMAGED;
    const visit = (k: string | number, inner: unknown): string | null => {
      if (inner !== null && typeof inner === 'object') {
        stack.push([inner, [...path, k]]);
        return null;
      }
      return path.length + 1 > MAX_DEPTH ? DOC_DAMAGED : leaf(inner, () => [...path, k]);
    };
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const bad = visit(i, v[i]);
        if (bad) return bad;
      }
    } else {
      for (const k of Object.keys(v)) {
        if (!wellFormed(k)) return docInvalid(path.length ? `${place(path)}, a field name` : 'a field name');
        const bad = visit(k, (v as Record<string, unknown>)[k]);
        if (bad) return bad;
      }
    }
  }
  return null;
}

async function readDocument(entry: TarEntry, caps: ReadCaps): Promise<unknown> {
  if (entry.size > caps.jsonBytes) throw new ReadError(TOO_LARGE_JSON);
  const data = joined(await chunksOf(entry.body!));
  let doc: unknown;
  try {
    doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } catch {
    throw new ReadError(DOC_DAMAGED);
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) throw new ReadError(DOC_DAMAGED);
  const bad = badValue(doc);
  if (bad) throw new ReadError(bad);
  return doc;
}

async function extract(file: ArchiveSource, limits: ImportLimits, caps: ReadCaps): Promise<ArchiveRead> {
  let document: unknown;
  let found = false;
  let stray: string | null = null; // named only once the file is known to be an archive
  let deferred: ReadError | null = null; // likewise
  let nested: string | null = null; // a folder holding the document, as when someone re-packs the archive
  const files: ArchiveFile[] = [];
  const blobs = new Map<string, Blob>();
  const seen = new Set<string>();
  let kept = 0;
  const tooMuch = () => new ReadError(`The archive's files add up to more than the course version limit of ${mb(limits.maxTotalBytes)}, so it cannot be imported.`);

  const addFile = async (name: string, entry: TarEntry) => {
    if (seen.has(name)) {
      deferred ??= new ReadError(`The archive holds the file “${shown(name)}” twice.`);
      return entry.body!.cancel();
    }
    seen.add(name);
    if ([...name].length > MAX_NAME) {
      throw new ReadError(`The file “${shown([...name].slice(0, 40).join(''))}…” has a name longer than ${MAX_NAME} characters, so it cannot be uploaded.`);
    }
    if (files.length + 1 > caps.fileEntries) throw new ReadError(TOO_MANY_FILES);
    const empty = () => new ReadError(`The file “${shown(name)}” in the archive is empty, so it cannot be uploaded.`);
    if (entry.size === 0) {
      deferred ??= empty();
      return entry.body!.cancel();
    }
    files.push({ name, size: entry.size });
    if (entry.size > limits.maxFileBytes) return entry.body!.cancel(); // listed so the check names it
    const overTotal = () => kept + entry.size > limits.maxTotalBytes;
    if (entry.size >= MB && overTotal()) throw tooMuch(); // never buffer a big file past the limit
    const chunks = await chunksOf(entry.body!);
    if (entry.size < MB && chunks.every((c) => c.every((b) => WHITESPACE.has(b)))) {
      deferred ??= empty();
      return;
    }
    if (overTotal()) throw tooMuch();
    kept += entry.size;
    blobs.set(blobKey('static', name), new Blob(chunks));
  };

  for await (const entry of readTar(await openArchive(file, caps))) {
    if (entry.type !== 'file') {
      await entry.body?.cancel();
      continue;
    }
    const path = cleanPath(entry.path);
    if (path === null) throw new ReadError(UNSAFE);
    if (isOsJunk(path)) {
      await entry.body?.cancel();
      continue;
    }
    if (path === DOC) {
      if (found) throw new ReadError(DOC_DAMAGED);
      found = true;
      document = await readDocument(entry, caps);
    } else if (path.startsWith(ASSETS) && !path.slice(ASSETS.length).includes('/')) {
      await addFile(path.slice(ASSETS.length), entry);
    } else {
      if (path.endsWith(`/${DOC}`)) nested ??= path.slice(0, -DOC.length - 1);
      stray ??= path;
      await entry.body?.cancel();
    }
  }
  if (!found && nested !== null) {
    throw new ReadError(`The archive has ${DOC} inside the folder “${shown(nested)}”. Pick the .tar.gz file made by Download, not a re-packed folder.`);
  }
  if (!found) throw new ReadError(NOT_ARCHIVE);
  if (deferred) throw deferred;
  if (stray !== null) throw new ReadError(`The archive holds “${shown(stray)}”, which is not part of a Mathion course archive.`);
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { body: { document, files }, blobs };
}

/** Read the archive in one pass; nothing read is executed or rendered. */
export async function readArchive(file: ArchiveSource, limits: ImportLimits, caps: ReadCaps = READ_CAPS): Promise<ArchiveRead> {
  try {
    const read = await extract(file, limits, caps);
    if (new TextEncoder().encode(JSON.stringify(read.body)).length > caps.jsonBytes) throw new ReadError(TOO_LARGE_JSON);
    return read;
  } catch (err) {
    if (err instanceof ReadError) {
      throw err.message.startsWith('This browser cannot open') ? new ReadError(NO_GZIP) : err;
    }
    if (err instanceof TarError) throw new ReadError(err.code === 'truncated' ? TRUNCATED : NOT_ARCHIVE);
    if (err instanceof DOMException) throw new ReadError(UNREADABLE); // the picked file changed or went away
    throw new ReadError(DAMAGED); // the gzip stream failed (a TypeError) or anything else
  }
}
