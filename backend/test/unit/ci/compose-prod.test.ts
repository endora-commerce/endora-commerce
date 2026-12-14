import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * `deploy/compose.prod.yml` starts on a fresh host, beside another stack, and
 * installs the modules before the API boots (D-274 clause 5;
 * `specs/136-open-source-publication/` FR-104, FR-106, plan W7.2).
 *
 * ## What it could not do
 *
 * It named seven containers `endora-commerce-*` and joined three services to an
 * **external** `public_proxy` network. The first makes a second stack from this
 * file refuse to start on a host that already runs one — the name is taken — so
 * no demo could come up beside the live one it is meant to replace. The second
 * makes it refuse on any host where that network was never created, and it is
 * the retired `central-nginx-proxy` narrative: the ruled topology is a host nginx
 * in front of loopback ports (133, 2026-09-22). And nothing ran
 * `module:install --all`: a database whose first act after the migrations is a
 * boot never runs its install hooks (AGENTS.md § Commands), which is the state
 * every fresh stack from this file started in.
 *
 * ## Why a reader and not a YAML library
 *
 * Constitution IV: this repository parses no YAML, and `test/helpers/ci-jobs.ts`
 * reads `.gitlab-ci.yml` the same way for the same reason. What is needed is the
 * service blocks (two-space keys under `services:`), their own four-space keys and
 * the `depends_on` conditions — and the floors below fail rather than pass over a
 * file this reader understood as empty.
 */

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const COMPOSE = readFileSync(join(REPO_ROOT, 'deploy/compose.prod.yml'), 'utf8');

/** The lines of one top-level block (`services:`, `networks:`, …), comments dropped. */
function topLevelBlock(source: string, key: string): readonly string[] {
  const lines = source.split('\n');
  const start = lines.indexOf(`${key}:`);
  if (start === -1) return [];
  const block: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line !== '' && !/^\s/.test(line) && !line.startsWith('#')) break;
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    block.push(line);
  }
  return block;
}

/** Each service's own lines, by name. */
function serviceBlocks(source: string): ReadonlyMap<string, readonly string[]> {
  const services = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const line of topLevelBlock(source, 'services')) {
    const name = /^ {2}([\w-]+):\s*$/.exec(line);
    if (name !== null) {
      current = [];
      services.set(name[1]!, current);
      continue;
    }
    current?.push(line);
  }
  return services;
}

/** A service's own keys — the four-space ones. */
function keysOf(block: readonly string[]): readonly string[] {
  return block.flatMap((line) => /^ {4}([\w-]+):/.exec(line)?.[1] ?? []);
}

/** A service's `depends_on`, as target -> condition. */
function dependsOn(block: readonly string[]): ReadonlyMap<string, string> {
  const edges = new Map<string, string>();
  let inside = false;
  let target: string | null = null;
  for (const line of block) {
    if (/^ {4}depends_on:\s*$/.test(line)) {
      inside = true;
      continue;
    }
    if (!inside) continue;
    if (/^ {4}\S/.test(line)) break;
    const service = /^ {6}([\w-]+):\s*$/.exec(line);
    if (service !== null) {
      target = service[1]!;
      continue;
    }
    const condition = /^ {8}condition:\s*(\S+)/.exec(line);
    if (condition !== null && target !== null) edges.set(target, condition[1]!);
  }
  return edges;
}

/** The networks a service joins, from its `networks:` list. */
function networksOf(block: readonly string[]): readonly string[] {
  const start = block.findIndex((line) => /^ {4}networks:\s*$/.test(line));
  if (start === -1) return [];
  const joined: string[] = [];
  for (const line of block.slice(start + 1)) {
    const entry = /^ {6}- ([\w-]+)\s*$/.exec(line);
    if (entry === null) break;
    joined.push(entry[1]!);
  }
  return joined;
}

