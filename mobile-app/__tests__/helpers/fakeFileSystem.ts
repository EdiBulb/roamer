// In-memory stand-in for expo-file-system's File / Directory / Paths, so the storage code can
// be tested without a device. Only the parts the app uses are implemented.

// Kept on globalThis so the "disk" survives jest.resetModules() — tests use that to simulate
// restarting the app (fresh code, same files).
const store = globalThis as unknown as { __fsFiles?: Map<string, string>; __fsDirs?: Set<string> };
const files = (store.__fsFiles ??= new Map<string, string>());
const dirs = (store.__fsDirs ??= new Set<string>(['/document', '/cache']));

function join(parent: string | { uri: string }, name: string): string {
  const base = typeof parent === 'string' ? parent : parent.uri;
  return `${base}/${name}`;
}

export const Paths = { document: '/document', cache: '/cache' };

export class Directory {
  uri: string;
  constructor(parent: string | { uri: string }, name: string) {
    this.uri = join(parent, name);
  }
  get exists(): boolean {
    return dirs.has(this.uri);
  }
  create(): void {
    dirs.add(this.uri);
  }
  list(): (File | Directory)[] {
    const prefix = `${this.uri}/`;
    const out: (File | Directory)[] = [];
    for (const path of files.keys()) {
      if (path.startsWith(prefix) && !path.slice(prefix.length).includes('/')) {
        out.push(new File(this, path.slice(prefix.length)));
      }
    }
    return out;
  }
}

export class File {
  uri: string;
  name: string;
  constructor(parent: string | { uri: string }, name: string) {
    this.uri = join(parent, name);
    this.name = name;
  }
  get exists(): boolean {
    return files.has(this.uri);
  }
  create(): void {
    if (!files.has(this.uri)) files.set(this.uri, '');
  }
  write(content: string): void {
    files.set(this.uri, content);
  }
  delete(): void {
    files.delete(this.uri);
  }
  move(target: File): void {
    const content = files.get(this.uri);
    if (content === undefined) throw new Error(`move: ${this.uri} does not exist`);
    files.set(target.uri, content);
    files.delete(this.uri);
    this.uri = target.uri;
  }
  async text(): Promise<string> {
    const content = files.get(this.uri);
    if (content === undefined) throw new Error(`text: ${this.uri} does not exist`);
    return content;
  }
}

// ── Test helpers (not part of the real module) ──
export function __reset(): void {
  files.clear();
  dirs.clear();
  dirs.add('/document');
  dirs.add('/cache');
}

export function __writeRaw(path: string, content: string): void {
  files.set(path, content);
}

export function __paths(): string[] {
  return [...files.keys()].sort();
}
