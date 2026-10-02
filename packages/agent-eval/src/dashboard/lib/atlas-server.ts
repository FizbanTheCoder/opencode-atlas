/**
 * Server-side glue between the dashboard API routes and `opencode-atlas` (S6).
 *  - `loadMapPayload(root)`: `buildGraph` + optional runtime file (`atlas-runtime.json`) → `MapPayload`.
 *  - `subscribeGraph(root, cb)`: one `watchProject` watcher per project, cached on `globalThis` so Next's
 *    dev HMR and route re-evaluation do not spawn duplicate chokidar instances; closed 30 s after the last client.
 *
 * `applyOverlay` (S5b) is used when the installed atlas build exports it; otherwise the runtime is passed to the
 * client, which applies the same algorithm locally (`applyRuntimeLocally`).
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AtlasGraph, AtlasWatcher } from 'opencode-atlas';
import { getRepoRoot } from './agent-eval-paths';
import { projectAtlasConfig } from './allowed-project';
import type { AtlasRuntime, MapPayload } from './atlas-client';

type AtlasModule = typeof import('opencode-atlas') & {
  applyOverlay?: (graph: AtlasGraph, runtime: AtlasRuntime) => AtlasGraph;
};

let atlasModule: Promise<AtlasModule> | undefined;
function atlas(): Promise<AtlasModule> {
  atlasModule ??= import('opencode-atlas') as Promise<AtlasModule>;
  return atlasModule;
}

export async function buildProjectGraph(root: string): Promise<AtlasGraph> {
  const a = await atlas();
  return a.buildGraph(root, await a.loadConfig(root, projectAtlasConfig(root)));
}

/** Candidate locations of the S5a export, first existing wins. */
export function runtimeFileCandidates(root: string): string[] {
  const fromEnv = process.env['ATLAS_RUNTIME_FILE'];
  return [
    ...(fromEnv ? [resolve(fromEnv)] : []),
    join(root, 'atlas-runtime.json'),
    join(root, 'out', 'atlas-runtime.json'),
    join(getRepoRoot(), 'out', 'atlas-runtime.json'),
  ];
}

/**
 * Parsed `atlas-runtime.json` per file, valid while mtime + size are unchanged (S15): every graph rebuild of every SSE
 * client used to re-read and re-parse a multi-megabyte file. One entry per candidate path, so the cache is bounded by
 * the number of projects.
 */
const runtimeCache = new Map<string, { mtimeMs: number; size: number; runtime: AtlasRuntime }>();

export function loadRuntime(root: string): { runtime?: AtlasRuntime; source?: string } {
  for (const file of runtimeFileCandidates(root)) {
    if (!existsSync(file)) {
      runtimeCache.delete(file);
      continue;
    }
    try {
      const st = statSync(file);
      const cached = runtimeCache.get(file);
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return { runtime: cached.runtime, source: file };
      const parsed = JSON.parse(readFileSync(file, 'utf-8')) as AtlasRuntime;
      if (parsed && typeof parsed === 'object' && parsed.nodes) {
        runtimeCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, runtime: parsed });
        return { runtime: parsed, source: file };
      }
    } catch {
      /* unreadable → treated as absent; the UI says "no runtime data" */
    }
  }
  return {};
}

/** Applies the overlay with the atlas implementation when available (S5b), else leaves it to the client. */
export async function overlay(graph: AtlasGraph, runtime: AtlasRuntime | undefined): Promise<{ graph: AtlasGraph; applied: boolean }> {
  if (!runtime) return { graph, applied: false };
  const a = await atlas();
  if (typeof a.applyOverlay === 'function') {
    try {
      return { graph: a.applyOverlay(graph, runtime), applied: true };
    } catch {
      return { graph, applied: false };
    }
  }
  return { graph, applied: false };
}

export async function loadMapPayload(root: string): Promise<MapPayload> {
  const graph = await buildProjectGraph(root);
  return withRuntime(graph, root);
}

export async function withRuntime(graph: AtlasGraph, root: string): Promise<MapPayload> {
  const { runtime, source } = loadRuntime(root);
  const { graph: overlaid, applied } = await overlay(graph, runtime);
  return { graph: overlaid, runtime, overlayApplied: applied, runtimeSource: source };
}

// ---------------------------------------------------------------------------------------------------
// Watcher registry (one per project root)
// ---------------------------------------------------------------------------------------------------

type GraphListener = (graph: AtlasGraph, changedPaths: string[]) => void;
type ErrorListener = (err: Error) => void;

interface WatcherEntry {
  watcher: Promise<AtlasWatcher>;
  clients: number;
  idleTimer?: NodeJS.Timeout;
}

const IDLE_CLOSE_MS = 30_000;

const registry: Map<string, WatcherEntry> = ((globalThis as Record<string, unknown>)['__atlasWatchers'] ??= new Map()) as Map<string, WatcherEntry>;

async function getEntry(root: string): Promise<WatcherEntry> {
  const key = resolve(root);
  let entry = registry.get(key);
  if (!entry) {
    const a = await atlas();
    entry = { watcher: a.loadConfig(key, projectAtlasConfig(key)).then((config) => a.watchProject(key, { config })), clients: 0 };
    registry.set(key, entry);
    entry.watcher.catch(() => registry.delete(key));
  }
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }
  return entry;
}

/**
 * Subscribes to graph rebuilds of `root`. Resolves with the current graph and an unsubscribe function.
 * The watcher survives client churn (page reloads) for 30 s, then closes.
 */
export async function subscribeGraph(root: string, onGraph: GraphListener, onError: ErrorListener): Promise<{ graph: AtlasGraph; unsubscribe: () => void }> {
  const entry = await getEntry(root);
  const watcher = await entry.watcher;
  entry.clients++;
  watcher.on('graph', onGraph).on('error', onError);
  let done = false;
  const unsubscribe = () => {
    if (done) return;
    done = true;
    watcher.off('graph', onGraph).off('error', onError);
    entry.clients--;
    if (entry.clients <= 0) {
      entry.idleTimer = setTimeout(() => {
        const key = resolve(root);
        if (registry.get(key) === entry && entry.clients <= 0) {
          registry.delete(key);
          void watcher.close();
        }
      }, IDLE_CLOSE_MS);
      entry.idleTimer.unref?.();
    }
  };
  return { graph: watcher.graph, unsubscribe };
}

/** Number of live watchers (diagnostics / tests). */
export function activeWatcherCount(): number {
  return registry.size;
}
