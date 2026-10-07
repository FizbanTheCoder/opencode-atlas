import { NextResponse } from 'next/server';
import { resolve } from 'node:path';
import { getDbPath } from './agent-eval-paths';
import { existingAllowedProject, projectAtlasConfig, projectSessionExpect, projectSessionPrices, projectSessionThresholds } from './allowed-project';
// Compiled agent-eval modules (the dashboard runs against `dist/`, which `agent-eval dashboard` keeps fresh).
import { projectKey, resolveSessionsDir } from '../../../dist/sessions/store.js';

/** Session store location + project key for an allowlisted project, or an error response. */
export function sessionsScope(rawProject: string | null | undefined): { dir: string; key: string; project: string; atlasConfig?: string; thresholds?: Record<string, unknown>; expect?: Record<string, unknown>; prices?: Record<string, unknown> } | NextResponse {
  if (!rawProject) return NextResponse.json({ error: 'project is required' }, { status: 400 });
  const project = existingAllowedProject(rawProject);
  if (!project) return NextResponse.json({ error: 'Not an allowlisted project directory' }, { status: 400 });
  const atlasConfig = projectAtlasConfig(project);
  const thresholds = projectSessionThresholds(project);
  const expect = projectSessionExpect(project);
  const prices = projectSessionPrices(project);
  return { dir: resolveSessionsDir({ dbPath: getDbPath() }), key: projectKey(resolve(project)), project, ...(atlasConfig ? { atlasConfig } : {}), ...(thresholds ? { thresholds } : {}), ...(expect ? { expect } : {}), ...(prices ? { prices } : {}) };
}

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
