import { Directory, File, Paths } from 'expo-file-system';

// Small JSON-file helpers. Runs and areas are stored as one file each instead of in
// AsyncStorage, because AsyncStorage on Android caps a single value at ~2 MB and the
// whole database at 6 MB — a few dozen runs with GPS traces would exceed that.

export function dataDir(name: string, base: 'document' | 'cache' = 'document'): Directory {
  const dir = new Directory(base === 'cache' ? Paths.cache : Paths.document, name);
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

// Writes to a temp file first and then swaps it in, so if the app is killed mid-write
// the previous version of the file is still intact (a half-written file would be
// unreadable and the run/area would be lost).
export function writeJsonFile(dir: Directory, fileName: string, data: unknown): void {
  const tmp = new File(dir, `${fileName}.tmp`);
  if (tmp.exists) tmp.delete();
  tmp.create();
  tmp.write(JSON.stringify(data));

  const target = new File(dir, fileName);
  if (target.exists) target.delete();
  tmp.move(target);
}

// Returns null for a missing or unreadable file, so one corrupt file never takes
// the rest of the data down with it.
export async function readJsonFile<T>(dir: Directory, fileName: string): Promise<T | null> {
  try {
    const file = new File(dir, fileName);
    if (!file.exists) return null;
    return JSON.parse(await file.text()) as T;
  } catch {
    return null;
  }
}

export function deleteJsonFile(dir: Directory, fileName: string): void {
  const file = new File(dir, fileName);
  if (file.exists) file.delete();
}

export async function readAllJsonFiles<T>(dir: Directory): Promise<T[]> {
  const names = dir
    .list()
    .filter((entry): entry is File => entry instanceof File && entry.name.endsWith('.json'))
    .map((file) => file.name);
  const items = await Promise.all(names.map((name) => readJsonFile<T>(dir, name)));
  return items.filter((item): item is Awaited<T> & {} => item !== null) as T[];
}
