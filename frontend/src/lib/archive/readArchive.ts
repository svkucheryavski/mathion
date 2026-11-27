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
const DOC_INVALID = 'mathion-course.json holds text that is not valid, so the archive cannot be imported.';
const TOO_LARGE_JSON = 'The course text is too large to send (over 40 MB), so it cannot be imported.';
const TOO_MANY_FILES = 'The archive holds more than 20 000 files, so it cannot be imported.';

const mb = (n: number) => `${(n / MB).toFixed(1)} MB`;
const shown = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, '?');

/** What in the parsed document the server's JSON parser would refuse with a bare 422. */
function badValue(value: unknown): typeof DOC_DAMAGED | typeof DOC_INVALID | null {
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length) {
    const [v, depth] = stack.pop()!;
    if (depth > MAX_DEPTH) return DOC_DAMAGED;
    if (typeof v === 'string') {
      if (!wellFormed(v)) return DOC_INVALID;
    } else if (typeof v === 'number') {
      if (!Number.isFinite(v)) return DOC_DAMAGED; // 1e400 would be sent as null
    } else if (Array.isArray(v)) {
      for (const inner of v) stack.push([inner, depth + 1]);
    } else if (v !== null && typeof v === 'object') {
      for (const [k, inner] of Object.entries(v)) {
        if (!wellFormed(k)) return DOC_INVALID;
        stack.push([inner, depth + 1]);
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
      stray ??= path;
      await entry.body?.cancel();
    }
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
