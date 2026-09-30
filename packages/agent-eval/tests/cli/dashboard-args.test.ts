import { describe, it, expect } from 'vitest';
import { dashboardNextArgs } from '../../src/cli/dashboard.js';

describe('dashboardNextArgs', () => {
  it('binds Next to 127.0.0.1 in both dev and prod', () => {
    expect(dashboardNextArgs({ port: '3001' })).toEqual([
      'next',
      'dev',
      '--hostname',
      '127.0.0.1',
      '--port',
      '3001',
      '--turbopack',
    ]);
    expect(dashboardNextArgs({ port: '4000', prod: true })).toEqual([
      'next',
      'start',
      '--hostname',
      '127.0.0.1',
      '--port',
      '4000',
    ]);
  });
});
