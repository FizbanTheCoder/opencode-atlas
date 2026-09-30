import { describe, it, expect } from 'vitest';
import {
  isOrchestratorIncomplete,
  isOrchestratorTerminal,
  classifyCheckpoint,
  buildCheckpointContinuation,
} from '../../src/runner/orchestrator-continue.js';

describe('orchestrator-continue', () => {
  describe('infrastructure checkpoints', () => {
    const quotaOutput = `
      | Phase reached | Phase 1, step 1 (syntax validation) |
      | Delegations attempted | 2 × @test-wizard-gauge-validator |
      | Failure | You have exceeded your monthly quota |
      
      Options:
      1. Fix environment — restore quota/availability, then re-send
      2. Abort — stop here
      
      Stopping now.
    `;

    it('detects quota exceeded as incomplete', () => {
      expect(isOrchestratorIncomplete(quotaOutput)).toBe(true);
      expect(isOrchestratorTerminal(quotaOutput)).toBe(false);
    });

    it('classifies as infrastructure checkpoint', () => {
      expect(classifyCheckpoint(quotaOutput)).toBe('infrastructure');
    });

    it('builds auto-retry continuation', () => {
      const cont = buildCheckpointContinuation(quotaOutput);
      expect(cont).toContain('UNATTENDED EVAL AUTO-RETRY');
      expect(cont).toContain('option 1');
      expect(cont).toContain('Do not wait for human');
    });

    it('detects infrastructure blocked', () => {
      const output = `
        HUMAN CHECKPOINT — infrastructure blocked
        Subagent dispatch failing due to infrastructure issues.
      `;
      expect(classifyCheckpoint(output)).toBe('infrastructure');
    });

    it('detects subagent dispatch failed', () => {
      const output = `
        Subagent dispatch failed: quota.
        Cannot proceed.
      `;
      expect(classifyCheckpoint(output)).toBe('infrastructure');
    });
  });

  describe('options detection', () => {
    it('detects numbered options list', () => {
      const output = `
        Options:
        1. Fix quota
        2. Abort
      `;
      expect(isOrchestratorIncomplete(output)).toBe(true);
    });

    it('does not detect options without numbers', () => {
      const output = `
        Options available but no list provided.
      `;
      // Will still be incomplete if other patterns match
      expect(isOrchestratorIncomplete(output)).toBe(false);
    });
  });

  describe('C gaps checkpoint', () => {
    const cGapsOutput = `
      STATE  cycle: 1/3 | C gaps: 2 | attempts: 0 | scenario: not created
      
      HUMAN CHECKPOINT (C)
      
      Options:
      1. Continue building
      2. Stop here
    `;

    it('detects C gaps', () => {
      expect(classifyCheckpoint(cGapsOutput)).toBe('c-gaps');
    });

    it('builds c-gaps continuation', () => {
      const cont = buildCheckpointContinuation(cGapsOutput);
      expect(cont).toContain('GAP RESOLUTION');
      expect(cont).toContain('@test-wizard-builder');
      expect(cont).toContain('@test-wizard-deep-analyzer');
    });
  });

  describe('syntax checkpoint', () => {
    const syntaxOutput = `
      Validator proposes syntax-only fix: quote the numeric parameter.
      
      Accept proposition and continue?
    `;

    it('classifies as syntax', () => {
      expect(classifyCheckpoint(syntaxOutput)).toBe('syntax');
    });

    it('builds syntax continuation', () => {
      const cont = buildCheckpointContinuation(syntaxOutput);
      expect(cont).toContain('Accept the validator proposition');
      expect(cont).toContain('@test-wizard-qualify');
      expect(cont).toContain('@test-wizard-deep-analyzer');
    });
  });

  describe('terminal conditions', () => {
    it('detects duplicate scenario stop', () => {
      expect(isOrchestratorTerminal('Duplicate scenario. Stop.')).toBe(true);
    });

    it('detects scenario created', () => {
      expect(isOrchestratorTerminal('scenario: created')).toBe(true);
      expect(isOrchestratorTerminal('scenario: not created')).toBe(false);
    });

    it('detects max cycles exhausted', () => {
      expect(isOrchestratorTerminal('max_cycles exhausted')).toBe(true);
    });
  });
});
