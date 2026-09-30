import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const __dirname = dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: resolve(__dirname, '..', '..'),
  // Don't bundle native modules - speeds up dev compilation
  serverExternalPackages: ['better-sqlite3'],
};

export default nextConfig;
