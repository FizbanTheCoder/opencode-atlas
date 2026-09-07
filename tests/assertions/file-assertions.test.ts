import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertFileExists } from '../../src/assertions/file-exists.js';
import { assertFileContains } from '../../src/assertions/file-contains.js';

describe('file assertions', () => {
  const testDir = join(process.cwd(), 'tmp-test-files');

  beforeEach(() => {
    // Create test directory
    mkdirSync(testDir, { recursive: true });
  });

  afterEach(() => {
    // Cleanup
    rmSync(testDir, { recursive: true, force: true });
  });

  describe('assertFileExists', () => {
    it('passes when file exists', () => {
      const filePath = join(testDir, 'test.md');
      writeFileSync(filePath, 'content');

      const result = assertFileExists('test.md', testDir);

      expect(result.passed).toBe(true);
      expect(result.type).toBe('file_exists');
      expect(result.message).toBeUndefined();
    });

    it('fails when file does not exist', () => {
      const result = assertFileExists('nonexistent.md', testDir);

      expect(result.passed).toBe(false);
      expect(result.message).toContain('File does not exist');
    });

    it('fails when path is a directory', () => {
      const dirPath = join(testDir, 'subdir');
      mkdirSync(dirPath);

      const result = assertFileExists('subdir', testDir);

      expect(result.passed).toBe(false);
      expect(result.message).toContain('is not a file');
    });

    it('resolves relative paths against cwd', () => {
      const filePath = join(testDir, 'nested', 'file.txt');
      mkdirSync(join(testDir, 'nested'), { recursive: true });
      writeFileSync(filePath, 'test');

      const result = assertFileExists('nested/file.txt', testDir);

      expect(result.passed).toBe(true);
    });

    it('fails when a relative path escapes the workspace', () => {
      writeFileSync(join(process.cwd(), 'tmp-test-files-secret.txt'), 'nope');
      try {
        const result = assertFileExists('../tmp-test-files-secret.txt', testDir);
        expect(result.passed).toBe(false);
        expect(result.message).toMatch(/escapes workspace/i);
      } finally {
        rmSync(join(process.cwd(), 'tmp-test-files-secret.txt'), { force: true });
      }
    });

    it('fails when an absolute path is outside the workspace', () => {
      const result = assertFileExists('/etc/passwd', testDir);
      expect(result.passed).toBe(false);
      expect(result.message).toMatch(/escapes workspace/i);
    });
  });

  describe('assertFileContains', () => {
    const content = `
Feature: Login
  As a new user
  I want to log in to the website
  So that the system can remember my data

Scenario #1: Successful login
  Given A user brings up the login pop-up
  When A user enters valid credentials
  Then A user should be logged in
`;

    beforeEach(() => {
      writeFileSync(join(testDir, 'login.feature'), content);
    });

    it('passes when file contains substring (value)', () => {
      const result = assertFileContains('login.feature', 'Feature: Login', undefined, testDir);

      expect(result.passed).toBe(true);
      expect(result.type).toBe('file_contains');
      expect(result.message).toBeUndefined();
    });

    it('passes when file matches regex pattern', () => {
      const result = assertFileContains(
        'login.feature',
        undefined,
        'Scenario #\\d+:.*login',
        testDir,
      );

      expect(result.passed).toBe(true);
    });

    it('fails when substring not found', () => {
      const result = assertFileContains('login.feature', 'nonexistent text', undefined, testDir);

      expect(result.passed).toBe(false);
      expect(result.message).toContain('does not contain');
    });

    it('fails when pattern does not match', () => {
      const result = assertFileContains(
        'login.feature',
        undefined,
        'Scenario #999:',
        testDir,
      );

      expect(result.passed).toBe(false);
      expect(result.message).toContain('does not match pattern');
    });

    it('fails when file does not exist', () => {
      const result = assertFileContains('missing.md', 'anything', undefined, testDir);

      expect(result.passed).toBe(false);
      expect(result.message).toContain('File does not exist');
    });

    it('fails when a relative path escapes the workspace', () => {
      const result = assertFileContains('../package.json', 'agent-eval', undefined, testDir);
      expect(result.passed).toBe(false);
      expect(result.message).toMatch(/escapes workspace/i);
    });

    it('supports multiline regex patterns', () => {
      const result = assertFileContains(
        'login.feature',
        undefined,
        '(?s)Feature:.*Scenario',
        testDir,
      );

      expect(result.passed).toBe(true);
    });

    it('checks multiple conditions with multiple assertions', () => {
      // Check structure
      const hasFeature = assertFileContains('login.feature', 'Feature: Login', undefined, testDir);
      const hasScenario = assertFileContains('login.feature', undefined, 'Scenario #1:', testDir);
      const hasGiven = assertFileContains('login.feature', 'Given', undefined, testDir);
      const hasWhen = assertFileContains('login.feature', 'When', undefined, testDir);
      const hasThen = assertFileContains('login.feature', 'Then', undefined, testDir);

      expect(hasFeature.passed).toBe(true);
      expect(hasScenario.passed).toBe(true);
      expect(hasGiven.passed).toBe(true);
      expect(hasWhen.passed).toBe(true);
      expect(hasThen.passed).toBe(true);
    });
  });
});