/** A service's `command`, as the argv list it declares on one line. */
function commandOf(block: readonly string[]): readonly string[] | null {
  const line = block.find((entry) => /^ {4}command:/.test(entry));
  const list = line === undefined ? null : /\[(.*)\]/.exec(line);
  if (list === null) return null;
  return list[1]!.split(',').map((item) => item.trim().replace(/^['"]|['"]$/g, ''));
}

const SERVICES = serviceBlocks(COMPOSE);

describe('deploy/compose.prod.yml — the reader read the file', () => {
  it('found the services this file has always declared', () => {
    expect([...SERVICES.keys()]).toEqual(
      expect.arrayContaining([
        'postgres',
        'redis',
        'meilisearch',
        'backend-migrate',
        'backend',
        'storefront',
        'admin',
      ]),
    );
    expect(dependsOn(SERVICES.get('backend')!).get('postgres')).toBe('service_healthy');
  });
});

describe('it starts on a fresh host and beside another stack (FR-106)', () => {
  it('names no container, so the compose project names them', () => {
    const named = [...SERVICES].filter(([, block]) => keysOf(block).includes('container_name'));
    expect(
      named.map(([name]) => name),
      'a fixed `container_name` is taken by the first stack on a host, so a second stack from ' +
        'this file — a demo beside the one it replaces — refuses to start. `docker compose -p ' +
        '<project>` names the containers per project.',
    ).toEqual([]);
  });

  it('joins no external network', () => {
    const networks = topLevelBlock(COMPOSE, 'networks');
    expect(
      networks.filter((line) => /^\s+external:/.test(line)),
      'an external network has to exist on the host before `up`, and this one was the retired ' +
        '`central-nginx-proxy` topology. The host nginx reaches the apps on loopback ports.',
    ).toEqual([]);
    const declared = new Set(networks.flatMap((line) => /^ {2}([\w-]+):/.exec(line)?.[1] ?? []));
    const undeclared = [...SERVICES].flatMap(([name, block]) =>
      networksOf(block)
        .filter((network) => !declared.has(network))
        .map((network) => `${name} -> ${network}`),
    );
    expect(undeclared, 'a service joins a network this file does not declare').toEqual([]);
  });
});

describe('it installs every module between the migrations and the API (FR-104)', () => {
  it('runs a `backend-install` one-shot after `backend-migrate` completes', () => {
    const install = SERVICES.get('backend-install');
    expect(install, 'no `backend-install` service').toBeDefined();
    expect(commandOf(install!)).toEqual(['node', 'dist/lifecycle/scripts/install.js', '--all']);
    expect(dependsOn(install!).get('backend-migrate')).toBe('service_completed_successfully');
    expect(install!.some((line) => /^ {4}restart:\s*'no'/.test(line))).toBe(true);
  });

  it('starts the API only once the install has completed', () => {
    expect(dependsOn(SERVICES.get('backend')!).get('backend-install')).toBe(
      'service_completed_successfully',
    );
  });

  /**
   * The path a one-shot runs is the compiled image's, and `backend/tsconfig.build.json`
   * maps `src/` onto `dist/` one for one (`rootDir: ./src`). So each `dist/*.js` a
   * backend service runs must have its `src/*.ts` — which is the check that would
   * have caught the CLI's example running a `dist/db/migrate.js` its own backend
   * never emits (W7.3), made here for this file.
   */
  it('every compiled entry point a backend service runs has a source file', () => {
    const missing: string[] = [];
    let checked = 0;
    for (const [name, block] of SERVICES) {
      const argv = commandOf(block);
      if (argv === null || argv[0] !== 'node') continue;
      const source = argv[1]!.replace(/^dist\//, 'src/').replace(/\.js$/, '.ts');
      checked += 1;
      if (!existsSync(join(REPO_ROOT, 'backend', source))) missing.push(`${name}: ${argv[1]!}`);
    }
    expect(checked).toBeGreaterThanOrEqual(2);
    expect(missing).toEqual([]);
  });
});

/**
 * Every generable secret the platform declares reaches the backend of this
 * stack, and has a line in `deploy/.env.prod.example` to fill in.
 *
 * `NEWSLETTER_TOKEN_SECRET` was missing from both. The backend then fell back
 * to signing newsletter links with the session key, which meant rotating that
 * key invalidated every confirmation link still waiting in an inbox. The names
 * are read off the platform's own declaration, not listed here.
 */
describe('it hands the backend every generable secret the platform declares', () => {
  const ENV_EXAMPLE = readFileSync(join(REPO_ROOT, 'deploy/.env.prod.example'), 'utf8');

  async function generableSecrets(): Promise<readonly string[]> {
    const { PLATFORM_ENVIRONMENT_INPUTS } = await import('@endora-commerce/platform/env');
    return PLATFORM_ENVIRONMENT_INPUTS.filter(
      (input) => input.generable && input.secret && input.consumers.includes('backend'),
    ).map((input) => input.name);
  }

  it('declares at least the three the platform has, so the assertions below are not vacuous', async () => {
    expect((await generableSecrets()).length).toBeGreaterThanOrEqual(3);
  });

  it('passes each one to the backend through `x-backend-env`', async () => {
    // `topLevelBlock` looks for `<key>:` alone on its line; this block's key
    // line carries the YAML anchor after it.
    const lines = COMPOSE.split('\n');
    const start = lines.findIndex((line) => /^x-backend-env:\s*&backend-env\s*$/.test(line));
    expect(start, 'no `x-backend-env: &backend-env` block').toBeGreaterThan(-1);
    const end = lines.findIndex((line, index) => index > start && /^\S/.test(line) && !line.startsWith('#'));
    const env = lines.slice(start + 1, end === -1 ? undefined : end);
    expect(env.some((line) => /^ {2}SESSION_COOKIE_SECRET:/.test(line))).toBe(true);
    const missing = (await generableSecrets()).filter(
      (name) => !env.some((line) => new RegExp(`^ {2}${name}: \\$\\{${name}[:}]`).test(line)),
    );
    expect(missing).toEqual([]);
  });

  /**
   * Empty is a working state for these two: newsletter links fall back to the
   * session key, and `mfa` refuses enrolment rather than storing a secret it
   * cannot encrypt. `change-me-base64-32` is not a working state: it decodes to
   * 14 bytes, so an `mfa` handed it refuses to boot, and as a newsletter key it
   * is a signing key every copy of this file shares.
   */
  it('leaves the secrets whose empty value is a working state empty, not a placeholder', () => {
    for (const name of ['NEWSLETTER_TOKEN_SECRET', 'MFA_SECRET_ENCRYPTION_KEY']) {
      expect(ENV_EXAMPLE).toMatch(new RegExp(`^${name}=$`, 'm'));
    }
  });

  it('gives each one a line in deploy/.env.prod.example', async () => {
    const missing = (await generableSecrets()).filter(
      (name) => !new RegExp(`^${name}=`, 'm').test(ENV_EXAMPLE),
    );
    expect(missing).toEqual([]);
  });
});

/**
 * Issue #1393 — a production backend refuses to boot with no mail transport, so
 * the stack hands it the one input that chooses the console driver on purpose,
 * and the example says what an empty `SMTP_URL` now costs.
 *
 * The example used to say *"Leave SMTP_URL empty to use the console mailer"*:
 * every transactional e-mail went to the container log and reached nobody, with
 * nothing telling the operator.
 */
describe('it hands the backend a mail transport or an explicit console choice', () => {
  const ENV_EXAMPLE = readFileSync(join(REPO_ROOT, 'deploy/.env.prod.example'), 'utf8');

  function backendEnv(): string[] {
    const lines = COMPOSE.split('\n');
    const start = lines.findIndex((line) => /^x-backend-env:\s*&backend-env\s*$/.test(line));
    expect(start, 'no `x-backend-env: &backend-env` block').toBeGreaterThan(-1);
    const end = lines.findIndex((line, index) => index > start && /^\S/.test(line) && !line.startsWith('#'));
    return lines.slice(start + 1, end === -1 ? undefined : end);
  }

  it('passes SMTP_URL and MAIL_DRIVER to the backend through `x-backend-env`', () => {
    const env = backendEnv();
    expect(env.some((line) => /^ {2}SMTP_URL: \$\{SMTP_URL[:}]/.test(line))).toBe(true);
    expect(env.some((line) => /^ {2}MAIL_DRIVER: \$\{MAIL_DRIVER[:}]/.test(line))).toBe(true);
  });

  it('no longer describes an empty SMTP_URL as a working production state', () => {
    expect(`${COMPOSE}\n${ENV_EXAMPLE}`).not.toMatch(/falls back to a console mailer|to use the console mailer/);
  });

  it('gives MAIL_DRIVER an empty line, saying production refuses to boot with neither set', () => {
    expect(ENV_EXAMPLE).toMatch(/^MAIL_DRIVER=$/m);
    expect(ENV_EXAMPLE).toMatch(/refuses to boot/);
  });
});

/**
 * `SETTINGS_SECRET_ENCRYPTION_KEY` is left empty in `deploy/.env.prod.example`,
 * with a comment saying how to generate it and what empty costs.
 *
 * It carried `change-me-base64-32`, which decodes to 14 bytes. The backend boots
 * on that without a word — the boot warning fires only for an unset key — and
 * then every attempt to save a secret setting fails with `SecretKeyInvalid`.
 * Empty is the honest state: the backend boots, logs a warning naming the key,
 * and secret settings stay unavailable until one is set.
 */
describe('it leaves SETTINGS_SECRET_ENCRYPTION_KEY empty rather than a placeholder that is not a key', () => {
  const ENV_EXAMPLE = readFileSync(join(REPO_ROOT, 'deploy/.env.prod.example'), 'utf8');

  /** The comment lines immediately above `name=`, `# ` stripped. */
  function commentAbove(source: string, name: string): string {
    const lines = source.split('\n');
    const at = lines.findIndex((line) => line.startsWith(`${name}=`));
    expect(at, `no ${name}= line`).toBeGreaterThan(-1);
    const comment: string[] = [];
    for (let index = at - 1; index >= 0 && lines[index]!.startsWith('#'); index -= 1) {
      comment.unshift(lines[index]!.replace(/^#\s?/, ''));
    }
    return comment.join(' ');
  }

  it('has an empty value', () => {
    expect(ENV_EXAMPLE).toMatch(/^SETTINGS_SECRET_ENCRYPTION_KEY=$/m);
  });

  it('says how to generate one, and that the backend boots with a warning until it is set', () => {
    const comment = commentAbove(ENV_EXAMPLE, 'SETTINGS_SECRET_ENCRYPTION_KEY');
    expect(comment).toContain('openssl rand -base64 32');
    expect(comment).toMatch(/boots/);
    expect(comment).toMatch(/warning/);
    expect(comment).toMatch(/secret settings/i);
  });
});

/**
 * Issue #152 — a storefront that is alive but no longer answering is restarted.
 *
 * `restart: unless-stopped` acts on an exit, and Docker does nothing for a
 * container that is only `unhealthy`; a storefront whose event loop was starved
 * stayed down until somebody noticed. The image's command is therefore a
 * supervising parent that turns "stopped answering" into an exit
 * (`storefront/scripts/supervise.mjs`, whose logic `storefront/test/supervise.test.ts`
 * pins), and this file has to give that exit a policy and the supervisor an init.
 */
describe('it restarts a storefront that stops answering (issue #152)', () => {
  const STOREFRONT_DOCKERFILE = readFileSync(join(REPO_ROOT, 'storefront/Dockerfile'), 'utf8');
  const SUPERVISOR = 'storefront/scripts/supervise.mjs';

  it('restarts the storefront on an exit and runs an init in front of its supervisor', () => {
    const storefront = SERVICES.get('storefront')!;
    expect(storefront.some((line) => /^ {4}restart:\s*unless-stopped\s*$/.test(line))).toBe(true);
    expect(
      storefront.some((line) => /^ {4}init:\s*true\s*$/.test(line)),
      'without an init the supervisor is PID 1 and nothing reaps a process the server orphans',
    ).toBe(true);
  });

  it('the storefront image runs the supervisor, with the standalone server as its child', () => {
    const commands = STOREFRONT_DOCKERFILE.split('\n').filter((line) => /^CMD\s/.test(line));
    expect(commands).toEqual([`CMD ["node", "${SUPERVISOR}", "storefront/server.js"]`]);
    expect(STOREFRONT_DOCKERFILE).toContain(
      `COPY --from=build /app/${SUPERVISOR} ./${SUPERVISOR}\n`,
    );
    expect(existsSync(join(REPO_ROOT, SUPERVISOR)), `${SUPERVISOR} does not exist`).toBe(true);
  });
});

/**
 * Issue #596 — a backend that is alive but no longer answering is restarted, by
 * the same design as the storefront's (#152): the image's command is a
 * supervising parent (`backend/scripts/supervise.mjs`, held to the storefront's
 * copy by `backend-supervisor.test.ts`), and this file gives its exit a policy,
 * the supervisor an init, and the drain a stop timeout to fit in.
 *
 * Two commands stay unsupervised on purpose, and both are pinned here: the
 * one-shot jobs, whose exit *is* their result, and the worker entry point, which
 * never listens and so could only ever fail a probe.
 */
describe('it restarts a backend that stops answering (issue #596)', () => {
  const BACKEND_DOCKERFILE = readFileSync(join(REPO_ROOT, 'backend/Dockerfile'), 'utf8');
  const BOOT_GATE = readFileSync(join(REPO_ROOT, 'scripts/boot-gate.sh'), 'utf8');
  const SUPERVISED_CMD = 'CMD ["node", "scripts/supervise.mjs", "dist/index.js"]';
  const four = (block: readonly string[], key: string): string | null => {
    const line = block.find((entry) => new RegExp(`^ {4}${key}:`).test(entry));
    return line === undefined ? null : line.replace(new RegExp(`^ {4}${key}:\\s*`), '').trim();
  };

  it('restarts the backend on an exit, runs an init in front of its supervisor and leaves 30 s to drain', () => {
    const backend = SERVICES.get('backend')!;
    expect(four(backend, 'restart')).toBe('unless-stopped');
    expect(
      four(backend, 'init'),
      'without an init the supervisor is PID 1 and nothing reaps a process the backend orphans',
    ).toBe('true');
    expect(
      four(backend, 'stop_grace_period'),
      'Docker SIGKILLs at 10 s by default, inside the supervisor\'s 25 s kill grace',
    ).toBe('30s');
  });

  it('the backend image runs the supervisor, with the compiled API as its child', () => {
    const commands = BACKEND_DOCKERFILE.split('\n').filter((line) => /^CMD\s/.test(line));
    expect(commands).toEqual([SUPERVISED_CMD]);
    // `COPY backend/ backend/` is what puts the script in the image; a
    // `.dockerignore` line naming `scripts` would take it out again.
    expect(BACKEND_DOCKERFILE).toMatch(/^COPY backend\/ backend\/$/m);
    const ignore = readFileSync(join(REPO_ROOT, '.dockerignore'), 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '' && !line.startsWith('#'));
    expect(ignore.filter((line) => /scripts/.test(line))).toEqual([]);
  });

  it('the boot gate still accepts the supervised command as the compiled entry point (D-165)', () => {
    // The gate's own `case` pattern, read rather than restated.
    const pattern = /IMAGE_CMD" in\n\s*(\S+)\)/.exec(BOOT_GATE)?.[1];
    expect(pattern, 'boot-gate.sh no longer has the compiled-entry-point case').toBeDefined();
    const glob = new RegExp(
      `^${pattern!.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`,
    );
    const json = JSON.stringify(JSON.parse(SUPERVISED_CMD.slice('CMD '.length)));
    expect(json).toMatch(glob);
    // And it still refuses the interpreter it was written to stop.
    expect(JSON.stringify(['pnpm', 'exec', 'tsx', 'src/index.ts'])).not.toMatch(glob);
  });

  it('the worker entry point stays unsupervised: it never listens, so a probe could only fail', () => {
    const manifest = JSON.parse(readFileSync(join(REPO_ROOT, 'backend/package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(manifest.scripts['worker']).toBe('node dist/worker.js');
    expect(manifest.scripts['start']).toBe('node dist/index.js');
  });

  it('the one-shot jobs run their own commands, with no supervisor and no restart', () => {
    for (const name of ['backend-migrate', 'backend-install']) {
      const block = SERVICES.get(name)!;
      const command = commandOf(block);
      expect(command, `${name} declares no command`).not.toBeNull();
      expect(command!.join(' '), name).not.toMatch(/supervise/);
      expect(command![0]).toBe('node');
      expect(four(block, 'restart'), name).toBe("'no'");
    }
  });
});

/**
 * The stack starts only with a database password and a cache password of its
 * own, and the cache asks for its password.
 *
 * The database password used to fall back to `b2b` (`${POSTGRES_PASSWORD:-b2b}`),
 * so a `.env` that left it out started a stack whose database password is
 * printed in this file. Redis ran with no password at all. Each password is now
 * a `${NAME:?…}` expansion, which `docker compose` refuses to interpolate while
 * the variable is unset or empty, and every address the stack builds for either
 * service carries it.
 */
describe('it refuses to start without its own database and cache passwords', () => {
  const ENV_EXAMPLE = readFileSync(join(REPO_ROOT, 'deploy/.env.prod.example'), 'utf8');

  /** Every `${NAME…}` expansion of one variable, whole, comments dropped. */
  function expansionsOf(name: string): readonly string[] {
    const body = COMPOSE.split('\n')
      .filter((line) => !line.trimStart().startsWith('#'))
      .join('\n');
    return [...body.matchAll(new RegExp(`\\$\\{${name}(?:[:?-][^}]*)?\\}`, 'g'))].map((match) => match[0]);
  }

  /** The value of `<name>:` at two spaces in `x-backend-env`. */
  function backendEnvValue(name: string): string | undefined {
    return new RegExp(`^ {2}${name}: (.+)$`, 'm').exec(COMPOSE)?.[1]?.trim();
  }

  for (const name of ['POSTGRES_PASSWORD', 'REDIS_PASSWORD']) {
    it(`expands ${name} only as a required variable, never with a default`, () => {
      const found = expansionsOf(name);
      expect(found.length, `${name} is never expanded`).toBeGreaterThanOrEqual(2);
      expect(found.filter((expansion) => !expansion.startsWith(`\${${name}:?`))).toEqual([]);
      expect(COMPOSE).not.toContain(`\${${name}:-`);
    });

    it(`gives ${name} an empty line in deploy/.env.prod.example, saying how to generate it`, () => {
      expect(ENV_EXAMPLE).toMatch(new RegExp(`^${name}=$`, 'm'));
      const lines = ENV_EXAMPLE.split('\n');
      const at = lines.findIndex((line) => line.startsWith(`${name}=`));
      const comment: string[] = [];
      for (let index = at - 1; index >= 0 && lines[index]!.startsWith('#'); index -= 1) {
        comment.unshift(lines[index]!);
      }
      expect(comment.join(' ')).toContain('openssl rand -hex 32');
      expect(comment.join(' ')).toMatch(/refuses to start/);
    });
  }

  it('builds DATABASE_URL from the required database password', () => {
    expect(backendEnvValue('DATABASE_URL')).toMatch(
      /^postgresql:\/\/\$\{POSTGRES_USER:-b2b\}:\$\{POSTGRES_PASSWORD:\?[^}]+\}@postgres:5432\//,
    );
    const postgres = SERVICES.get('postgres')!;
    expect(postgres.some((line) => /^ {6}POSTGRES_PASSWORD: \$\{POSTGRES_PASSWORD:\?[^}]+\}$/.test(line))).toBe(
      true,
    );
  });

  it('runs Redis with the required password', () => {
    const command = commandOf(SERVICES.get('redis')!);
    expect(command, 'redis declares no one-line command').not.toBeNull();
    const at = command!.indexOf('--requirepass');
    expect(at, 'redis-server is started without --requirepass').toBeGreaterThan(-1);
    expect(command![at + 1]).toMatch(/^\$\{REDIS_PASSWORD:\?[^}]+\}$/);
  });

  it('hands the backend a REDIS_URL that carries the password', () => {
    const urls = COMPOSE.split('\n').filter((line) => /^\s+REDIS_URL:/.test(line));
    expect(urls.length).toBeGreaterThanOrEqual(1);
    for (const line of urls) {
      expect(line.trim()).toMatch(/^REDIS_URL: redis:\/\/:\$\{REDIS_PASSWORD:\?[^}]+\}@redis:6379(\/\d+)?$/);
    }
  });

  it('authenticates the Redis healthcheck', () => {
    const redis = SERVICES.get('redis')!;
    const test = redis.find((line) => /^ {6}test:/.test(line));
    expect(test, 'redis has no healthcheck test').toBeDefined();
    // `redis-cli` reads REDISCLI_AUTH from its environment; `-a` would put the
    // password on the command line of every probe.
    expect(redis.some((line) => /^ {6}REDISCLI_AUTH: \$\{REDIS_PASSWORD:\?[^}]+\}$/.test(line))).toBe(true);
    expect(test).toMatch(/redis-cli/);
    // A NOAUTH error reply must fail the probe, not pass it.
    expect(test).toMatch(/PONG/);
  });
});
