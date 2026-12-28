/**
 * The example deployment files an instance is scaffolded with
 * (`specs/122-layer-deployment-independence/contracts/layer-independence.md` §3,
 * under owner ruling **D-230**).
 *
 * ## Why this file exists
 *
 * `instance-repository.md` R2.1 lists a compose file, an nginx configuration
 * and an `.env` as *"always in the instance"*. Measured on 2026-09-13, an
 * instance was handed **none of them**, and no Dockerfile either — so a client
 * asked for the owner's three-host topology wrote three deployment files from
 * scratch, against a compose example that lives in *our* repository and assumes
 * one host.
 *
 * ## They are examples, and they are derived from two axes and nothing else
 *
 * D-215: an instance holds *examples*, never a client's concrete files. So no
 * real registry, no real domain, no real secret and none of this repository's
 * container names appear below. What decides their content is the **member
 * set** — an admin-less instance has no admin service, no admin image and no
 * admin origin in its nginx example — and the **topology**, which selects which
 * files are written and records nothing (R3.2). A topology written into the
 * root manifest would be a third home for what an instance is, beside the
 * `dependencies` that are the module set.
 *
 * ## The three-host split is derived, not written
 *
 * Every service carries the host it belongs to, and {@link composeDocument}
 * drops an edge whose target is not in the same file. That is what makes R3.6
 * checkable rather than asserted: the single-host graph partitions with exactly
 * one edge crossing — `storefront -> backend`, `service_healthy`, a readiness
 * convenience — and every `service_completed_successfully` edge in the file,
 * `backend-install -> backend-migrate` and `backend -> backend-install`, lives
 * entirely inside the backend host. The lost edge is replaced by **nothing**: each layer starts, answers its own
 * health check and tolerates an absent peer, and a wait-for-it script is the
 * temptation this rule exists to refuse. An edge added across a boundary
 * changes what the renderer drops and reds `test/new-instance/deploy-examples.test.ts`.
 *
 * ## Nothing here spells a build input twice
 *
 * Every `--build-arg` the Dockerfile examples pass, and every `ARG` they
 * declare, is emitted from `../lib/instance-build-inputs.js` (§2 R2.3). A
 * fourth spelling of a build input cannot arrive here, because there is no
 * place to write one.
 *
 * ## The development compose is the same catalogue in a second mode
 *
 * `specs/125-first-mile-install/spec.md` §4.1 (FR-100…FR-112). A scaffolded
 * instance also carries `compose.dev.yml`, at its **root** and not under
 * `deploy/`, and that file is **runnable as written** where every file under
 * `deploy/` is an example the client has to build and push images for first. It
 * is rendered by {@link developmentComposeFile} from the **same**
 * {@link services} records, in `development` mode, and FR-103 is what that mode
 * exists for: *"no second statement of what Endora needs to run may enter the
 * tree"*. Two things differ between the modes and both are derived — where a
 * value comes from (an operator-filled `${NAME}` against an inline-defaulted
 * `${NAME:-…}`) and whether the service publishes a host port. The image, the
 * healthcheck and the volume are one record's.
 *
 * Defect F-2 is what that requirement is measured against: this repository's own
 * `docker-compose.yml` and the catalogue below name the same three stateful
 * images, and they agreed by coincidence until
 * `test/new-instance/dev-compose.test.ts` made them agree by instrument — that
 * case reads both files and names both paths, and it is also why no image tag
 * is written twice in this file, not even in this sentence. Writing a **third**
 * statement of them into every client's tree is what
 * this file would have done if the development compose had been authored rather
 * than derived.
 */
import { scopeToMembers, type EnvironmentInput } from '@endora-commerce/contracts';

import {
  buildArgFlags,
  buildInputsFor,
  type BuildTarget,
} from '../lib/instance-build-inputs.js';
import { InstanceInputError } from './host.js';
import type { FileKind, MemberName } from './template.js';

/** Which machine layout the examples describe. `--topology`'s vocabulary. */
export type Topology = 'single-host' | 'three-host';

/**
 * The vocabulary, in the order the flag's refusal prints it.
 *
 * `single-host` is first because it is the default, on the owner's own *"the
 * most common scenario is probably all three layers on one machine"* (D-215).
 */
export const TOPOLOGIES = ['single-host', 'three-host'] as const satisfies readonly Topology[];

/** What a run that named no topology gets (D-230). */
export const DEFAULT_TOPOLOGY: Topology = 'single-host';

/**
 * `--topology`'s value, or an operator-fixable refusal naming the vocabulary.
 *
 * F3's class: a flag the operator wrote and can rewrite, which
 * `instance-tree.md` §4 puts at exit `1`. It is refused rather than defaulted —
 * a run that silently ignored `--topology three-hosts` would write a
 * single-host example to a client who asked for three, and the first they would
 * hear of it is a compose file with a database in it.
 */
export function assertTopology(value: string): Topology {
  if ((TOPOLOGIES as readonly string[]).includes(value)) return value as Topology;
  throw new InstanceInputError(
    'F3',
    `\`--topology ${value}\` is not a topology this command writes an example for. It is ` +
      `one of ${TOPOLOGIES.join(' | ')}, and it selects which example deployment files go ` +
      `into \`deploy/\` — it is written into no manifest and read back by nothing, so a ` +
      `machine layout stays a fact about your machines. Nothing is written.`,
  );
}

/** Everything the examples are derived from. */
export interface DeployInput {
  readonly topology: Topology;
  /** The admin member was written (§2.4), so there is an admin artefact. */
  readonly admin: boolean;
  /** An `.npmrc` was written, so an image build has to carry it (R5.7). */
  readonly npmrc: boolean;
  /** The documentation member was written — it changes the image's install. */
  readonly docs: boolean;
  /**
   * The instance's own deployment — the directory under `apps/` this run wrote,
   * and what its `.env` sets `DEPLOYMENT` to. The backend image defaults its
   * build argument to it.
   */
  readonly deployment: string;
  /** The root manifest's `engines.node`, which the image's tag is read from. */
  readonly enginesNode: string;
  /** The root manifest's `packageManager`, or `undefined`. */
  readonly packageManager: string | undefined;
  /**
   * What this instance reads from its environment — the platform's declaration
   * unioned with the manifests of the modules it installs.
   *
   * The **same** value the root `.env.example` is derived from, threaded here
   * rather than re-derived, so a variable an operator has to fill in has one
   * sentence in this repository and not two
   * (`specs/123-oss-install-experience/` G3). See {@link envExampleFor} for
   * which of the three sources answers a given name.
   */
  readonly declared: readonly EnvironmentInput[];
}

/** One planned file, in `template.ts`' own shape. */
export interface DeployFile {
  readonly path: string;
  readonly kind: FileKind;
  readonly member: MemberName;
  readonly content: string;
}

// ── the services, and the host each belongs to ──────────────────────────────

type HostName = 'backend' | 'storefront' | 'admin';
type Condition = 'service_healthy' | 'service_completed_successfully';

interface ExampleService {
  readonly name: string;
  readonly host: HostName;
  readonly dependsOn: readonly (readonly [string, Condition])[];
  /** The service's own keys, at the indentation compose wants them. */
  readonly body: readonly string[];
}

/**
 * Which rendering of the catalogue is being asked for (FR-103).
 *
 * `production` is what `deploy/`'s examples are: a value is a `${NAME}` the
 * operator fills in beside them, and a backing service publishes no host port
 * because the application reaches it over the project's own network.
 * `development` is `compose.dev.yml`: the same records, every value
 * inline-defaulted so the file runs in a tree whose `.env` was never opened
 * (FR-101), and every backing service published on a host port because the
 * application it serves runs **natively** from the workspace (FR-104).
 *
 * Nothing else may branch on it. A second list of services under a mode flag is
 * the defect FR-103 exists to refuse, one indirection later.
 */
type ServiceMode = 'production' | 'development';

const IMAGE = (member: string): string =>
  `    image: \${REGISTRY_IMAGE}/${member}:\${IMAGE_TAG:-latest}`;

/**
 * `${NAME:?…}`: a value `docker compose` refuses to start without.
 *
 * For the two passwords of the backend host's own services. A bare `${NAME}`
 * left unset is interpolated as an empty string with a warning, and a stack
 * started that way runs its database or its cache with no password of its own.
 * The message is what the operator reads, so it says where the value goes. It
 * holds no comma, because a flow-sequence `command` carries it too.
 */
const REQUIRED = (name: string): string => `\${${name}:?set ${name} in the .env this stack reads}`;

/**
 * The backend's environment, declared once and read by both backend services.
 *
 * `ADMIN_BASE_URL` and `CORS_ALLOWED_ORIGINS` are here whatever the member set
 * is, and that is R3.7 rather than an oversight: both are read by the
 * **backend** — `mfa` composes mailed links from the first and the platform's
 * HTTP server reads the second — so a rule that dropped them with the admin
 * member would be keyed on the variable's name, which is wrong on two of the
 * three inputs that mention the admin. They are passed through from the `.env`
 * rather than composed from a domain, because under three hosts the backend
 * cannot guess an origin that is not its own.
 */
const BACKEND_ENVIRONMENT: readonly string[] = [
  'x-backend-env: &backend-env',
  '  NODE_ENV: production',
  '  LOG_LEVEL: ${LOG_LEVEL:-info}',
  '  PORT: "3001"',
  '  # Both passwords are required: `docker compose` refuses to start while either',
  '  # is unset or empty. Each goes unescaped into its URL, so generate them as hex.',
  `  DATABASE_URL: postgresql://\${POSTGRES_USER}:${REQUIRED('POSTGRES_PASSWORD')}@postgres:5432/\${POSTGRES_DB}`,
  `  REDIS_URL: redis://:${REQUIRED('REDIS_PASSWORD')}@redis:6379`,
  '  MEILISEARCH_URL: http://meilisearch:7700',
  '  MEILISEARCH_API_KEY: ${MEILI_MASTER_KEY}',
  '  # The origin every payment-gateway callback, public product feed and',
  '  # newsletter confirmation link is built on. The backend refuses to boot in',
  '  # production when it resolves to nothing at all.',
  '  BACKEND_PUBLIC_URL: https://${API_DOMAIN}',
  '  PUBLIC_API_BASE_URL: https://${API_DOMAIN}',
  '  STOREFRONT_BASE_URL: https://${STOREFRONT_DOMAIN}',
  '  # Both of these are the BACKEND\'s inputs, whether or not this instance',
  '  # ships an admin: the first is what mailed links are composed from and the',
  '  # second is what the browser is allowed to call the API from. Get the',
  '  # second wrong and every call from the admin and the storefront fails with',
  '  # a message that names none of this.',
  '  ADMIN_BASE_URL: ${ADMIN_BASE_URL}',
  '  CORS_ALLOWED_ORIGINS: ${CORS_ALLOWED_ORIGINS}',
  '  # The other half of the revalidation seam. It must be the SAME value the',
  '  # storefront has; unset, the backend\'s revalidator is a silent no-op and a',
  '  # catalogue change never reaches the rendered storefront.',
  '  REVALIDATE_SECRET: ${REVALIDATE_SECRET}',
  '  SESSION_COOKIE_SECRET: ${SESSION_COOKIE_SECRET}',
  '  # Signs newsletter confirmation and unsubscribe links, with nothing else:',
  '  # a production backend refuses to boot without it.',
  '  NEWSLETTER_TOKEN_SECRET: ${NEWSLETTER_TOKEN_SECRET}',
  '  SETTINGS_SECRET_ENCRYPTION_KEY: ${SETTINGS_SECRET_ENCRYPTION_KEY}',
  '  MFA_SECRET_ENCRYPTION_KEY: ${MFA_SECRET_ENCRYPTION_KEY}',
  '  # The keys the two above held before they were changed, comma-separated.',
  '  # Empty except while values are re-encrypted under the current key — see',
  '  # "Rotating the encryption keys" in the 0.115.0 upgrade notes.',
  '  SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS: ${SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS:-}',
  '  MFA_SECRET_ENCRYPTION_KEY_PREVIOUS: ${MFA_SECRET_ENCRYPTION_KEY_PREVIOUS:-}',
  '  ASSETS_LIBRARY_HMAC_KEY: ${ASSETS_LIBRARY_HMAC_KEY}',
  '  # Which upstream proxy may be believed about the client address. Unset, the',
  '  # backend trusts none and every request looks like it came from your proxy.',
  '  TRUSTED_PROXY_HOPS: ${TRUSTED_PROXY_HOPS}',
  '  TRUSTED_PROXY_ADDRESSES: ${TRUSTED_PROXY_ADDRESSES}',
  '  # Requests a minute from one client address. Every page the storefront renders',
  '  # counts as one client. Empty, the limit is 1000.',
  '  BACKEND_RATE_LIMIT_MAX: ${BACKEND_RATE_LIMIT_MAX:-}',
  '  # PostgreSQL connections one backend process may open. Empty, 10.',
  '  DATABASE_POOL_MAX: ${DATABASE_POOL_MAX:-}',
  '  # Demo instances that publish an administrator password ONLY: `off` switches',
  '  # off the account-wide limit on wrong administrator passwords. Empty, the',
  '  # limit is on.',
  '  ADMIN_AUTH_ACCOUNT_WIDE_LIMIT: ${ADMIN_AUTH_ACCOUNT_WIDE_LIMIT}',
  '  DEFAULT_SALES_CHANNEL_CODE: ${DEFAULT_SALES_CHANNEL_CODE}',
  '  SALES_CHANNEL_HOST_MAP: ${SALES_CHANNEL_HOST_MAP}',
  '  SMTP_URL: ${SMTP_URL}',
  '  SMTP_FROM: ${SMTP_FROM}',
  '  # Exactly `console` writes mail to the log on purpose. A production backend',
  '  # with neither this nor SMTP_URL refuses to boot.',
  '  MAIL_DRIVER: ${MAIL_DRIVER}',
];

