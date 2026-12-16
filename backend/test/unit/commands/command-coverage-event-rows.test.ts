import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  analyzeSource,
  collectScannedFiles,
  HAND_WRITTEN_AUDIT_TO_DRAIN,
  judgeCommandCoverage,
} from '../../../scripts/check-command-coverage.js';
import { requireModuleLayout } from '../../../scripts/lib/module-roots.js';

/**
 * Issue #2474 — event rows. A refusal or an access event changes no data
 * beyond session or last-used bookkeeping, so there is no write for a Command
 * to run: its row is recorded where the refusal or the access is decided, and
 * carries a `command-coverage-ignore` saying so. The rule header names this as
 * the third kind of row the marker may document, and the `hand-written-audit`
 * hint counts the kinds it points at.
 *
 * Drained here: the lifecycle's `module.dependency_blocked` rows (one recorder
 * the refusing operations call), the throttled reset request recorded by the
 * reset-request queue consumer, the start and the end of an impersonation,
 * and the API key gates' out-of-scope and not-bound refusals. The start may
 * write an `admin_impersonation_reasons` row: the entry's own free text, kept
 * out of the log (#470), not business data. `install`, `uninstall`,
 * `disable` and `enable` stay ledgered for the rows of their writes.
 */
const MODULE_LAYOUT = await requireModuleLayout('[check-command-coverage]');

const ORCHESTRATOR = 'packages/platform/src/lifecycle/services/orchestrator.ts';
const PASSWORD_RESET = 'packages/modules/customer_accounts/src/backend/services/password-reset-service.ts';
const IMPERSONATION = 'packages/modules/admin_users/src/backend/services/impersonation-service.ts';
const API_KEYS_PLUGIN = 'packages/modules/api_keys/src/backend/plugin.ts';
const FILES = [ORCHESTRATOR, PASSWORD_RESET, IMPERSONATION, API_KEYS_PLUGIN];

const DRAINED = [
  `${ORCHESTRATOR}:assertInstallClosesNoCycle`,
  `${PASSWORD_RESET}:recordResetRequestThrottled`,
  `${IMPERSONATION}:end`,
  `${IMPERSONATION}:start`,
  `${API_KEYS_PLUGIN}:integrationsModule`,
];

/**
 * What stays on the ledger in these files: the lifecycle operations, for the
 * rows of their own writes, and the confirmation of a password reset, which
 * is drained separately.
 */
const STILL_LEDGERED = [
  `${PASSWORD_RESET}:confirmReset`,
  `${ORCHESTRATOR}:disable`,
  `${ORCHESTRATOR}:enable`,
  `${ORCHESTRATOR}:install`,
  `${ORCHESTRATOR}:uninstall`,
].sort();

const RULE_PATH = 'packages/cli/src/rules/command-coverage.ts';
const RULE_SOURCE = readFileSync(
  fileURLToPath(new URL(`../../../../${RULE_PATH}`, import.meta.url)),
  'utf8',
);

/** The rule's header comment as prose: no ` * ` gutters, no emphasis, one space. */
function headerProse(source: string): string {
  const end = source.indexOf('*/');
  return source
    .slice(0, end)
    .split('\n')
    .map((line) => line.replace(/^\s*\/?\*+\s?/, ''))
    .join(' ')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ');
}

describe('check:command-coverage — event rows (#2474)', () => {
  const sources = new Map(
    MODULE_LAYOUT.moduleWalkRoots.flatMap((root) =>
      collectScannedFiles(root)
        .map((file) => [MODULE_LAYOUT.keyOf(file), file] as const)
        .filter(([key]) => FILES.includes(key))
        .map(([key, file]) => [key, readFileSync(file, 'utf8')] as const),
    ),
  );

  it('reads every file', () => {
    expect([...sources.keys()].sort()).toEqual([...FILES].sort());
  });

  describe('the rule names the kind of row, and the hint counts it', () => {
    it('states a refusal or access event as a kind of row the marker documents', () => {
      expect(headerProse(RULE_SOURCE)).toContain(
        'a refusal or access event with no data change beyond session or last-used bookkeeping, recorded where it is decided',
      );
    });

    it('still states the other two kinds', () => {
      const prose = headerProse(RULE_SOURCE);
      expect(prose).toContain('row about a different object, written on the Command');
      expect(prose).toContain('a worker, a job or a migration with no operator and no Command in scope');
    });

    it('points the hint at the header and counts the three kinds it lists', () => {
      const [finding] = analyzeSource(
        'src/modules/demo/services/demo.ts',
        [
          'export class Demo {',
          '  async refuse(id: string) {',
          "    await this.auditLog.record({ action: 'demo.refused', objectId: id });",
          '  }',
          '}',
        ].join('\n'),
      );
      expect(finding?.kind).toBe('hand-written-audit');
      expect(finding?.message).toContain(RULE_PATH);
      expect(finding?.message).toContain('three kinds');
      expect(finding?.message).not.toContain('different object');
    });
  });

  describe('the drained sites', () => {
    it('holds no ledger entry for them', () => {
      expect(DRAINED.filter((key) => Object.hasOwn(HAND_WRITTEN_AUDIT_TO_DRAIN, key))).toEqual([]);
    });

    it('reports none of them, ledgered or not, and nothing unledgered in their files', () => {
      const verdict = judgeCommandCoverage(sources);
      const reported = [...verdict.findings, ...verdict.ledgered].map((f) => `${f.filePath}:${f.method}`);
      expect(reported.filter((key) => DRAINED.includes(key))).toEqual([]);
      expect(verdict.findings.map((f) => `${f.filePath}:${f.method} → ${f.kind}`)).toEqual([]);
    });

    it('records module.dependency_blocked in one marked recorder, which the check does not report', () => {
      const source = sources.get(ORCHESTRATOR) ?? '';
      expect(source.match(/'module\.dependency_blocked'/g)).toHaveLength(1);
      const reported = analyzeSource(ORCHESTRATOR, source).map((f) => f.method);
      expect(reported).not.toContain('recordDependencyBlocked');
      expect(reported).not.toContain('assertInstallClosesNoCycle');
    });

    it('keeps install, uninstall, disable and enable ledgered for the rows of their writes', () => {
      const verdict = judgeCommandCoverage(sources);
      expect(verdict.ledgered.map((f) => `${f.filePath}:${f.method}`).sort()).toEqual(STILL_LEDGERED);
      expect(
        Object.keys(HAND_WRITTEN_AUDIT_TO_DRAIN)
          .filter((key) => FILES.some((file) => key.startsWith(`${file}:`)))
          .sort(),
      ).toEqual(STILL_LEDGERED);
    });
  });
});
