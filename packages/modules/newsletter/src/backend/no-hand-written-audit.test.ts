import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Issue #1395 (#1381 follow-up, Principle XIII): every newsletter write that is
 * audited runs a Command, and the Command Bus records its one entry. No backend
 * source of the module writes an audit row by hand — not through
 * `recordAuditFromContext`, not through the audit port's `record` or
 * `recordWithin`.
 */
describe('no newsletter write records its audit entry by hand (issue #1395)', () => {
  const backendRoot = dirname(fileURLToPath(import.meta.url));

  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return sources(path);
      return path.endsWith('.ts') && !path.endsWith('.test.ts') ? [path] : [];
    });
  }

  it('no backend source calls recordAuditFromContext, the audit port\'s record or recordWithin', () => {
    const offenders = sources(backendRoot).flatMap((path) => {
      const text = readFileSync(path, 'utf8');
      return /\brecordAuditFromContext\s*\(|\bauditLog\??\.record(Within)?\s*\(|\.recordWithin\s*\(/.test(text)
        ? [relative(backendRoot, path)]
        : [];
    });
    expect(offenders).toEqual([]);
  });
});