/**
 * {@link BACKEND_ENVIRONMENT}, completed from the declaration this run read.
 *
 * The static block is the fallback a run with no readable declaration still
 * renders, and CLI 0.15.0's copy of it left `NEWSLETTER_TOKEN_SECRET` out — the
 * only one of the platform's generable secrets it omitted, so every deployment
 * signed newsletter links with the session key. A list can only be kept complete
 * by somebody remembering to; so every **generable secret** the declaration
 * scopes to the backend and the block does not name is appended here. Those are
 * the inputs `new instance` writes a value for into a `.env` it generates, and a
 * value the container is never handed is a value generated for nothing.
 */
function backendEnvironment(declared: readonly EnvironmentInput[]): readonly string[] {
  const named = new Set(
    BACKEND_ENVIRONMENT.flatMap((line) => /^ {2}([A-Z][A-Z0-9_]*):/.exec(line)?.[1] ?? []),
  );
  const owed = scopeToMembers(declared, ['backend']).filter(
    (input) => input.generable && input.secret && !named.has(input.name),
  );
  if (owed.length === 0) return BACKEND_ENVIRONMENT;
  return [
    ...BACKEND_ENVIRONMENT,
    '  # Generable secrets the platform declares that the lines above do not name.',
    ...owed.map((input) => `  ${input.name}: \${${input.name}}`),
  ];
}

/** The variable that moves the address the development services listen on. */
export const DEV_BIND_ADDRESS_VARIABLE = 'DEV_SERVICES_BIND_ADDRESS';

/** Where they listen when nothing sets it: this machine only. */
export const DEV_BIND_ADDRESS_DEFAULT = '127.0.0.1';

/** The host-address half of every development `ports:` entry. */
const DEV_BIND_ADDRESS = `\${${DEV_BIND_ADDRESS_VARIABLE}:-${DEV_BIND_ADDRESS_DEFAULT}}`;

/**
 * Every service the examples can hold, with the host it belongs to (R1.4), in
 * the rendering the caller asked for (FR-103).
 *
 * `value`, `required`, `published` and `deployedOnly` are the **only** things
 * the mode decides, and every service below reads them rather than branching: a
 * record that tested the mode itself would be two records sharing a name, which
 * is what *"one catalogue, two renderings"* refuses.
 */
function services(
  input: DeployInput,
  mode: ServiceMode = 'production',
): readonly ExampleService[] {
  /**
   * One value, from the mode's own source.
   *
   * In `production` it is a `${NAME}` the operator fills in `deploy/.env` — a
   * default there would be this file choosing a client's database password. In
   * `development` it is the same name carrying that default inline, which is
   * FR-101: `docker compose -f compose.dev.yml up -d --wait` has to succeed in
   * a tree whose `.env` has never been opened, and one un-defaulted expansion
   * anywhere defeats that whatever the rest carry.
   */
  const value = (name: string, development: string): string =>
    mode === 'production' ? `\${${name}}` : `\${${name}:-${development}}`;
  /**
   * A value `production` refuses to start without, which `development` still
   * defaults inline — FR-101 holds for it exactly as for `value`.
   */
  const required = (name: string, development: string): string =>
    mode === 'production' ? REQUIRED(name) : `\${${name}:-${development}}`;
  /**
   * What only a deployed stack carries: the password Redis asks of its
   * clients. The development stack listens on this machine only and has to run
   * in a tree whose `.env` was never opened, and the natively running backend
   * there reaches it at the address {@link developmentAddresses} composes,
   * which carries no password.
   */
  const deployedOnly = <T>(items: readonly T[]): readonly T[] => (mode === 'production' ? items : []);
  const redisArguments = [
    'redis-server',
    '--appendonly',
    'yes',
    ...deployedOnly(['--requirepass', REQUIRED('REDIS_PASSWORD')]),
  ];
  /**
   * The host ports a backing service publishes, in `development` only.
   *
   * Under `deploy/` these are not published: the application is a container in
   * the same project and reaches them by service name. On a development machine
   * the backend, the admin and the storefront run **natively** from the
   * workspace the same run wrote (FR-104), so the only way they reach these is
   * a published port. Each one is overridable, because two checkouts on one
   * machine is the ordinary case and a fixed 5432 makes the second one fail.
   *
   * Each is published on {@link DEV_BIND_ADDRESS_DEFAULT} unless
   * {@link DEV_BIND_ADDRESS_VARIABLE} says otherwise: the processes reaching
   * them run on the same machine, and a development database with a default
   * password answers nobody else. Setting the variable to `0.0.0.0` in `.env`
   * is how an operator publishes them on every interface, deliberately.
   */
  const published = (
    ports: readonly (readonly [variable: string, host: number, container: number])[],
  ): readonly string[] =>
    mode === 'production'
      ? []
      : [
          '    ports:',
          ...ports.map(
            ([variable, host, container]) =>
              `      - '${DEV_BIND_ADDRESS}:\${${variable}:-${String(host)}}:${String(container)}'`,
          ),
        ];
  const all: ExampleService[] = [
    {
      name: 'postgres',
      host: 'backend',
      dependsOn: [],
      body: [
        '    image: postgres:16-alpine',
        '    restart: unless-stopped',
        '    environment:',
        `      POSTGRES_USER: ${value('POSTGRES_USER', 'endora')}`,
        `      POSTGRES_PASSWORD: ${required('POSTGRES_PASSWORD', 'endora')}`,
        `      POSTGRES_DB: ${value('POSTGRES_DB', 'endora')}`,
        '    volumes:',
        '      - postgres-data:/var/lib/postgresql/data',
        ...published([['POSTGRES_PORT', 5432, 5432]]),
        '    healthcheck:',
        `      test: ['CMD-SHELL', 'pg_isready -U ${value('POSTGRES_USER', 'endora')} -d ${value('POSTGRES_DB', 'endora')}']`,
        '      interval: 5s',
        '      timeout: 5s',
        '      retries: 12',
      ],
    },
    {
      name: 'redis',
      host: 'backend',
      dependsOn: [],
      body: [
        '    image: redis:7-alpine',
        '    restart: unless-stopped',
        `    command: [${redisArguments.map((argument) => `'${argument}'`).join(', ')}]`,
        ...deployedOnly([
          '    environment:',
          '      # `redis-cli` reads its password from here, so the healthcheck below',
          '      # authenticates without the password on a command line.',
          `      REDISCLI_AUTH: ${REQUIRED('REDIS_PASSWORD')}`,
        ]),
        '    volumes:',
        '      - redis-data:/data',
        ...published([['REDIS_PORT', 6379, 6379]]),
        '    healthcheck:',
        '      # `grep`, because redis-cli exits 0 on an error reply such as NOAUTH:',
        '      # without it a probe that failed to authenticate would pass.',
        "      test: ['CMD-SHELL', 'redis-cli ping | grep -q PONG']",
        '      interval: 5s',
        '      timeout: 3s',
        '      retries: 12',
      ],
    },
    {
      name: 'meilisearch',
      host: 'backend',
      dependsOn: [],
      body: [
        '    image: getmeili/meilisearch:v1.11',
        '    restart: unless-stopped',
        '    environment:',
        // The development default is a real key rather than a blank, and it has
        // to be: `MEILI_ENV: production` is the same record's line in both
        // modes, and that image refuses to start on a master key shorter than
        // 16 bytes. A development machine with no search engine is a health
        // route reporting the instance degraded, which is the state FR-100 is
        // about.
        `      MEILI_MASTER_KEY: ${value('MEILI_MASTER_KEY', 'endora-development-master-key')}`,
        '      MEILI_ENV: production',
        "      MEILI_NO_ANALYTICS: 'true'",
        '    volumes:',
        '      - meilisearch-data:/meili_data',
        ...published([['MEILISEARCH_PORT', 7700, 7700]]),
        '    healthcheck:',
        '      # 127.0.0.1 and not localhost: the image resolves localhost to ::1',
        '      # as well and meilisearch binds IPv4 only, so busybox wget gives up',
        '      # on the first refusal and the check never reports healthy.',
        "      test: ['CMD', 'wget', '--quiet', '--spider', 'http://127.0.0.1:7700/health']",
        '      interval: 5s',
        '      timeout: 3s',
        '      retries: 12',
      ],
    },
    // The mail catcher exists in the development rendering only, and that is
    // the honest shape rather than an omission: production mail goes to a real
    // SMTP relay, and a catcher there would swallow every order confirmation a
    // client's customers are waiting for (FR-112). `axllent/mailpit` and not
    // `mailhog/MailHog` — measured 2026-09-14 through the GitHub API, MailHog's
    // last commit is 2024-02-13 and Mailpit's is 2026-09-06.
    ...(mode === 'development'
      ? [
          {
            name: 'mailpit',
            host: 'backend' as HostName,
            dependsOn: [],
            body: [
              '    image: axllent/mailpit:v1.31',
              '    restart: unless-stopped',
              '    environment:',
              // A development SMTP_URL that carries credentials is the ordinary
              // case — the client is pointing the same configuration at a real
              // relay tomorrow — and this catcher accepts them rather than
              // refusing mail nobody will read anyway. It keeps no volume: a
              // caught message is worth exactly one session.
              "      MP_SMTP_AUTH_ACCEPT_ANY: '1'",
              "      MP_SMTP_AUTH_ALLOW_INSECURE: '1'",
              ...published([
                ['MAILPIT_SMTP_PORT', 1025, 1025],
                ['MAILPIT_UI_PORT', 8025, 8025],
              ]),
              '    healthcheck:',
              '      # The same 127.0.0.1 rule the search engine\'s check carries, for',
              '      # the same reason: busybox wget gives up on the first refusal.',
              "      test: ['CMD', 'wget', '--quiet', '--spider', 'http://127.0.0.1:8025/readyz']",
              '      interval: 5s',
              '      timeout: 3s',
              '      retries: 12',
            ],
          },
        ]
      : []),
    {
      name: 'backend-migrate',
      host: 'backend',
      dependsOn: [['postgres', 'service_healthy']],
      body: [
        '    # One-shot: apply the migrations before the API starts, from the SAME',
        '    # image the API is about to run. A migrate job running a different',
        '    # build of the application is the half-built state that ordering',
        '    # exists to close.',
        IMAGE('backend'),
        '    # `dist/migrate.js` is what the backend this instance was scaffolded',
        '    # with compiles `src/migrate.ts` to.',
        "    command: ['node', 'dist/migrate.js']",
        '    environment: *backend-env',
        "    restart: 'no'",
      ],
    },
    {
      name: 'backend-install',
      host: 'backend',
      dependsOn: [
        ['postgres', 'service_healthy'],
        ['redis', 'service_healthy'],
        ['meilisearch', 'service_healthy'],
        ['backend-migrate', 'service_completed_successfully'],
      ],
      body: [
        '    # One-shot: run every installed module\'s install hooks once the schema',
        '    # exists and before the API starts — `pnpm run module:install --all`,',
        '    # compiled. A database whose first act after the migrations is a boot',
        '    # never runs them. Idempotent: an installed module reports itself done,',
        '    # so it runs on every start, like the migrations.',
        IMAGE('backend'),
        "    command: ['node', 'dist/module-commands/install.js', '--all']",
        '    environment: *backend-env',
        "    restart: 'no'",
      ],
    },
    {
      name: 'backend',
      host: 'backend',
      dependsOn: [
        ['postgres', 'service_healthy'],
        ['redis', 'service_healthy'],
        ['meilisearch', 'service_healthy'],
        ['backend-install', 'service_completed_successfully'],
      ],
      body: [
        IMAGE('backend'),
        '    # `restart` acts on an exit, never on `unhealthy`. The image runs a',
        '    # supervising parent (backend/scripts/supervise.mjs) that kills an API',
        '    # which stops answering /api/v1/_health and exits non-zero, which is',
        '    # what this policy restarts; `init: true` puts an init in front of it.',
        '    # On `docker stop` it forwards SIGTERM and waits up to 25 s for the',
        '    # queue consumers to drain, so the stop timeout is 30 s rather than',
        '    # Docker\'s 10. Tuned with BACKEND_SUPERVISOR_*; the defaults need no',
        '    # variable. A separate worker service runs `node dist/worker.js`, which',
        '    # never listens, and is not supervised.',
        '    restart: unless-stopped',
        '    init: true',
        '    stop_grace_period: 30s',
        '    environment: *backend-env',
        '    # Published on loopback only — your own nginx proxies the public',
        '    # name here and terminates TLS. See nginx.example.conf.',
        '    ports:',
        "      - '${API_HOST_PORT}:3001'",
        '    volumes:',
        '      # The local-filesystem assets adapter writes under backend/var.',
        '      - backend-assets:/app/backend/var',
        '    healthcheck:',
        "      test: ['CMD', 'node', '-e', \"fetch('http://127.0.0.1:3001/api/v1/_health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))\"]",
        '      interval: 10s',
        '      timeout: 5s',
        '      retries: 12',
        '      start_period: 30s',
      ],
    },
    {
      name: 'storefront',
      host: 'storefront',
      // A readiness convenience and not a correctness guarantee: the storefront
      // starts without the backend and its first page fetch fails. That is why
      // the three-host example replaces it with nothing (R3.6).
      dependsOn: [['backend', 'service_healthy']],
      body: [
        '    # Built from the storefront repository `endora new storefront` wrote,',
        '    # which is its own tree and declares no module package (D-195).',
        IMAGE('storefront'),
        '    # `restart` acts on an exit, never on `unhealthy`. The image runs a',
        '    # supervising parent that kills a server which stops answering and',
        '    # exits non-zero, which is what this policy restarts; `init: true`',
        '    # puts an init in front of it to reap orphaned processes. Tuned with',
        '    # STOREFRONT_SUPERVISOR_* (see scripts/supervise.mjs); the defaults',
        '    # need no variable.',
        '    restart: unless-stopped',
        '    init: true',
        '    environment:',
        '      NODE_ENV: production',
        "      PORT: '3000'",
        '      HOSTNAME: 0.0.0.0',
        ...storefrontBackendUrl(input.topology),
        ...revalidateSecret(input.topology),
        ...STOREFRONT_COOKIE_KEY,
        '      #',
        '      # The public origin is NOT settable here. The origin this shop puts',
        '      # in every canonical link, in its sitemap and in its robots.txt is',
        '      # inlined by `next build` from NEXT_PUBLIC_SITE_URL, and the repair',
        '      # for a wrong one is a rebuild rather than a value in this block.',
        '    ports:',
        "      - '${STOREFRONT_HOST_PORT}:3000'",
        '    healthcheck:',
        "      test: ['CMD', 'node', '-e', \"fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))\"]",
        '      interval: 10s',
        '      timeout: 5s',
        '      retries: 12',
        '      start_period: 20s',
      ],
    },
  ];
  if (input.admin) {
    all.push({
      name: 'admin',
      host: 'admin',
      // Nothing. The admin is static files behind a web server and talks to the
      // API from the browser, so it has no peer to wait for — which is why a
      // host of its own costs it nothing at all.
      dependsOn: [],
      body: [
        '    # Static files behind nginx. No database, no cache, no search, and no',
        '    # `depends_on`: it reaches the API from the browser, so it starts,',
        '    # restarts and rolls back on a schedule of its own.',
        IMAGE('admin'),
        '    restart: unless-stopped',
        '    ports:',
        '    # 8080 inside the container: the image runs nginx as an unprivileged user.',
        "      - '${ADMIN_HOST_PORT}:8080'",
        '    healthcheck:',
        "      test: ['CMD', 'wget', '--quiet', '--spider', 'http://127.0.0.1:8080/']",
        '      interval: 10s',
        '      timeout: 3s',
        '      retries: 6',
      ],
    });
  }
  return all;
}

