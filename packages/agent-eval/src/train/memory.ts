import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { freemem } from 'node:os';

/**
 * Keeps a long run from exhausting the machine. Each agent execution is a separate OpenCode process (hundreds of MB to over a GB),
 * so before every execution that has to run, the guard waits until enough physical memory is free. Waiting costs time, not memory;
 * if the memory does not come back within `maxWaitMs` the run stops with a clear message (the saved results let it continue later).
 *
 * Admissions are serialised and followed by a short settle time, so several workers cannot all start in the same moment when memory
 * recovers: the next check sees the memory the previous process has taken.
 */

export class MemoryPressureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MemoryPressureError';
  }
}

export interface WaitState {
  state: 'waiting' | 'ready';
  freeMb: number;
  minFreeMb: number;
  waitedMs: number;
}

export interface MemoryGuardOptions {
  /** Start an execution only when at least this much memory is free. 0 switches the guard off. */
  minFreeMb: number;
  /** How often free memory is looked at while waiting (default 5 s). */
  pollMs?: number;
  /** Give up after this long below the minimum (default 60 min). */
  maxWaitMs?: number;
  /** Rest after every execution (default 0). */
  pauseMs?: number;
  /** After admitting an execution, wait this long before the next admission (default 2 s). */
  settleMs?: number;
  /** Free physical memory in MB; injectable for tests. */
  freeMb?: () => number;
  sleep?: (ms: number) => Promise<void>;
  onWait?: (s: WaitState) => void;
}

