import * as fs from 'node:fs';
import * as path from 'node:path';

interface FileShape<T> {
  version: 1;
  items: T[];
}

/**
 * A small durable collection backed by one JSON file — no database required.
 *
 * - The whole collection is kept in memory and every write rewrites the file atomically
 *   (write a temp file, then rename), so a crash never leaves a half-written file.
 * - The file is written before the in-memory copy changes, so a failed write leaves both unchanged.
 * - Writes are synchronous, which makes check-then-insert race-free inside one Node.js process.
 *
 * Limits: one process per data folder, and comfortable up to tens of thousands of records. Beyond that, implement
 * the repository interfaces (e.g. SyncLogRepository) on a real database instead.
 */
export class JsonCollection<T extends { id: string }> {
  private items: Map<string, T> | null = null;

  constructor(readonly filePath: string) {}

  all(): T[] {
    return [...this.map().values()].map(clone);
  }

  get(id: string): T | undefined {
    const item = this.map().get(id);
    return item ? clone(item) : undefined;
  }

  find(predicate: (item: T) => boolean): T | undefined {
    for (const item of this.map().values()) if (predicate(item)) return clone(item);
    return undefined;
  }

  filter(predicate: (item: T) => boolean): T[] {
    return [...this.map().values()].filter(predicate).map(clone);
  }

  insert(item: T): T {
    if (this.map().has(item.id)) throw new Error(`Duplicate id "${item.id}" in ${path.basename(this.filePath)}`);
    return this.commit(item);
  }

  /** Shallow-merges `patch` into the stored item. Returns undefined if the id does not exist. */
  update(id: string, patch: Partial<T>): T | undefined {
    const current = this.map().get(id);
    if (!current) return undefined;
    return this.commit({ ...current, ...patch, id: current.id });
  }

  upsert(item: T): T {
    return this.commit(item);
  }

  private commit(item: T): T {
    const next = new Map(this.map());
    next.set(item.id, clone(item));
    this.write(next);
    this.items = next;
    return clone(item);
  }

  private map(): Map<string, T> {
    if (!this.items) this.items = this.read();
    return this.items;
  }

  private read(): Map<string, T> {
    if (!fs.existsSync(this.filePath)) return new Map();
    const text = fs.readFileSync(this.filePath, 'utf8');
    if (!text.trim()) return new Map();

    let parsed: FileShape<T>;
    try {
      parsed = JSON.parse(text) as FileShape<T>;
    } catch (error) {
      throw new Error(`${this.filePath} is not valid JSON (${(error as Error).message}). Fix or move the file; it was not modified.`);
    }
    if (parsed?.version !== 1 || !Array.isArray(parsed.items)) {
      throw new Error(`${this.filePath} is not a nepal-ird-sync data file (expected {"version":1,"items":[...]}). It was not modified.`);
    }
    return new Map(parsed.items.map((item) => [item.id, item]));
  }

  private write(items: Map<string, T>): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const body: FileShape<T> = { version: 1, items: [...items.values()] };
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(body, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}