/** R3.4 — a cross-host URL is a real origin, never a container name. */
function storefrontBackendUrl(topology: Topology): readonly string[] {
  if (topology === 'single-host') {
    return [
      '      # The server-side fetcher, over this project\'s own network. The',
      '      # container name resolves because both services are in one project;',
      '      # split them across hosts and this becomes a public origin.',
      '      BACKEND_BASE_URL: http://backend:3001',
    ];
  }
  return [
    '      # The backend is on another machine, so this is its PUBLIC origin. A',
    '      # container name resolves only on a shared Docker network and would',
    '      # fail here with a name lookup that says nothing about why.',
    '      # Where you have a private link between the two hosts, put that',
    '      # address here instead — it is the same value, over a cheaper path.',
    '      #',
    '      # WHAT THE SPLIT COSTS, AND IT IS NOT IN THE DIFF: every',
    '      # server-rendered page now makes a network round trip to a different',
    '      # machine. On one host that fetch was a bridge hop; here it is a TLS',
    '      # request over whatever is between the two, on every render.',
    '      BACKEND_BASE_URL: https://${API_DOMAIN}',
  ];
}

/** R3.5's second cost, stated in the file the operator edits. */
function revalidateSecret(topology: Topology): readonly string[] {
  if (topology === 'single-host') {
    return [
      '      # The secret `/api/revalidate` compares the backend\'s header',
      '      # against. Unset here, the endpoint answers 401 to a backend that is',
      '      # configured correctly.',
      '      REVALIDATE_SECRET: ${REVALIDATE_SECRET}',
    ];
  }
  return [
    '      # The secret `/api/revalidate` compares the backend\'s header against,',
    '      # and it must be the SAME value the backend has.',
    '      #',
    '      # THE SECOND COST OF THE SPLIT: on one host this value never left a',
    '      # private bridge network. Here it is a bearer secret on a public',
    '      # endpoint, presented over the internet on every catalogue change.',
    '      # Generate it freshly per environment and rotate it like a password.',
    '      REVALIDATE_SECRET: ${REVALIDATE_SECRET}',
  ];
}

/**
 * The storefront's own key for its sealed second-factor enrolment cookies.
 * Handed to the storefront service only: nothing else reads it, and unlike
 * `REVALIDATE_SECRET` it is not the same value anywhere else.
 */
const STOREFRONT_COOKIE_KEY: readonly string[] = [
  '      # The key the storefront seals its second-factor enrolment cookies',
  '      # with. Its own, shared with nothing. Under NODE_ENV=production a',
  '      # missing, placeholder or short value refuses to write those cookies.',
  '      STOREFRONT_COOKIE_SECRET: ${STOREFRONT_COOKIE_SECRET}',
];

/** The named volumes a set of services needs, derived from what they mount. */
function volumesFor(chosen: readonly ExampleService[]): readonly string[] {
  const named = new Set<string>();
  for (const service of chosen) {
    for (const line of service.body) {
      const match = /^ {6}- ([a-z-]+):\//.exec(line);
      if (match !== null) named.add(match[1]!);
    }
  }
  return [...named].sort();
}

/**
 * One compose document over a set of services.
 *
 * An edge whose target is not in the same document is **dropped**, never
 * translated: that is R3.6, and it is what makes the three-host files a
 * derivation of the single-host one rather than a second authoring of it.
 */
function composeDocument(
  header: readonly string[],
  chosen: readonly ExampleService[],
  declared: readonly EnvironmentInput[],
): string {
  const present = new Set(chosen.map((service) => service.name));
  const lines = [...header, ''];
  if (chosen.some((service) => service.name === 'backend')) {
    lines.push(...backendEnvironment(declared), '');
  }
  lines.push('services:');
  for (const service of chosen) {
    lines.push(`  ${service.name}:`, ...service.body);
    const edges = service.dependsOn.filter(([target]) => present.has(target));
    if (edges.length > 0) {
      lines.push('    depends_on:');
      for (const [target, condition] of edges) {
        lines.push(`      ${target}:`, `        condition: ${condition}`);
      }
    }
    lines.push('');
  }
  const volumes = volumesFor(chosen);
  if (volumes.length > 0) {
    lines.push('volumes:', ...volumes.map((name) => `  ${name}:`), '');
  }
  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}

// ── the development compose (`specs/125-first-mile-install/` §4.1) ──────────

/** Where the development compose is written, relative to the instance root. */
export const DEV_COMPOSE_PATH = 'compose.dev.yml';

/**
 * The names a document expands **without** an inline default (FR-111).
 *
 * The guard `envExampleFor` does not give you, and the reason it is a second
 * pattern rather than that function's constant is one character:
 * `/\$\{([A-Z0-9_]+)(?::[-?][^}]*)?\}/g`'s default clause is **non-capturing**, so
 * a match there says nothing about which of the two forms it was. Reusing it
 * here would report every expansion as defaulted — a guard that is green on
 * precisely the document it was written to refuse (spec §5.3.3).
 *
 * Sorted and de-duplicated, because the sentence this feeds is read by whoever
 * added the record, and three occurrences of one name is one repair.
 */
export function undefaultedExpansions(document: string): readonly string[] {
  const names = new Set<string>();
  // A required `${NAME:?…}` has no default either: it refuses an unopened `.env`.
  for (const match of document.matchAll(/\$\{([A-Z0-9_]+)(:[-?][^}]*)?\}/g)) {
    if (match[2] === undefined || match[2].startsWith(':?')) names.add(match[1]!);
  }
  return [...names].sort();
}

/**
 * The header of the one file in a scaffolded tree that is meant to be **run**.
 *
 * It says the command, it says what the file is not, and it says where the
 * other compose files are — because a tree holding both a production example
 * and a development stack is a tree in which somebody will start the wrong one.
 */
const DEVELOPMENT_HEADER: readonly string[] = [
  '# The backing services this instance needs on a DEVELOPMENT machine.',
  '#',
  '#   docker compose -f compose.dev.yml up -d --wait',
  '#   docker compose -f compose.dev.yml down',
  '#',
  '# `--wait` blocks until every health check below passes, which is what stops',
  '# `pnpm run migrate` racing a Postgres that is still initialising. Both lines',
  '# are `pnpm run dev:services` and `pnpm run dev:services:down` in this',
  '# repository, and this file is what they run.',
  '#',
  '# EVERY value below carries an inline default, so this works in a tree whose',
  '# `.env` you have never opened. Set any of them in `.env` beside this file to',
  '# override one — two checkouts on one machine want different host ports.',
  '#',
  '# Every port below listens on 127.0.0.1, this machine only. To reach one from',
  '# another machine on purpose, set DEV_SERVICES_BIND_ADDRESS=0.0.0.0 in `.env`',
  '# (or the address of one interface) and change the default passwords first.',
  '#',
  '# IT IS NOT A DEPLOYMENT, and it is deliberately not at one of Compose\'s four',
  '# default filenames: a bare `docker compose up` in this tree finds nothing.',
  '# The examples for a machine you own are in `deploy/` — they pull images you',
  '# have built and pushed, and they publish nothing on loopback by accident.',
  '#',
  '# There is no application service here. The backend, the admin and the',
  '# storefront run natively from this workspace (`pnpm run start`,',
  '# `pnpm run preview:admin`), against the ports published below.',
];

