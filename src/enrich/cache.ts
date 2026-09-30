import path from "node:path";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { normalizeEnrichResult, type EnrichResult } from "./llm.js";

export interface CacheEntry {
  input: { nodeId: string; path: string };
  result: EnrichResult;
  model: string;
  promptVersion: string;
  createdAt: string;
}

/** sha256(content + "\n" + promptVersion + "\n" + model) — any change to the file, the prompt or the model misses the cache. */
export function cacheKey(content: string, promptVersion: string, model: string): string {
  return createHash("sha256").update(`${content}\n${promptVersion}\n${model}`, "utf8").digest("hex");
}

/**
 * Default location: inside the tool's cwd, never inside the scanned repository (which is treated as read-only).
 * `.opencode-atlas/` is git-ignored in this repo.
 */
export function defaultCacheDir(cwd: string = process.cwd()): string {
  return path.join(cwd, ".opencode-atlas", "cache");
}

export class EnrichCache {
  constructor(readonly dir: string) {}

  file(key: string): string {
    return path.join(this.dir, `${key}.json`);
  }

  async get(key: string): Promise<CacheEntry | undefined> {
    let text: string;
    try {
      text = await readFile(this.file(key), "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw err;
    }
    try {
      const raw = JSON.parse(text) as Partial<CacheEntry>;
      if (!raw || typeof raw !== "object" || !raw.input || !raw.result) return undefined;
      return { ...raw, result: normalizeEnrichResult(raw.result) } as CacheEntry;
    } catch {
      return undefined; // corrupt entry → miss; it is overwritten by the next set()
    }
  }

  async set(key: string, entry: CacheEntry): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.file(key), JSON.stringify(entry, null, 2) + "\n", "utf8");
  }
}
