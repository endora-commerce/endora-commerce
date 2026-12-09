/**
 * A production process refuses to boot on a weak key it signs or encrypts with.
 *
 * Every example env file this repository ships carries `change-me…` lines, and a
 * copied file used to boot: `SESSION_COOKIE_SECRET=change-me-hex-32` signed every
 * session cookie with a string anybody can read in the repository, and
 * `REVALIDATE_SECRET` was not looked at at all. The rule for what makes a value
 * unusable is `weakSecretReason` in `@endora-commerce/contracts`, which the
 * storefront applies too.
 *
 * ## Which inputs
 *
 * Derived from the declarations, never listed: every input that is `secret`
 * **and** `generable` — a key whose only required properties are that it is
 * unguessable and this environment's own, which is exactly a key this instance
 * mints — from the platform's declaration and from every shipped module's
 * manifest. Today that is `SESSION_COOKIE_SECRET`,
 * `SETTINGS_SECRET_ENCRYPTION_KEY`, `NEWSLETTER_TOKEN_SECRET`,
 * `ASSETS_LIBRARY_HMAC_KEY` and `MFA_SECRET_ENCRYPTION_KEY`. One more is added by
 * name: `REVALIDATE_SECRET` is minted too, and is declared not `generable` only
 * because two trees must share one value (`../env/index.ts`).
 *
 * A credential a third party issues — `SMTP_PASSWORD`, `MEILISEARCH_API_KEY`, an
 * OAuth client secret, the passwords inside `DATABASE_URL` and `REDIS_URL` — is
 * `secret` but not `generable`, and is left alone: its shape is the issuer's.
 *
 * ## When
 *
 * Only under `NODE_ENV=production`, which is what the platform already treats as
 * production (the `NODE_ENV` declaration in `../env/index.ts`): development and
 * test keep booting on their defaults. Two inputs must be set — the session key,
 * which a production process has always refused to start without, and the
 * newsletter key, which no longer falls back to the session key. Every other one
 * is checked when it is set: an empty one keeps the behaviour its declaration
 * describes (secret settings unavailable, the revalidator off, and so on).
 *
 * Called at the top of `composeApp()`, before the database is opened, so both
 * entry points of every deployment inherit it and the operator reads one message
 * naming every variable to fix rather than the first stack trace.
 */
import { weakSecretReason, type EnvironmentInput } from '@endora-commerce/contracts';

import { PLATFORM_ENVIRONMENT_INPUTS } from '../env/index.js';

/** Minted by the instance but shared by two trees, so not `generable` (see the header). */
const SHARED_MINTED_KEYS: ReadonlySet<string> = new Set(['REVALIDATE_SECRET']);

/** The keys a production process cannot run without. */
const REQUIRED_IN_PRODUCTION: ReadonlySet<string> = new Set(['SESSION_COOKIE_SECRET', 'NEWSLETTER_TOKEN_SECRET']);

const REMEDY =
  'Generate each with `openssl rand -hex 32` — or `openssl rand -base64 32` for a key its ' +
  'description says is base64 — and set it in the environment this process reads. ' +
  'REVALIDATE_SECRET must be the same value in the backend and the storefront.';

/** Refusal to boot a production process on a weak or missing key. */
export class ProductionSecretsRefusedError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(
      `Refusing to start with NODE_ENV=production: ${problems.join(' ')} ` +
        'A placeholder or a short value is a key somebody else can have. ' +
        REMEDY,
    );
    this.name = 'ProductionSecretsRefusedError';
  }
}

function problemOf(name: string, value: string | undefined): string | null {
  switch (weakSecretReason(value)) {
    case null:
      return null;
    case 'unset':
      return `${name} is not set.`;
    case 'placeholder':
      return `${name} is still a placeholder (it starts with "change-me").`;
    case 'too-short':
      return `${name} is shorter than 32 bytes.`;
  }
}

/**
 * Refuse one key that is unset, a placeholder or shorter than 32 bytes, naming
 * the variable and how to generate a value.
 */
export function assertStrongSecret(name: string, value: string | undefined): void {
  const problem = problemOf(name, value);
  if (problem !== null) throw new ProductionSecretsRefusedError([problem]);
}

/**
 * The inputs {@link assertProductionSecrets} checks: the platform's, in
 * declaration order, then the modules', each named once.
 */
export function productionSecretInputs(moduleInputs: readonly EnvironmentInput[]): EnvironmentInput[] {
  const checked = (input: EnvironmentInput): boolean =>
    input.secret && (input.generable || SHARED_MINTED_KEYS.has(input.name));
  const seen = new Set<string>();
  const out: EnvironmentInput[] = [];
  for (const input of [...PLATFORM_ENVIRONMENT_INPUTS, ...moduleInputs]) {
    if (!checked(input) || seen.has(input.name)) continue;
    seen.add(input.name);
    out.push(input);
  }
  return out;
}

/**
 * Under `NODE_ENV=production`, refuse to boot while a key this instance signs or
 * encrypts with is a placeholder, shorter than 32 bytes, or — for the session
 * and newsletter keys — not set. Every refused variable is named in one error.
 */
export function assertProductionSecrets(
  env: NodeJS.ProcessEnv,
  moduleInputs: readonly EnvironmentInput[],
): void {
  if (env['NODE_ENV'] !== 'production') return;
  const problems: string[] = [];
  for (const input of productionSecretInputs(moduleInputs)) {
    const value = env[input.name];
    const unset = value === undefined || value.trim() === '';
    if (unset && !REQUIRED_IN_PRODUCTION.has(input.name)) continue;
    const problem = problemOf(input.name, value);
    if (problem !== null) problems.push(problem);
  }
  if (problems.length > 0) throw new ProductionSecretsRefusedError(problems);
}