/**
 * `compose.dev.yml`, rendered from the catalogue in `development` mode.
 *
 * **Which services reach it is derived rather than listed** (FR-104): every
 * service whose image is this repository's own build — `${REGISTRY_IMAGE}/…` —
 * is an application service and is dropped, and everything else is a backing
 * service and is kept. So a backing service the catalogue gains appears here in
 * the same merge request with nothing edited, and an application service it
 * gains stays out, which is the direction both rules want. A list would have
 * been a second statement of the partition.
 *
 * `extra` exists for the guard's own proof and for nothing else: it is the only
 * way to put an expansion into this document that the catalogue cannot produce,
 * and a test that could not do that would be asserting the throw over a
 * document that never reaches it.
 */
export function developmentComposeFile(
  input: DeployInput,
  extra: readonly string[] = [],
): DeployFile {
  const backing = services(input, 'development').filter(
    (service) => !service.body.some((line) => line.includes('${REGISTRY_IMAGE}')),
  );
  const content = composeDocument([...DEVELOPMENT_HEADER, ...extra], backing, input.declared);
  const blank = undefaultedExpansions(content);
  if (blank.length > 0) {
    throw new Error(
      `deploy: ${DEV_COMPOSE_PATH} expands ${blank.join(', ')} with no inline default. This ` +
        'file is the one a client starts without editing anything, so an expansion with no ' +
        '`:-` default is a container that comes up wrong — or not at all — in a tree whose ' +
        '`.env` has never been opened. Give the record a default, or keep the value out of ' +
        'the development rendering.',
    );
  }
  return { path: DEV_COMPOSE_PATH, kind: 'derived', member: 'root', content };
}

/**
 * The defaults a rendered document carries, by name.
 *
 * Read off the document rather than off the catalogue that wrote it, which is
 * the same discipline `envExampleFor` states for the production examples:
 * *"derived from the rendered document rather than listed, so the two cannot
 * come apart"*. A caller therefore cannot be handed a port the file does not
 * publish.
 */
function inlineDefaults(document: string): ReadonlyMap<string, string> {
  const defaults = new Map<string, string>();
  for (const match of document.matchAll(/\$\{([A-Z0-9_]+):-([^}]*)\}/g)) {
    if (!defaults.has(match[1]!)) defaults.set(match[1]!, match[2]!);
  }
  return defaults;
}

/**
 * What each expansion of a rendered document **evaluates to** on this machine:
 * its inline default, unless `overrides` — the `.env` beside the document,
 * which is the file Compose itself reads — sets the name.
 *
 * Only names the document expands are answered, so an unrelated key in that
 * `.env` reaches nothing. Without this the addresses were composed from the
 * inline defaults alone, and an instance whose `.env` moved `REDIS_PORT` was
 * handed `redis://localhost:6379` — on a machine where 6379 is somebody else's
 * Redis, an instance quietly using a service that is not its own.
 */
function effectiveValues(
  document: string,
  overrides: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const values = new Map(inlineDefaults(document));
  for (const name of values.keys()) {
    const override = overrides.get(name);
    if (override !== undefined && override.length > 0) values.set(name, override);
  }
  return values;
}

/** One host port the development stack publishes. */
export interface PublishedPort {
  /** The variable that moves it, e.g. `POSTGRES_PORT`. */
  readonly variable: string;
  /** The port the document publishes when nothing sets the variable. */
  readonly fallback: number;
  /** The service that publishes it. */
  readonly service: string;
}

/**
 * Every host port the rendered development document publishes, in file order.
 *
 * Read off the document for {@link inlineDefaults}' reason: a caller that
 * probes these before starting the stack cannot be handed a port the file does
 * not publish, or miss one a catalogue record gained.
 */
