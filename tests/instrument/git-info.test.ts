import { describe, it, expect } from 'vitest';
import { getGitInfo } from '../../src/instrument/git-info.js';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';

describe('getGitInfo', () => {
  it('returns info for the current repository', async () => {
    const info = await getGitInfo();

    expect(info).not.toBeNull();
    expect(info!.branch).toBeTruthy();
    expect(info!.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(typeof info!.dirty).toBe('boolean');
  });

  it('returns null for a non-git directory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'git-info-test-'));
    const info = await getGitInfo(dir);

    expect(info).toBeNull();
  });
});
