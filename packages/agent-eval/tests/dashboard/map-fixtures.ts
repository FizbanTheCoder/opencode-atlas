import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AtlasGraph } from 'opencode-atlas';
import type { AtlasRuntime } from '../../src/dashboard/lib/atlas-client.js';

const here = dirname(fileURLToPath(import.meta.url));

/** Hand-written small graph of the atlas package + the matching runtime overlay of this test suite. */
export const loadSmall = (): { graph: AtlasGraph; runtime: AtlasRuntime } => ({
  graph: JSON.parse(readFileSync(join(here, '..', '..', '..', 'atlas', 'tests', 'fixtures', 'graph.small.json'), 'utf-8')) as AtlasGraph,
  runtime: JSON.parse(readFileSync(join(here, 'fixtures', 'runtime.small.json'), 'utf-8')) as AtlasRuntime,
});

export const dashboardDir = join(here, '..', '..', 'src', 'dashboard');