export function developmentPublishedPorts(document: string): readonly PublishedPort[] {
  const found: PublishedPort[] = [];
  let service = '';
  let inServices = false;
  for (const line of document.split('\n')) {
    if (/^\S/.test(line)) inServices = /^services:\s*$/.test(line);
    if (!inServices) continue;
    const name = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (name !== null) {
      service = name[1]!;
      continue;
    }
    // An optional host address first — `${DEV_SERVICES_BIND_ADDRESS:-127.0.0.1}:`
    // or a literal one — and then the port this reads.
    const port =
      /^\s+-\s+['"]?(?:(?:\$\{[A-Z0-9_]+:-[^}]*\}|[0-9.]+|\[[0-9a-fA-F:]+\]):)?\$\{([A-Z0-9_]+):-(\d+)\}:\d+['"]?\s*$/.exec(line);
    if (port !== null) found.push({ variable: port[1]!, fallback: Number(port[2]), service });
  }
  return found;
}

/**
 * How a **natively running** process reaches the development stack (FR-105).
 *
 * One entry per input the rendered document actually answers, composed from the
 * defaults that document carries — so a changed port or a changed credential
 * moves the address in the same run, with no second list to edit. An entry
 * whose composition names something the document does not carry is **not
 * produced**: a document with no mail catcher yields no `SMTP_URL`, and nothing
 * here has to know that `SMTP_URL` is the `email` module's input.
 *
 * That is the compose half of FR-105's intersection. The other half is the
 * instance's own declaration and belongs to the caller: *"an input is derived
 * only when the development compose provides a service for it **and** this
 * instance declares it"*, and a caller that skipped the second test would write
 * a value for a module nobody installed.
 *
 * `localhost` and not a container name, for the reason FR-104 gives: nothing in
 * this document is an application, so every reader of these values is a process
 * on the host reaching a published port.
 */
export function developmentAddresses(
  document: string,
  overrides: ReadonlyMap<string, string> = new Map(),
): ReadonlyMap<string, string> {
  const defaults = effectiveValues(document, overrides);
  const addresses = new Map<string, string>();
  /** One input, composed only if the document answers every name it needs. */
  const compose = (name: string, needs: readonly string[], build: (of: (key: string) => string) => string): void => {
    if (!needs.every((key) => defaults.has(key))) return;
    addresses.set(name, build((key) => defaults.get(key)!));
  };
  compose('DATABASE_URL', ['POSTGRES_USER', 'POSTGRES_PASSWORD', 'POSTGRES_PORT', 'POSTGRES_DB'], (of) =>
    `postgresql://${of('POSTGRES_USER')}:${of('POSTGRES_PASSWORD')}@localhost:${of('POSTGRES_PORT')}/${of('POSTGRES_DB')}`,
  );
  compose('REDIS_URL', ['REDIS_PORT'], (of) => `redis://localhost:${of('REDIS_PORT')}`);
  compose('MEILISEARCH_URL', ['MEILISEARCH_PORT'], (of) => `http://localhost:${of('MEILISEARCH_PORT')}`);
  compose('MEILISEARCH_API_KEY', ['MEILI_MASTER_KEY'], (of) => of('MEILI_MASTER_KEY'));
  compose('SMTP_URL', ['MAILPIT_SMTP_PORT'], (of) => `smtp://localhost:${of('MAILPIT_SMTP_PORT')}`);
  return addresses;
}

/**
 * Where the mail catcher's own interface is, if this document runs one.
 *
 * Not an environment input — nothing reads it — and therefore not in
 * {@link developmentAddresses}. It is printed, because a client whose instance
 * sends mail to a port has no way to learn where that mail went.
 */
export function developmentMailUrl(
  document: string,
  overrides: ReadonlyMap<string, string> = new Map(),
): string | undefined {
  const port = effectiveValues(document, overrides).get('MAILPIT_UI_PORT');
  return port === undefined ? undefined : `http://localhost:${port}`;
}

// ── the runtime inputs, and the `.env.example` derived from them ────────────

interface RuntimeInput {
  readonly name: string;
  /**
   * What it decides — **the fallback, not the authority**.
   *
   * Since G3 a variable the resolved platform or an installed module declares
   * takes the **declaration's** sentence, and {@link envExampleFor} enforces
   * that precedence: an operator reading a rendered `.env.example` never reads
   * the sentence below for a name anything declares.
   *
   * It stays required all the same, and the reason is a failure mode rather
   * than tidiness. The declaration is read off the resolved platform package at
   * run time, so a platform whose `./env` entry point will not import — an older
   * release, a broken install — yields an empty one; with no fallback here the
   * compose examples would then refuse to render at all, turning a missing
   * sentence into a scaffold that fails. Most of these names are declared
   * somewhere in this repository and their sentences below are therefore dead
   * prose in every real run, which
   * `deploy-examples.test.ts`' precedence case is what keeps honest.
   */
  readonly meaning: string;
  /** The value written on the right of the `=`. An example, never a value. */
  readonly example: string;
  /**
   * How to fill in an example left **empty**, and what running on the empty
   * value costs — rendered after the sentence, whichever sentence the name
   * takes.
   *
   * It is about this file's example rather than about the variable, which is
   * why it is not left to the declaration: a declaration carries no default
   * (`environment-inputs.md` R1.3) and deliberately does not say whether the
   * boot survives without an input, so an operator shown a blank would
   * otherwise read nothing about how to fill it.
   */
  readonly whenEmpty?: string;
}

/**
 * What a *running* stack needs, as opposed to what a *build* needs.
 *
 * What this list is **for**, since G3: an **example value**. The sentence
 * saying what a variable decides comes from the instance's own environment
 * declaration wherever one covers the name, and an entry that carries a
 * `meaning` is one no declaration does — an image path, a host port, the
 * database container's own credentials. That split is the whole of it: a
 * declaration deliberately carries no default (`environment-inputs.md` R1.3),
 * and this file's whole subject is a stack an operator can paste and start.
 *
 * Every entry here is an **example**, per D-215: no real domain, no real
 * registry and no real secret. Which of them reach a given host's
 * `.env.example` is not decided here — {@link envExampleFor} takes the ones
 * that host's compose file actually expands, so a variable nothing reads is
 * never handed to an operator to fill in.
 */
const RUNTIME_INPUTS: readonly RuntimeInput[] = [
  {
    name: 'REGISTRY_IMAGE',
    meaning:
      'The image path without the per-layer suffix. Each service appends its own name, so ' +
      'one value serves the backend, the storefront and the admin.',
    example: 'registry.example.com/your-group/your-project',
  },
  {
    name: 'IMAGE_TAG',
    meaning:
      'Which build to run. A deploy job normally supplies the commit it built; set a value ' +
      'here only for a manual `up`.',
    example: 'latest',
  },
  {
    name: 'API_DOMAIN',
    meaning: 'The public host the backend answers on. DNS must already point at it.',
    example: 'api.example.com',
  },
  {
    name: 'STOREFRONT_DOMAIN',
    meaning: 'The public host the storefront answers on.',
    example: 'example.com',
  },
  {
    name: 'ADMIN_BASE_URL',
    meaning:
      "The admin's public origin, as the BACKEND needs to know it: `mfa` composes the links " +
      'it mails from this value. It is the backend\'s input and not the admin\'s, so it is ' +
      'here whether or not this instance ships an admin — an operator running one elsewhere ' +
      'still owes the backend its origin.',
    example: 'https://admin.example.com',
  },
  {
    name: 'CORS_ALLOWED_ORIGINS',
    meaning:
      'Which browser origins may call the API. Comma-separated, scheme and host, no trailing ' +
      'slash — the storefront and the admin. Wrong here, every call from both fails with a ' +
      'message that names none of this.',
    example: 'https://example.com,https://admin.example.com',
  },
  {
    name: 'API_HOST_PORT',
    meaning:
      'Where the backend is published on this machine. Keep the 127.0.0.1 prefix: your own ' +
      'nginx proxies the public name here, and nothing outside the machine should reach it.',
    example: '127.0.0.1:3001',
  },
  {
    name: 'STOREFRONT_HOST_PORT',
    meaning:
      'Where the storefront is published on this machine. Keep the 127.0.0.1 prefix, for the ' +
      'same reason the API port has one.',
    example: '127.0.0.1:3000',
  },
  {
    name: 'ADMIN_HOST_PORT',
    meaning:
      'Where the admin is published on this machine. Keep the 127.0.0.1 prefix: your own ' +
      'nginx proxies the public name here, and nothing outside the machine should reach it.',
    example: '127.0.0.1:8080',
  },
  {
    name: 'POSTGRES_USER',
    meaning: 'The database role the backend connects as.',
    example: 'endora',
  },
  {
    name: 'POSTGRES_PASSWORD',
    meaning:
      'Its password. Required: the compose file has no default for it, and `docker compose` ' +
      'refuses to start while it is empty. The database image reads it only when it first ' +
      'creates its volume, so changing it later means changing the role\'s password too.',
    // Empty rather than a placeholder: a placeholder starts the stack with a
    // password every copy of this file shares, and an empty one is refused.
    example: '',
    whenEmpty:
      'Generate one with `openssl rand -hex 32` (hex, because it goes unescaped into ' +
      'DATABASE_URL).',
  },
  { name: 'POSTGRES_DB', meaning: 'The database name.', example: 'endora' },
  {
    name: 'REDIS_PASSWORD',
    meaning:
      'The password Redis requires of every client; the backend\'s REDIS_URL carries it. ' +
      'Required: `docker compose` refuses to start while it is empty.',
    example: '',
    whenEmpty:
      'Generate one with `openssl rand -hex 32` (hex, because it goes unescaped into ' +
      'REDIS_URL).',
  },
  {
    name: 'MEILI_MASTER_KEY',
    meaning: 'The search engine\'s master key. `openssl rand -base64 32`.',
    example: 'change-me-generate-one',
  },
  {
    name: 'SESSION_COOKIE_SECRET',
    meaning: 'Signs the session cookie. `openssl rand -hex 32`, freshly per environment.',
    example: 'change-me-generate-one',
  },
  {
    name: 'NEWSLETTER_TOKEN_SECRET',
    meaning:
      'Signs newsletter confirmation and unsubscribe links. `openssl rand -base64 32`. ' +
      'Required in production: the backend refuses to boot without it, or on a value ' +
      'under 32 bytes.',
    // Empty rather than a placeholder: an empty key is refused by name at a
    // production boot, and a placeholder is a signing key every copy of this
    // file shares.
    example: '',
  },
  {
    name: 'SETTINGS_SECRET_ENCRYPTION_KEY',
    meaning: 'Encrypts the secret Settings modules store. Base64, 32 bytes.',
    // Empty rather than a placeholder: `change-me-generate-one` decodes to 16
    // bytes, which the backend boots on silently and then refuses at the first
    // save of a secret setting. Empty at least logs a warning at boot.
    example: '',
    whenEmpty:
      'Generate one with `openssl rand -base64 32`. Left empty, the backend boots with a ' +
      'warning and secret settings stay unavailable until it is set.',
  },
  {
    name: 'MFA_SECRET_ENCRYPTION_KEY',
    meaning:
      'Encrypts stored MFA secrets. `openssl rand -base64 32`. Empty, no second factor ' +
      'can be enrolled.',
    // Empty rather than a placeholder: `change-me-generate-one` decodes to 16
    // bytes, and `mfa` refuses to boot on a key that is not 32.
    example: '',
  },
  {
    name: 'SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS',
    meaning:
      'Keys SETTINGS_SECRET_ENCRYPTION_KEY held before it was changed, comma-separated. ' +
      'Values written under one of them stay readable until they are re-encrypted.',
    example: '',
    whenEmpty: 'Leave it empty unless the key has just been changed.',
  },
  {
    name: 'MFA_SECRET_ENCRYPTION_KEY_PREVIOUS',
    meaning:
      'Keys MFA_SECRET_ENCRYPTION_KEY held before it was changed, comma-separated. ' +
      'Second-factor secrets stored under one of them keep working until they are re-encrypted.',
    example: '',
    whenEmpty: 'Leave it empty unless the key has just been changed.',
  },
  {
    name: 'ASSETS_LIBRARY_HMAC_KEY',
    meaning:
      'Signs the links to private assets. `openssl rand -hex 32`. Empty, the backend boots ' +
      'and every private asset link is refused, naming this key.',
    // Empty rather than a placeholder: `change-me-generate-one` is not hex, so
    // the signer read it as raw bytes and signed with a string every copy of
    // this file shares. Empty is refused by name at the first signature.
    example: '',
  },
  {
    name: 'REVALIDATE_SECRET',
    meaning:
      'The shared secret the backend presents to the storefront after a content write, and ' +
      'the one the storefront compares it against. The SAME value on both. Empty, and the ' +
      'revalidator is a silent no-op: a catalogue change does not appear until the fetch ' +
      'cache expires on its own.',
    example: 'change-me-generate-one',
  },
  {
    name: 'STOREFRONT_COOKIE_SECRET',
    meaning:
      'The key the storefront seals its second-factor enrolment cookies with (the TOTP ' +
      'secret, the setup ticket, new recovery codes). The storefront\'s alone, shared with ' +
      'nothing. Required in production: a missing, placeholder or short value refuses to ' +
      'write those cookies, so no second factor can be enrolled on the storefront.',
    // Empty rather than a placeholder: a placeholder is a key every copy of
    // this file shares, and an empty one is refused by name.
    example: '',
    whenEmpty: 'Generate one with `openssl rand -hex 32`, freshly per environment.',
  },
  {
    name: 'TRUSTED_PROXY_HOPS',
    meaning:
      'How many proxies sit in front of the backend. One nginx is 1; a CDN in front of it ' +
      'makes it 2. Unset, the backend believes no forwarded address, which collapses the ' +
      'per-IP rate limit into one bucket for the whole internet.',
    example: '1',
  },
  {
    name: 'TRUSTED_PROXY_ADDRESSES',
    meaning:
      'The alternative to the hop count, for a proxy whose address is fixed: IPs, CIDR ' +
      'ranges, or loopback / linklocal / uniquelocal. Set ONE of the two — the backend ' +
      'refuses to boot with both, and there is deliberately no "trust everything" value.',
    example: '',
  },
  {
    name: 'BACKEND_RATE_LIMIT_MAX',
    meaning:
      'How many requests one client address may make a minute. Empty, 1000. All pages the ' +
      'storefront renders count as one client, so a storefront with much traffic needs more: ' +
      'start with 10 requests per page view, times the page views a second to carry, times 60.',
    example: '',
  },
  {
    name: 'DATABASE_POOL_MAX',
    meaning:
      'How many PostgreSQL connections one backend process may open. Empty, 10. More orders at ' +
      'the same time need more. Multiplied by the number of backend processes, it has to stay ' +
      'below max_connections of PostgreSQL (100 by default), with some left for migrations.',
    example: '',
  },
  {
    name: 'ADMIN_AUTH_ACCOUNT_WIDE_LIMIT',
    meaning:
      'Leave empty. Exactly `off` switches off the limit on wrong administrator passwords ' +
      'counted for one account across all addresses — for a public demo that publishes an ' +
      'administrator password ONLY, never where those passwords are secret. Empty, the ' +
      'limit is on.',
    example: '',
  },
  {
    name: 'DEFAULT_SALES_CHANNEL_CODE',
    meaning: 'The channel content resolves against when the request names none.',
    example: 'default',
  },
  {
    name: 'SALES_CHANNEL_HOST_MAP',
    meaning: 'host=channelCode pairs, comma-separated. Empty disables host resolution.',
    example: '',
  },
  {
    name: 'SMTP_URL',
    meaning:
      'Where mail goes. Empty, a production backend refuses to boot unless MAIL_DRIVER is ' +
      '`console`.',
    example: '',
  },
  { name: 'SMTP_FROM', meaning: 'The From address on that mail.', example: 'no-reply@example.com' },
  {
    name: 'MAIL_DRIVER',
    meaning:
      'Leave empty. Exactly `console` writes every e-mail to the log instead of delivering ' +
      'it, for an instance that must not send mail; with neither this nor SMTP_URL a ' +
      'production backend refuses to boot.',
    example: '',
  },
  { name: 'LOG_LEVEL', meaning: 'How much the backend says.', example: 'info' },
];

/**
 * The `.env.example` for one compose file — exactly the variables it expands.
 *
 * Derived from the rendered document rather than listed, so the two cannot come
 * apart: a variable the compose file expands and this file does not declare is
 * an operator finding a blank at run time, and a variable declared here that
 * nothing reads is a value nobody can act on. A `${NAME}` with no entry in
 * {@link RUNTIME_INPUTS} is a programming error and says so rather than being
 * written out with no explanation.
 */
function envExampleFor(
  header: readonly string[],
  compose: string,
  declared: readonly EnvironmentInput[],
): string {
  const referenced = new Set(
    [...compose.matchAll(/\$\{([A-Z0-9_]+)(?::[-?][^}]*)?\}/g)].map((match) => match[1]!),
  );
  const describes = new Map(declared.map((input) => [input.name, input] as const));
  const lines = [...header];
  for (const input of RUNTIME_INPUTS) {
    if (!referenced.has(input.name)) continue;
    referenced.delete(input.name);
    // The declaration wins wherever one covers the name — see
    // {@link RuntimeInput.meaning} for why the fallback below still exists.
    const declaration = describes.get(input.name);
    const sentence =
      declaration === undefined ? input.meaning : declarationSentence(declaration);
    lines.push(
      '',
      ...wrapComment(sentence),
      ...(input.whenEmpty === undefined ? [] : wrapComment(input.whenEmpty)),
      `${input.name}=${input.example}`,
    );
  }
  // A variable only the declaration covers. It is rendered rather than refused
  // because the declaration is the more authoritative of the two sources: an
  // input a module started reading arrives here with its own sentence and needs
  // no entry written beside it. It gets no example, because a declaration
  // deliberately carries no default (`environment-inputs.md` R1.3) and one
  // invented here would be the seventieth home of a value nobody reviewed.
  for (const input of declared) {
    if (!referenced.has(input.name)) continue;
    referenced.delete(input.name);
    lines.push('', ...wrapComment(declarationSentence(input)), `${input.name}=`);
  }
  if (referenced.size > 0) {
    throw new Error(
      `deploy: the compose example expands ${[...referenced].sort().join(', ')}, which ` +
        'neither RUNTIME_INPUTS nor this instance\'s environment declaration describes. An ' +
        'operator would be handed a stack with a blank where a value belongs and no sentence ' +
        'saying what it decides.',
    );
  }
  return `${lines.join('\n')}\n`;
}

/**
 * One declared input's sentence, as the operator reads it in a `.env.example`.
 *
 * The declaration's own words in both halves — what it decides, and what leaving
 * it unset costs — because a rewrite here would be a second statement of the
 * author's fact with nothing reconciling the two.
 */
function declarationSentence(input: EnvironmentInput): string {
  if (input.requirement.kind === 'optional') {
    return `${input.describes.en} Without it, ${input.requirement.without.en}`;
  }
  if (input.requirement.kind === 'requiredWhen') {
    return (
      `${input.describes.en} Required when ` +
      `${input.requirement.input}=${input.requirement.equals}.`
    );
  }
  return `${input.describes.en} Required.`;
}

/** One sentence, wrapped to a width a terminal shows whole. */
function wrapComment(text: string, prefix = '# '): readonly string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line.length > 0 && `${line} ${word}`.length > 84) {
      out.push(`${prefix}${line}`);
      line = word;
      continue;
    }
    line = line.length === 0 ? word : `${line} ${word}`;
  }
  if (line.length > 0) out.push(`${prefix}${line}`);
  return out;
}

// ── the nginx example ──────────────────────────────────────────────────────

/**
 * The storefront's proxy buffer margin, line for line as
 * `deploy/nginx.example.conf` carries it (#805, #817).
 */
const STOREFRONT_PROXY_BUFFERS: readonly string[] = [
  '',
  "        # Headroom for the storefront's response headers. Nothing the storefront",
  '        # writes needs it: the quick-order preview, which rode in a cookie sized',
  "        # to nginx's DEFAULTS (proxy_buffer_size 4k, a 502 past it;",
  '        # large_client_header_buffers 4 8k, a 400 past it), is kept by the backend',
  '        # since #809. These lines are a margin, so headers you add yourself (a CSP,',
  '        # HSTS, more cookies) do not run into those defaults.',
  '        proxy_buffer_size 16k;',
  '        proxy_buffers 8 16k;',
  '        proxy_busy_buffers_size 32k;',
];

/**
 * Strict-Transport-Security, sent over HTTPS only. Both host examples start as
 * plain :80 blocks that certbot later rewrites, so the value is derived from
 * the connection: `$https` is "on" under TLS and empty otherwise, and nginx
 * sends no header whose value is empty.
 */