export interface MemoryGuard {
  /** Resolves when an execution may start. Throws MemoryPressureError after `maxWaitMs`. */
  ready(): Promise<void>;
  /** Rest between executions (low-memory mode). */
  after(): Promise<void>;
  readonly stats: { waits: number; waitedMs: number };
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Memory a new process can really get, in MB. `os.freemem()` is only right on Windows: on Linux it is MemFree (the page cache counts
 * as used, so a healthy machine looks nearly full) and on macOS it is the free pages alone. Those two are read the way the system
 * itself reports "available": MemAvailable from /proc/meminfo, and free + inactive + speculative + purgeable pages from vm_stat.
 */
export interface MemoryReaders {
  platform: NodeJS.Platform;
  readFile: (path: string) => string;
  run: (command: string, args: string[]) => string;
  osFreeMb: () => number;
}

const realReaders = (): MemoryReaders => ({
  platform: process.platform,
  readFile: (p) => readFileSync(p, 'utf-8'),
  run: (c, a) => execFileSync(c, a, { encoding: 'utf-8', timeout: 2000, windowsHide: true }),
  osFreeMb: () => Math.floor(freemem() / (1024 * 1024)),
});

/** `MemAvailable` (kB) of /proc/meminfo as MB; without it (very old kernels) MemFree + Buffers + Cached. */
export function parseMeminfoMb(text: string): number | undefined {
  const kb = (name: string): number | undefined => {
    const m = new RegExp(`^${name}:\\s+(\\d+)\\s*kB`, 'm').exec(text);
    return m ? Number(m[1]) : undefined;
  };
  const avail = kb('MemAvailable');
  if (avail !== undefined) return Math.floor(avail / 1024);
  const free = kb('MemFree');
  if (free === undefined) return undefined;
  return Math.floor((free + (kb('Buffers') ?? 0) + (kb('Cached') ?? 0)) / 1024);
}

/** vm_stat: free + inactive + speculative + purgeable pages, times the page size in its header. */
export function parseVmStatMb(text: string): number | undefined {
  const size = /page size of (\d+) bytes/.exec(text);
  const pages = (name: string): number => {
    const m = new RegExp(`^Pages ${name}:\\s+(\\d+)`, 'm').exec(text);
    return m ? Number(m[1]) : 0;
  };
  if (!size) return undefined;
  const total = pages('free') + pages('inactive') + pages('speculative') + pages('purgeable');
  return total > 0 ? Math.floor((total * Number(size[1])) / (1024 * 1024)) : undefined;
}

export function availableMemoryMb(r: MemoryReaders = realReaders()): number {
  try {
    if (r.platform === 'linux') {
      const v = parseMeminfoMb(r.readFile('/proc/meminfo'));
      if (v !== undefined) return v;
    } else if (r.platform === 'darwin') {
      const v = parseVmStatMb(r.run('vm_stat', []));
      if (v !== undefined) return v;
    }
  } catch {
    /* fall back to what Node reports */
  }
  return r.osFreeMb();
}

const systemFreeMb = (): number => availableMemoryMb();

export function createMemoryGuard(o: MemoryGuardOptions): MemoryGuard {
  const poll = o.pollMs ?? 5000;
  const maxWait = o.maxWaitMs ?? 60 * 60_000;
  const settle = o.settleMs ?? 2000;
  const sleep = o.sleep ?? defaultSleep;
  const free = o.freeMb ?? systemFreeMb;
  const stats = { waits: 0, waitedMs: 0 };

  const admit = async (): Promise<void> => {
    if (o.minFreeMb <= 0) return;
    let waited = 0;
    let announced = false;
    for (;;) {
      const f = free();
      if (f >= o.minFreeMb) {
        if (announced) o.onWait?.({ state: 'ready', freeMb: f, minFreeMb: o.minFreeMb, waitedMs: waited });
        stats.waitedMs += waited;
        if (settle > 0) await sleep(settle);
        return;
      }
      if (!announced) stats.waits++;
      announced = true;
      o.onWait?.({ state: 'waiting', freeMb: f, minFreeMb: o.minFreeMb, waitedMs: waited });
      if (waited >= maxWait) {
        stats.waitedMs += waited;
        throw new MemoryPressureError(`free memory stayed below ${o.minFreeMb} MB for ${Math.round(waited / 60000)} min (now ${f} MB). Nothing is lost: results already computed are saved, so run the same command again when memory is free.`);
      }
      await sleep(poll);
      waited += poll;
    }
  };

  let chain: Promise<void> = Promise.resolve();
  return {
    stats,
    ready(): Promise<void> {
      const p = chain.then(admit);
      chain = p.catch(() => undefined);
      return p;
    },
    async after(): Promise<void> {
      if ((o.pauseMs ?? 0) > 0) await sleep(o.pauseMs!);
    },
  };
}

/** Defaults and the "low memory" preset, in one place so the CLI, the dashboard and the tests agree. */
export interface ResourceOptions {
  lowMemory?: boolean;
  /** MB; 0 = no guard. */
  minFreeMem?: number;
  /** Minutes to wait for memory before giving up. */
  maxWait?: number;
  /** Seconds of rest after every execution. */
  pause?: number;
  /** false = do not read or write saved results. */
  cache?: boolean;
  parallel?: number;
}

export interface ResolvedResources {
  parallel: number | undefined;
  minFreeMb: number;
  maxWaitMs: number;
  pauseMs: number;
  useCache: boolean;
  /** One line for the run header. */
  summary: string;
}

/** `AGENT_EVAL_MIN_FREE_MEM` (MB) sets the default guard for every run on a machine (0 = off); an option on the command wins. */
const fromEnv = (env: NodeJS.ProcessEnv): number | undefined => {
  const raw = env['AGENT_EVAL_MIN_FREE_MEM']?.trim();
  const n = raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

export function resolveResources(o: ResourceOptions, env: NodeJS.ProcessEnv = process.env): ResolvedResources {
  const low = o.lowMemory === true;
  const minFreeMb = o.minFreeMem !== undefined ? o.minFreeMem : (fromEnv(env) ?? (low ? 3072 : 1536));
  const maxWaitMs = (o.maxWait ?? (low ? 180 : 60)) * 60_000;
  const pauseMs = (o.pause ?? (low ? 3 : 0)) * 1000;
  const parallel = low ? 1 : o.parallel;
  const useCache = o.cache !== false;
  const summary = `${low ? 'low-memory mode: ' : ''}${parallel ? `${parallel} run${parallel > 1 ? 's' : ''} at a time` : 'runs one at a time'}, ${minFreeMb > 0 ? `waits while less than ${minFreeMb} MB is free (up to ${Math.round(maxWaitMs / 60000)} min)` : 'memory guard off'}${pauseMs > 0 ? `, ${pauseMs / 1000} s rest between runs` : ''}, results ${useCache ? 'saved and reused' : 'not saved (--no-cache)'}`;
  return { parallel, minFreeMb, maxWaitMs, pauseMs, useCache, summary };
}

/** Thrown when the number of NEW executions a run was allowed has been used up. Results already computed are saved. */
export class RunBudgetReached extends Error {
  constructor(readonly done: number, readonly limit: number) {
    super(`stopped after ${done} new run(s), the limit you set (${limit}). Results already computed are saved: run the same command again to continue.`);
    this.name = 'RunBudgetReached';
  }
}

/**
 * Limits how many executions actually run. The guard is asked only before an execution that has to run (a reused result does not
 * ask), so a limit of 50 means 50 new runs and a repeat of the same command carries on with the rest.
 */
export function limitRuns(inner: MemoryGuard | undefined, limit: number): MemoryGuard {
  let admitted = 0;
  return {
    get stats() {
      return inner?.stats ?? { waits: 0, waitedMs: 0 };
    },
    async ready(): Promise<void> {
      if (admitted >= limit) throw new RunBudgetReached(admitted, limit);
      admitted++;
      await inner?.ready();
    },
    async after(): Promise<void> {
      await inner?.after();
    },
  };
}
