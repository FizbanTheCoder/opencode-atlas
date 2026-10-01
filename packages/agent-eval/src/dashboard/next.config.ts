import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Monorepo root (packages/agent-eval/src/dashboard → ../../../..). In the pnpm workspace the Next.js package and
// `opencode-atlas` are symlinked from the root store, so tracing/turbopack must see the whole monorepo — otherwise
// `next dev --turbopack` fails with "Next.js package not found" (observed 2026-10-01).
const monorepoRoot = resolve(__dirname, '..', '..', '..', '..');

const nextConfig: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: monorepoRoot,
  turbopack: { root: monorepoRoot },
  // Don't bundle native modules / the atlas library (it uses dynamic import() for atlas.config.*) - speeds up dev compilation
  serverExternalPackages: ['better-sqlite3', 'opencode-atlas'],
};

export default nextConfig;