const STRICT_TRANSPORT_MAP: readonly string[] = [
  '# Strict-Transport-Security tells a browser to reach this name over HTTPS only,',
  '# for max-age seconds (one year) from the last response that carried it. It is',
  '# sent on HTTPS connections only: `$https` is "on" there and empty on :80, and',
  '# nginx sends no header whose value is empty. So nothing is sent before certbot',
  '# has added `listen 443 ssl`. Before you rely on it, make sure every name keeps',
  '# a valid certificate: a browser that has seen the header refuses plain HTTP and',
  '# certificate errors on that name until max-age runs out, and deleting the line',
  '# does not undo that. To try it out first, lower max-age (300 is five minutes).',
  '# includeSubDomains and preload are deliberately not set: they bind names this',
  '# file does not serve.',
  'map $https $strict_transport_security {',
  '    on      "max-age=31536000";',
  "    default \"\";",
  '}',
  '',
];

const STRICT_TRANSPORT_HEADER = '    add_header Strict-Transport-Security $strict_transport_security always;';

/** One `server` block, per public origin this instance actually has. */
function nginxBlock(
  title: string,
  domain: string,
  variable: string,
  port: string,
  extra: readonly string[],
  locationExtra: readonly string[] = [],
): readonly string[] {
  return [
    `# --- ${title} ${'-'.repeat(Math.max(0, 60 - title.length))}`,
    'server {',
    '    listen 80;',
    '    listen [::]:80;',
    `    server_name ${domain};${' '.repeat(Math.max(1, 28 - domain.length))}# <- ${variable}`,
    '',
    STRICT_TRANSPORT_HEADER,
    '',
    ...extra,
    '    location / {',
    `        proxy_pass http://${port};`,
    '        proxy_http_version 1.1;',
    '        proxy_set_header Host              $http_host;',
    '        proxy_set_header X-Real-IP         $remote_addr;',
    '        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;',
    '        proxy_set_header X-Forwarded-Proto $scheme;',
    '        proxy_set_header X-Forwarded-Host  $http_host;',
    '        proxy_set_header Upgrade           $http_upgrade;',
    '        proxy_set_header Connection        $connection_upgrade;',
    '        proxy_read_timeout 120s;',
    ...locationExtra,
    '    }',
    '}',
    '',
  ];
}

function nginxExample(input: DeployInput): string {
  return `${[
    '# An EXAMPLE reverse-proxy configuration for the nginx already on this host.',
    '#',
    '# The compose stack publishes each layer on a loopback port; this file',
    '# terminates TLS and proxies each public name to the matching local port. It',
    '# is not applied by anything: copy it, put your own names in, and let certbot',
    '# rewrite each block in place.',
    '#',
    '#   sudo cp nginx.example.conf /etc/nginx/sites-available/endora',
    '#   sudo ln -s /etc/nginx/sites-available/endora /etc/nginx/sites-enabled/endora',
    '#   sudo nginx -t && sudo systemctl reload nginx',
    '#   sudo certbot --nginx -d example.com -d api.example.com',
    '#',
    '# The blocks start as plain :80 so certbot has something to attach to. If you',
    '# changed the host ports in .env, change the proxy_pass targets to match.',
    '#',
    '# Host and X-Forwarded-Host are $http_host — the name WITH its port, as the',
    '# browser sent it. The storefront refuses a form submission whose forwarded',
    '# host differs from the page\'s origin, and on any port but 80 or 443 `$host`',
    '# alone drops the port and makes them differ.',
    '',
    '# Next.js and the API\'s event streams both need the Connection/Upgrade dance.',
    'map $http_upgrade $connection_upgrade {',
    '    default upgrade;',
    "    ''      close;",
    '}',
    '',
    ...STRICT_TRANSPORT_MAP,
    ...nginxBlock(
      'Storefront',
      'example.com',
      'STOREFRONT_DOMAIN',
      '127.0.0.1:3000',
      [
        '    # Room for the SSR responses of a large catalogue page.',
        '    client_max_body_size 25m;',
        '',
      ],
      STOREFRONT_PROXY_BUFFERS,
    ),
    ...(input.admin
      ? nginxBlock('Admin', 'admin.example.com', 'ADMIN_DOMAIN', '127.0.0.1:8080', [])
      : [
          '# There is deliberately no admin block: this instance was scaffolded',
          '# without the admin member, so there is no admin artefact to proxy and no',
          '# third public name. The backend still needs to be told an admin origin if',
          '# you run one elsewhere — see ADMIN_BASE_URL in .env.example.',
          '',
        ]),
    ...nginxBlock('Backend API', 'api.example.com', 'API_DOMAIN', '127.0.0.1:3001', [
      '    # Asset uploads and bulk imports go straight to the API.',
      '    client_max_body_size 100m;',
      '',
    ]),
  ]
    .join('\n')
    .replace(/\n+$/, '')}\n`;
}

/**
 * The same three loopback ports behind **one** public name, routed by path
 * (`specs/138-separate-components/` addendum, FR-029; D-284 clause 5 b).
 *
 * The order of the blocks is not nginx's — it picks an exact match, then the
 * longest prefix — it is a reader's: the two routes that are not where their
 * prefix suggests come first, each with the reason beside it.
 */
function nginxPathsExample(input: DeployInput): string {
  const proxy = (target: string): readonly string[] => [
    `        proxy_pass http://${target};`,
    '        proxy_http_version 1.1;',
    '        proxy_set_header Host              $http_host;',
    '        proxy_set_header X-Real-IP         $remote_addr;',
    '        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;',
    '        proxy_set_header X-Forwarded-Proto $scheme;',
    '        proxy_set_header X-Forwarded-Host  $http_host;',
    '        proxy_set_header Upgrade           $http_upgrade;',
    '        proxy_set_header Connection        $connection_upgrade;',
    '        proxy_read_timeout 120s;',
  ];
  return `${[
    '# An EXAMPLE reverse-proxy configuration for ONE public name, routed by path:',
    '#',
    '#   https://example.com/        the storefront',
    '#   https://example.com/admin/  the admin',
    '#   https://example.com/api/    the API',
    '#',
    '# It is the alternative to nginx.example.conf, which gives each layer a name of',
    '# its own. Use one or the other. Like that file it is applied by nothing: copy',
    '# it, put your own name in, and let certbot rewrite the block in place.',
    '#',
    '# What this layout asks of the builds, because both bundles carry their',
    '# addresses:',
    '#   - the API origin both frontends are built against is the host itself,',
    '#     https://example.com — NOT https://example.com/api. The API\'s routes already',
    '#     begin with /api/v1, so nothing is stripped and nothing is added;',
    ...(input.admin
      ? [
          '#   - the admin is built for the base path: the line `ADMIN_BASE_PATH=/admin/` in',
          '#     admin/.env.production, committed. Its asset URLs and its router start there.',
        ]
      : []),
    '# `endora install --public-url https://example.com` writes all of that for an',
    '# instance it stands up.',
    '#',
    '# Host and X-Forwarded-Host are $http_host — the name WITH its port. The',
    '# storefront refuses a form submission whose forwarded host differs from the',
    '# page\'s origin, and on any port but 80 or 443 `$host` alone drops the port.',
    '',
    'map $http_upgrade $connection_upgrade {',
    '    default upgrade;',
    "    ''      close;",
    '}',
    '',
    ...STRICT_TRANSPORT_MAP,
    'server {',
    '    listen 80;',
    '    listen [::]:80;',
    '    server_name example.com;',
    '',
    STRICT_TRANSPORT_HEADER,
    '',
    '    # Asset uploads and bulk imports go to the API through this name too.',
    '    client_max_body_size 100m;',
    '',
    '    # The one route under /api that is the STOREFRONT\'s own: the API calls it to',
    '    # refresh a cached page. An exact match wins over the prefix below.',
    '    location = /api/revalidate {',
    ...proxy('127.0.0.1:3000'),
    '    }',
    '',
    '    # The API. No trailing slash on proxy_pass: the path is passed on unchanged.',
    '    location /api/ {',
    ...proxy('127.0.0.1:3001'),
    '    }',
    '',
    '    # The API\'s one route outside /api: the public address of an uploaded asset.',
    '    location /assets/file/ {',
    ...proxy('127.0.0.1:3001'),
    '    }',
    '',
    ...(input.admin
      ? [
          '    # The admin. The trailing slash on proxy_pass strips /admin/, because the',
          '    # admin image serves its bundle at its own root — and answers index.html for',
          '    # every path it does not hold, which is what makes a reloaded screen work.',
          '    location = /admin {',
          '        return 301 /admin/;',
          '    }',
          '    location /admin/ {',
          ...proxy('127.0.0.1:8080/'),
          '    }',
          '',
        ]
      : [
          '    # There is deliberately no /admin/ block: this instance was scaffolded',
          '    # without the admin member, so there is no admin artefact to route to.',
          '',
        ]),
    '    # Everything else is the storefront.',
    '    location / {',
    ...proxy('127.0.0.1:3000'),
    ...STOREFRONT_PROXY_BUFFERS,
    '    }',
    '}',
  ].join('\n')}\n`;
}

// ── the image examples ─────────────────────────────────────────────────────

/**
 * The base image tag, derived from the `engines.node` the instance declares.
 *
 * R2.5a: a version this command chose would be a value nobody reviewed. The
 * major is what the range actually constrains, and a range with no digit in it
 * is not something a resolved manifest produces — the running interpreter's own
 * major is the fallback rather than a literal written here.
 */
export function nodeImage(enginesNode: string): string {
  const major = /(\d+)/.exec(enginesNode)?.[1] ?? process.versions.node.split('.')[0]!;
  return `node:${major}-slim`;
}

/** `corepack`, activating the package manager the root manifest pins. */
export function corepack(packageManager: string | undefined): readonly string[] {
  return packageManager === undefined
    ? [
        '# Your root manifest pins no `packageManager`, so corepack takes its own',
        '# default. Pin one and this line names it instead.',
        'RUN corepack enable',
      ]
    : [`RUN corepack enable && corepack prepare ${packageManager} --activate`];
}

/** The workspace manifests an install needs, which is one per written member. */
function memberManifests(input: DeployInput): readonly string[] {
  return [
    '# The lockfile is one of these on purpose: `--frozen-lockfile` below refuses',
    '# to resolve a range, so an image is built from the versions you committed and',
    '# never from whatever the registry had that morning. Commit it.',
    'COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./',
    ...(input.npmrc ? ['COPY .npmrc ./'] : []),
    'COPY backend/package.json backend/',
    ...(input.admin ? ['COPY admin/package.json admin/'] : []),
    ...(input.docs ? ['COPY docs/package.json docs/'] : []),
  ];
}

/** The `docker build` line, with every `--build-arg` the declaration emits. */
export function buildInvocation(target: BuildTarget, path: string): readonly string[] {
  const flags = buildArgFlags(target);
  return [
    `#   docker build -f ${path} \\`,
    ...flags.map((flag) => `#     ${flag} \\`),
    `#     -t \${REGISTRY_IMAGE}/${target}:\${IMAGE_TAG} .`,
  ];
}

/**
 * The `ARG`/`ENV` pair per input this target's build reads.
 *
 * `defaults` gives an argument the value it has when the build passes none.
 * One input has one: `DEPLOYMENT`, whose absence is silent — a blank value is
 * bare core, so an image built without `--build-arg DEPLOYMENT=…` composed none
 * of the overlay modules its own tree carries and looked exactly like an
 * instance that has none. The tree knows which deployment it is.
 */
export function argDeclarations(
  target: BuildTarget,
  defaults: ReadonlyMap<string, string> = new Map(),
): readonly string[] {
  return buildInputsFor(target).flatMap(({ input, consumer }) => {
    const fallback = defaults.get(consumer.buildArg);
    return [
      ...wrapComment(input.meaning),
      ...(fallback === undefined
        ? []
        : wrapComment(
            `Defaults to this instance's own deployment, apps/${fallback}/, so a build given ` +
              'no value for it still composes it. Pass an empty value for bare core.',
          )),
      `ARG ${consumer.buildArg}${fallback === undefined ? '' : `=${fallback}`}`,
      `ENV ${consumer.buildArg}=$${consumer.buildArg}`,
    ];
  });
}

