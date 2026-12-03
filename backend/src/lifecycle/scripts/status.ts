import { Redis } from 'ioredis';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  attachEscapeHatchAuditWriter,
  attachOperatorDiagnostics,
  migrationCatalogueFor,
  runStatusCommand,
  type OperatorResources,
  type OperatorRuntime,
} from '@endora-commerce/platform/lifecycle';
import { initOrm, closeOrm } from '../../db/index.js';
// The order `migrate` runs — core, installed packages and the selected
// deployment's overlay modules, with origins — so a module's row lists the
// migrations it owns and whether this database has applied them
// (`specs/190-overlay-full-modules/` FR-045). Discovery, not composition: it is
// the same value `mikro-orm.config.ts` builds the ORM from (D-157.2). Read only
// for an output that shows it — one module by id, or `--json` (#1939).
import { configuredMigrations } from '../../db/configured-migrations.js';
import { resolvedManifestEntries } from '../registered-manifests.js';
import { enterSystemScope } from '../../kernel/scope.js';

/**
 * `pnpm --filter backend run module:status [<module-id>] [--filter=<state>] [--json]`
 *
 * The **wiring**, and nothing else (`specs/115-lifecycle-container-move/`,
 * D115-1; `contracts/operator-half.md` §2). The argv grammar, the filters, the
 * table renderer and the read-only exit-0 rule (feature 018, FR-020) are
 * `@endora-commerce/platform/lifecycle`'s since Phase 5; this file keeps its
 * path (R2.3, R2.5).
 */

/**
 * Cross-organisation access is audited in the database (owner decision of
 * 2026-10-03). This command never composes, so it attaches the writer itself,
 * before the system scope below is entered, and writes through the database
 * `resources()` opens — only if it opens one: a run that answered out of argv
 * alone read no organisation's data, and its record ends on stderr.
 */
let auditEm: (() => EntityManager) | undefined;
const escapeHatchAudit = attachEscapeHatchAuditWriter({ em: () => auditEm?.() });

// Issue #819 — the platform's own log lines (the ORM bootstrap's tenancy-chain
// notice among them) go to stderr: stdout is this command's answer, and with
// `--json` a machine parses it. The process exits, so nothing detaches.
attachOperatorDiagnostics((line) => void process.stderr.write(line));

async function main(): Promise<number> {
  let entries: Awaited<ReturnType<typeof resolvedManifestEntries>>;
  try {
    // D-157.6(a) — the **instance-resolved** set: core, this deployment's
    // overlay modules and every installed Endora module package. It used to be
    // bare-core `REGISTERED_MANIFESTS`, so a package module was missing from
    // this table while `/platform/modules`, fed the resolved set, listed it.
    // Resolved directly rather than through a composition: a platform command
    // must not compose (D-157.2).
    entries = await resolvedManifestEntries();
  } catch (err) {
    process.stderr.write(`[manifest] ${err instanceof Error ? err.message : String(err)}\n`);
    // `status` is read-only, so a manifest set it cannot read is reported and
    // not turned into a failure exit (feature 018, FR-020).
    return 0;
  }

  // Opened on first use and memoised (R2.6). The body calls this from
  // `orchestratorFor` and from nowhere else, at the point where the eager
  // handle used to be read, so a resource failure lands exactly where an
  // awaited `initOrm()` here used to land.
  let opened: OperatorResources | undefined;
  const runtime: OperatorRuntime = {
    resources: async (): Promise<OperatorResources> => {
      if (opened) return opened;
      const orm = await initOrm();
      const redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', {
        maxRetriesPerRequest: null,
        lazyConnect: false,
      });
      opened = { orm, em: (): EntityManager => orm.em.fork() as EntityManager, redis };
      auditEm = opened.em;
      return opened;
    },
    entries,
    // Every overlay module in `entries` is covered, as the instance's catalogue
    // covers them, so one that ships no migration reads "(no migrations)" in
    // both runtimes (#1940).
    migrations: async () => migrationCatalogueFor(await configuredMigrations(), entries),
    out: (line) => void process.stdout.write(line),
    err: (line) => void process.stderr.write(line),
  };

  try {
    return await runStatusCommand(process.argv.slice(2), runtime);
  } finally {
    // The audit records first, while the database they are written to is open.
    await escapeHatchAudit.detach();
    // Close only what was opened: an invocation that answered out of argv or
    // the registry alone has nothing to close.
    if (opened) {
      opened.redis.disconnect();
      await closeOrm();
    }
  }
}

void enterSystemScope('cli: module status', main, { entryPoint: 'cli' }).then((code) =>
  process.exit(code),
);