/** Where the build-context ignore file is written, relative to the instance root. */
export const DOCKER_IGNORE_PATH = '.dockerignore';

/**
 * The root `.dockerignore` every image example builds against.
 *
 * Every Dockerfile here builds from the root of the instance, so the build
 * context is the whole tree unless this file says otherwise — the `.env` the
 * scaffold writes at the root with the secrets it generated, `deploy/.env`
 * with the production ones, every member's installed `node_modules` and the
 * assets the local adapter wrote. A pattern with no `**` matches the top level
 * only, which is why every pattern that names a file kind is recursive.
 *
 * One rendering, whatever the member set: the admin's line keeps the one
 * `.env.*` file its build reads and is inert in a tree with no admin. That is
 * also what lets `endora upgrade` write it into an existing instance without
 * asking which members it has.
 */
export function dockerIgnore(): string {
  return `${[
    '# What `docker build` leaves out of the context. Every Dockerfile under deploy/',
    '# builds from this directory, so without this file the whole tree is sent —',
    '# your .env files with it. A pattern with no `**/` matches the top level only.',
    '',
    '# Configuration: every .env at any depth, and every variant of it. The',
    '# examples hold no value and stay.',
    '**/.env',
    '**/.env.*',
    '!**/.env.example',
    '# The admin bundle\'s base path is read from this committed file at build time.',
    '# It holds no secret; see deploy/Dockerfile.admin.',
    '!admin/.env.production',
    'deploy/.env',
    '',
    '# Installed dependencies and build output: each image installs and builds its own.',
    '**/node_modules',
    '**/dist',
    '**/*.tsbuildinfo',
    'docs/build',
    'docs/.docusaurus',
    '',
    '# Local data the backend writes while it runs (the local assets adapter).',
    'backend/var',
    '',
    '# Version control.',
    '.git',
  ].join('\n')}\n`;
}

function backendDockerfile(input: DeployInput): string {
  return `${[
    '# syntax=docker/dockerfile:1.7',
    '# An EXAMPLE image for this instance\'s backend: the API and, by default, the',
    '# queue consumers beside it. Copy it, change what you need, own it.',
    '#',
    '# Build from the root of this repository, so the workspace is visible:',
    ...buildInvocation('backend', 'deploy/Dockerfile.backend'),
    '#',
    '# The backend runs BUILT output. `start`, `migrate` and every `module:*`',
    '# command name `dist/`, so the compile below is not an optimisation.',
    '',
    `FROM ${nodeImage(input.enginesNode)} AS base`,
    'ENV PNPM_HOME=/pnpm',
    'ENV PATH="$PNPM_HOME:$PATH"',
    '# argon2 ships a native addon; these cover a target with no prebuilt binary.',
    'RUN apt-get update \\',
    '  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \\',
    '  && rm -rf /var/lib/apt/lists/*',
    ...corepack(input.packageManager),
    'WORKDIR /app',
    '',
    '# --- dependencies: the manifests first, so a source edit does not reinstall ---',
    ...memberManifests(input),
    'RUN pnpm install --frozen-lockfile',
    '',
    '# --- the application: what its build reads, and nothing else ---',
    '# Named rather than `COPY . .`: the backend compiles `backend/src` and the',
    '# overlay code under `apps/`, and a file outside those two has no reason to be',
    '# in the image. `.dockerignore` at the root keeps every `.env`, the installed',
    '# `node_modules` and `backend/var` out of both.',
    'COPY apps/ apps/',
    'COPY backend/ backend/',
    '# The layer\'s own build command, and not a second spelling of it. Change what',
    '# `build:backend` runs and this image follows with no edit here.',
    'RUN pnpm run build:backend',
    '',
    ...argDeclarations('backend', new Map([['DEPLOYMENT', input.deployment]])),
    '',
    'ENV NODE_ENV=production',
    'ENV PORT=3001',
    'WORKDIR /app/backend',
    '# The process runs as `node`, the unprivileged user the base image ships. The',
    '# local-filesystem assets adapter writes under backend/var, which the compose',
    '# example mounts a volume over: created here and owned by that user, a new',
    '# volume takes its owner from it.',
    'RUN mkdir -p /app/backend/var && chown node:node /app/backend/var',
    'USER node',
    'EXPOSE 3001',
    '',
    '# The command is a supervising parent, not the API: Docker restarts a',
    '# container whose process exited and does nothing for one that is only',
    '# `unhealthy`. `scripts/supervise.mjs` runs the API as its child, forwards',
    '# signals and its exit code, probes /api/v1/_health over HTTP, and after a',
    '# run of unanswered probes kills it and exits non-zero so the restart policy',
    '# brings the container back. Run it with an init in front (`init: true`).',
    '# The compose example overrides this for the one-shot migrate and install',
    '# jobs, and a worker service runs `node dist/worker.js` unsupervised.',
    'CMD ["node", "scripts/supervise.mjs", "dist/index.js"]',
  ].join('\n')}\n`;
}

/**
 * The admin's own nginx server, written into the image by a heredoc so the
 * example stays one file. Its response headers sit in the server block: a
 * location with an `add_header` of its own would drop them all. No
 * Strict-Transport-Security here — TLS ends at the host nginx, which sends it.
 */
const ADMIN_SERVER_CONF: readonly string[] = [
  '# The admin\'s own nginx server. A single-page application needs every unknown',
  '# path to reach index.html, or a reload of any screen but the first answers 404.',
  '#',
  '# The content policy: scripts from this origin only; inline styles, because the',
  '# admin\'s components and charts set `style` attributes; images, media and frames',
  '# from any HTTPS origin, because files come from your storage or CDN and a',
  '# page-builder block can embed a video or a map. To admit another host — fonts',
  '# you add to admin/index.html, a monitoring script — add it to the matching',
  '# directive below. ADMIN_API_ORIGIN is filled in by the RUN line after it.',
  "COPY <<'NGINX' /tmp/admin-nginx.conf.in",
  'server {',
  '    # 8080, not 80: nginx runs as an unprivileged user, which may not bind below 1024.',
  '    listen 8080;',
  '    root /usr/share/nginx/html;',
  '',
  '    add_header X-Frame-Options "DENY" always;',
  '    add_header X-Content-Type-Options "nosniff" always;',
  '    add_header Referrer-Policy "strict-origin-when-cross-origin" always;',
  '    add_header Content-Security-Policy "' +
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self' data:",
      "img-src 'self' data: blob: https: ${ADMIN_API_ORIGIN}",
      "media-src 'self' blob: https: ${ADMIN_API_ORIGIN}",
      "connect-src 'self' ${ADMIN_API_ORIGIN}",
      "frame-src 'self' blob: https: ${ADMIN_API_ORIGIN}",
      "worker-src 'self'",
      "manifest-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self' ${ADMIN_API_ORIGIN}",
      "frame-ancestors 'none'",
    ].join('; ') +
    '" always;',
  '',
  '    location / { try_files $uri $uri/ /index.html; }',
  '}',
  'NGINX',
  '# The API origin the bundle was just built against; unset, the bundle falls back',
  '# to http://localhost:3001, and so does the policy.',
  'RUN origin="${VITE_API_BASE_URL:-http://localhost:3001}" && sed "s|\\${ADMIN_API_ORIGIN}|${origin%/}|g" /tmp/admin-nginx.conf.in > /tmp/admin-nginx.conf',
];

function adminDockerfile(input: DeployInput): string {
  return `${[
    '# syntax=docker/dockerfile:1.7',
    '# An EXAMPLE image for this instance\'s admin: a Vite build, served as static',
    '# files by nginx. It reaches the API from the browser and has no runtime',
    '# dependency on this tree, on Node, on the database, on Redis or on search —',
    '# which is what lets it live on a host of its own.',
    '#',
    '# Build from the root of this repository:',
    ...buildInvocation('admin', 'deploy/Dockerfile.admin'),
    '#',
    '# THE BUNDLE IS BOUND TO ONE API ORIGIN AT BUILD TIME. Vite inlines the value',
    '# below into the JavaScript, so one bundle serves one backend: promoting this',
    '# image from staging to production is a REBUILD, not a redeploy.',
    '#',
    '# The build needs this installed workspace and cannot be done without one: the',
    '# admin\'s own build runs `endora generate` first, which renders its screen',
    '# registry over the module packages THIS instance installed. That dependency',
    '# is what keeps one module list governing all three deployables.',
    '#',
    '# THE BUNDLE IS BOUND TO ONE DEPLOYMENT TOO. `DEPLOYMENT` below selects which',
    '# apps/<deployment>/ overlay admin layers it holds, and it holds no other\'s.',
    '',
    `FROM ${nodeImage(input.enginesNode)} AS build`,
    'ENV PNPM_HOME=/pnpm',
    'ENV PATH="$PNPM_HOME:$PATH"',
    ...corepack(input.packageManager),
    'WORKDIR /app',
    '',
    ...memberManifests(input),
    'RUN pnpm install --frozen-lockfile',
    '',
    '# What the admin build reads, and nothing else: its own tree, and the',
    '# deployment overlays under `apps/`, whose admin layers the bundle holds.',
    '# Named rather than `COPY . .`, so the backend\'s sources and anything else',
    '# beside them never enter this build.',
    'COPY apps/ apps/',
    'COPY admin/ admin/',
    '',
    ...argDeclarations('admin', new Map([['DEPLOYMENT', input.deployment]])),
    '# The path the bundle is served under is fixed at build time too. It is `/`',
    '# unless the admin shares a host with the storefront (nginx.paths.example.conf):',
    '# then commit `admin/.env.production` holding the line `ADMIN_BASE_PATH=/admin/`.',
    '# Vite reads that file for a production build, it holds no secret, and it is in',
    '# this build\'s context — where the git-ignored `admin/.env` never is: the root',
    '# `.dockerignore` leaves every other `.env` out.',
    '# The layer\'s own build command. It runs `endora generate` first, so the',
    '# registry the bundle is built from is this install\'s.',
    'RUN pnpm run build:admin',
    '',
    ...ADMIN_SERVER_CONF,
    '',
    '# --- runtime: static files, and nothing else ---',
    'FROM nginx:1.27-alpine AS run',
    '# nginx runs as the image\'s own unprivileged `nginx` user, not as root: the',
    '# `user` directive goes, the pid file moves to /tmp, and the directory that',
    '# holds nginx\'s temporary files becomes that user\'s. The server listens on',
    '# 8080, because only root may bind a port below 1024.',
    "RUN sed -i -e '/^user /d' -e 's|^pid .*|pid /tmp/nginx.pid;|' /etc/nginx/nginx.conf \\",
    '  && chown -R nginx:nginx /var/cache/nginx',
    'COPY --from=build /tmp/admin-nginx.conf /etc/nginx/conf.d/default.conf',
    'COPY --from=build /app/admin/dist /usr/share/nginx/html',
    'USER nginx',
    'EXPOSE 8080',
  ].join('\n')}\n`;
}

// ── the README ─────────────────────────────────────────────────────────────

function deployReadme(input: DeployInput, written: readonly string[]): string {
  const files = written.filter((path) => path !== 'README.md');
  const singleHost = input.topology === 'single-host';
  return `${[
    '# Deploying this instance',
    '',
    'Everything in this directory is an **example**. None of it is applied by anything, none',
    'of it is read back by any command, and no value in it was chosen by anybody but you: the',
    'domains are `example.com`, the secrets say `change-me`, and the registry is nowhere. Copy',
    'what you need onto the machines you run, change it, and own it from then on.',
    '',
    `These files were written for the **${input.topology}** topology, which was a flag on the`,
    'command that scaffolded this tree. The choice is recorded in no file and read by nothing —',
    'a machine layout is a fact about your machines, and the one thing this repository states',
    'about itself is the module list in the root `package.json`. Scaffold again with the other',
    'topology if you want to see its examples; nothing here has to be undone first.',
    '',
    '## What is here',
    '',
    '| File | What it is |',
    '| --- | --- |',
    ...files.map((path) => `| \`${path}\` | ${describeFile(path)} |`),
    '',
    '## Bringing it up',
    '',
    ...(singleHost
      ? [
          'One machine, one command:',
          '',
          '```',
          'docker compose --env-file .env -f compose.prod.yml up -d',
          '```',
          '',
          'The migration job runs first, then the install job (`module:install --all`, a no-op',
          'for a module already installed), and the API waits for both to exit 0, so a schema',
          'change and a new module\'s install hooks are applied before anything serves a request.',
          'Point your host nginx at the loopback ports (see `nginx.example.conf`) and let certbot',
          'handle TLS.',
          '',
          '## One host, with paths',
          '',
          '`nginx.example.conf` gives each layer a public name of its own. The other supported',
          'layout puts all three behind **one** name and routes by path — the storefront at `/`,',
          'the admin under `/admin`, the API under `/api` — and `nginx.paths.example.conf` is that',
          'routing. Use one file or the other. Three things differ from the per-name layout:',
          '',
          '1. **The API origin the frontends are built against is the host itself**',
          '   (`https://example.com`), not `https://example.com/api`: the API\'s routes already',
          '   begin with `/api/v1`, so the proxy passes `/api/` on unchanged.',
          ...(input.admin
            ? [
                '2. **The admin is built for its base path**: commit `admin/.env.production` holding',
                '   `ADMIN_BASE_PATH=/admin/`. Without it the bundle asks for its assets at `/assets/…`,',
                '   which on this host is not the admin.',
              ]
            : ['2. *(This instance has no admin member, so there is no admin to build for a path.)*']),
          '3. **Two routes are not where their prefix suggests.** `/api/revalidate` is the',
          '   storefront\'s own route and `/assets/file/` is the API\'s; the example has both.',
          '',
          'On this host a storefront page at `/admin` or `/api` can never be reached, so reserve',
          'both words in the `cms` module\'s reserved-segments Setting before an editor saves a CMS',
          'page under either. `endora install --public-url https://example.com` writes the',
          'addresses for this layout into an instance it stands up; here they are the three',
          'domain variables in `.env`, all set to the one name.',
        ]
      : [
          'Three machines, in this order. The order matters once, on a first bring-up: the',
          'storefront\'s first page fetch and the admin\'s first API call both need a backend',
          'that has migrated.',
          '',
          '1. **The backend host** — it owns every stateful service, the migration and install',
          '   jobs and the API:',
          '',
          '   ```',
          '   docker compose --env-file .env -f three-host/compose.backend.yml up -d',
          '   ```',
          '',
          '2. **The storefront host**:',
          '',
          '   ```',
          '   docker compose --env-file .env -f three-host/compose.storefront.yml up -d',
          '   ```',
          '',
          '3. **The admin host** — static files; it waits for nothing and can go up at any',
          '   point:',
          '',
          '   ```',
          '   docker compose --env-file .env -f three-host/compose.admin.yml up -d',
          '   ```',
          '',
          '**The three `.env` files are not interchangeable.** Each carries exactly the values',
          'its own compose file reads and nothing else — the backend\'s holds the database',
          'password and every encryption key, the storefront\'s holds one shared secret and two',
          'origins, the admin\'s holds an image tag and a port. Copying one onto another host',
          'either hands that host secrets it has no use for or leaves it starting with blanks.',
          '',
          '## What the split costs, and neither is in the diff',
          '',
          'Both are written into the files themselves, so an operator editing one meets them:',
          '',
          '1. **Every server-rendered storefront page gains a network round trip.** On one host',
          '   the SSR fetch was a bridge hop; here it is a TLS request to another machine, on',
          '   every render.',
          '2. **`REVALIDATE_SECRET` becomes a bearer secret on a public endpoint.** It never',
          '   left a private network before; now it crosses whatever is between the two hosts',
          '   on every catalogue change.',
          '',
          '## What replaces `depends_on` across hosts: nothing',
          '',
          'On one host the storefront waits for the backend to report healthy. That was a',
          'readiness convenience and never a correctness guarantee — the storefront starts fine',
          'without the backend and its first page fetch fails. Across hosts it is dropped and',
          '**not** replaced by a wait-for-it script, an init container or an orchestration',
          'dependency. Each layer starts, answers its own health check and tolerates an absent',
          'peer. The one edge whose loss would be a correctness bug — the API waiting for the',
          'migration job — is inside the backend host and is untouched.',
          '',
          '## What the three machines owe each other',
          '',
          'Four facts, none of which any one machine can check, because the other side of each',
          'is somewhere else. `endora install --only <component>` prints the same four when it',
          'stands one component up on a machine of its own.',
          '',
          '1. **The API allows a browser in by origin.** `CORS_ALLOWED_ORIGINS` in the backend',
          '   host\'s `.env` must contain the admin\'s and the storefront\'s public origins,',
          '   exactly as a browser sends them: scheme, host, port, no trailing slash. The same',
          '   list decides which pages may send the API a write that carries cookies; one from',
          '   any other page is refused with `REQUEST_ORIGIN_NOT_ALLOWED`.',
          '2. **The API origin is bound at build time.** The admin bundle (`VITE_API_BASE_URL`)',
          '   and the storefront\'s browser values (`NEXT_PUBLIC_API_BASE_URL`) are inlined when',
          '   each is built, so a changed API origin is a rebuild of both, not a restart.',
          '3. **The three public origins must be same-site** — one registrable domain, as in',
          '   `api.example.com`, `admin.example.com` and `shop.example.com`. Both session',
          '   cookies are host-only — the storefront\'s `SameSite=Lax`, the admin\'s',
          '   `SameSite=Strict` — so a browser does not send them from a page on another site.',
          '   Nothing checks this for you.',
          '4. **The admin shows the screens of the modules its own build installed.** An admin',
          '   image built from another tree must come from one that declares the module set the',
          '   API composes — the same release, and the same module list.',
        ]),
    '',
    '## Building the images',
    '',
    'The Dockerfiles here build from the **root of this repository**, because the admin bundle',
    'is rendered over the module packages this instance installed and cannot be built without',
    'the install. That is not a limitation to work around: it is what keeps one module list',
    'governing every artefact you deploy.',
    '',
    ...(input.admin
      ? [
          'One more consequence of it, stated because it surprises people: the admin bundle has',
          'its API origin inlined at build time. One bundle serves one backend, and moving an',
          'admin image from staging to production is a rebuild rather than a redeploy.',
          '',
        ]
      : []),
    'The commands are in each file\'s own header, with every `--build-arg` the build reads.',
  ]
    .join('\n')
    .replace(/\n+$/, '')}\n`;
}

function describeFile(path: string): string {
  if (path === 'compose.prod.yml') {
    return 'every service on one machine: the database, the cache, the search engine, the migration job, the API, the storefront and the admin';
  }
  if (path === '.env.example') return 'what that stack reads on every start. Copy to `.env` beside it; `.env` is git-ignored';
  if (path === 'nginx.example.conf') return 'a reverse-proxy block per public name, for the nginx already on the host';
  if (path === 'nginx.paths.example.conf') {
    return 'the alternative to it: ONE public name, routed by path — the storefront at `/`, the admin under `/admin`, the API under `/api`';
  }
  if (path === 'three-host/compose.backend.yml') {
    return 'the backend machine: the database, the cache, the search engine, the migration job and the API. Every stateful service is here';
  }
  if (path === 'three-host/compose.storefront.yml') return 'the storefront machine: one service, reaching the API over its public origin';
  if (path === 'three-host/compose.admin.yml') return 'the admin machine: static files behind nginx, with no peer to wait for';
  if (path.startsWith('three-host/.env.')) {
    const host = path.slice('three-host/.env.'.length).replace('.example', '');
    return `what the ${host} machine reads. Copy to \`.env\` on **that** machine and no other`;
  }
  if (path === 'Dockerfile.backend') return 'an example image for the API and its queue consumers';
  if (path === 'Dockerfile.admin') return 'an example image for the admin bundle, served by nginx';
  return 'an example';
}

// ── the plan ───────────────────────────────────────────────────────────────

const SINGLE_HOST_HEADER: readonly string[] = [
  '# An EXAMPLE production stack for ONE machine.',
  '#',
  '# It pulls images by tag and wires them together; it builds nothing and it',
  '# terminates no TLS. Your own nginx does that — see nginx.example.conf — and',
  '# every service below is published on a loopback port for it to reach.',
  '#',
  '#   docker compose --env-file .env -f compose.prod.yml up -d',
  '#',
  '# `.env` sits beside this file, is git-ignored, and is yours. Nothing here was',
  '# chosen by anybody else: see .env.example for what each value decides.',
];

function threeHostHeader(host: HostName, extra: readonly string[]): readonly string[] {
  return [
    `# An EXAMPLE production stack for the ${host.toUpperCase()} machine, one of three.`,
    '#',
    `#   docker compose --env-file .env -f compose.${host}.yml up -d`,
    '#',
    `# The \`.env\` this reads is \`.env.${host}.example\`, copied onto THAT machine.`,
    '# The three are not interchangeable: each carries exactly what its own file',
    '# reads, so copying one onto another host either hands it secrets it has no',
    '# use for or starts it with blanks. See README.md for the order.',
    ...extra,
  ];
}

/**
 * Every `deploy/` file this run writes.
 *
 * They are the **client's** kind: rendered once, edited by them, and read back
 * by nothing here. A file this command would read again would be a second home
 * for a fact the manifest already holds.
 */
export function deployFiles(input: DeployInput): readonly DeployFile[] {
  const all = services(input);
  const files: DeployFile[] = [];
  const write = (path: string, content: string): void => {
    files.push({ path: `deploy/${path}`, kind: 'client', member: 'root', content });
  };

  if (input.topology === 'single-host') {
    const compose = composeDocument(SINGLE_HOST_HEADER, all, input.declared);
    write('compose.prod.yml', compose);
    write(
      '.env.example',
      envExampleFor(
        [
          '# What this stack reads on every start. Copy to `.env` beside this file and fill it',
          '# in; `.env` is git-ignored and nothing here is a value anybody but you chose.',
          '#',
          '# These are the values THIS compose file expands, for a stack on a host. The',
          '# `.env.example` at the root of this repository is the one a development machine',
          '# reads and it is a different set: it names the database and the cache directly,',
          '# where the services below are named by the compose network instead.',
        ],
        compose,
        input.declared,
      ),
    );
    write('nginx.example.conf', nginxExample(input));
    write('nginx.paths.example.conf', nginxPathsExample(input));
  } else {
    const hosts: readonly HostName[] = input.admin
      ? ['backend', 'storefront', 'admin']
      : ['backend', 'storefront'];
    for (const host of hosts) {
      const chosen = all.filter((service) => service.host === host);
      const compose = composeDocument(
        threeHostHeader(host, extraHeaderFor(host)),
        chosen,
        input.declared,
      );
      write(`three-host/compose.${host}.yml`, compose);
      write(
        `three-host/.env.${host}.example`,
        envExampleFor(
          [
            `# What the ${host.toUpperCase()} machine reads on every start. Copy to \`.env\` on`,
            '# THAT machine and on no other — this file holds exactly the values',
            `# \`compose.${host}.yml\` expands, and the other two hosts hold theirs.`,
          ],
          compose,
          input.declared,
        ),
      );
    }
  }

  write('Dockerfile.backend', backendDockerfile(input));
  if (input.admin) write('Dockerfile.admin', adminDockerfile(input));
  write(
    'README.md',
    deployReadme(
      input,
      files.map((file) => file.path.slice('deploy/'.length)),
    ),
  );
  return files;
}

/** The one sentence each host's header owes beyond the shared four. */
function extraHeaderFor(host: HostName): readonly string[] {
  if (host === 'backend') {
    return [
      '#',
      '# Every stateful service is here — the database, the cache and the search',
      '# engine — along with the migration job. Putting one of them on another',
      '# machine is a layout these examples have not measured.',
    ];
  }
  if (host === 'storefront') {
    return [
      '#',
      '# One service, reaching the backend over its PUBLIC origin. It waits for',
      '# nothing: it starts without the backend and its first page fetch fails,',
      '# which is what the single-host `depends_on` bought and what is deliberately',
      '# not replaced here by a wait-for-it script or an init container.',
    ];
  }
  return [
    '#',
    '# Static files behind nginx. No database, no cache, no search, no Node and no',
    '# `depends_on` — it talks to the API from the browser. It is the cheapest of',
    '# the three to move, and the one whose bundle is bound to one API origin at',
    '# build time: promoting it between environments is a rebuild.',
  ];
}
