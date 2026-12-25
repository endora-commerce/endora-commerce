import { weakSecretReason } from '@endora-commerce/contracts';

/**
 * Whether this storefront can seal a cookie: the rule for `STOREFRONT_COOKIE_SECRET`
 * (`sealed-cookie.ts` carries why the key is a variable of its own).
 *
 * This module holds no cryptography on purpose: `instrumentation.ts` imports it, and that file is
 * compiled for the edge runtime too, which has no `node:crypto`.
 *
 * Issue #3248 — a refusal the customer meets has to be said twice: to the operator, in the
 * storefront's log, with the variable's name and how to generate one; and to the customer, as a
 * function that is not available, not as a failure worth trying again. And it has to come before
 * the backend is asked: switching two-step verification on, confirming it and new recovery codes
 * all end in a sealed cookie, and codes the browser could not be given are codes nobody sees.
 */

export const COOKIE_SECRET_VARIABLE = 'STOREFRONT_COOKIE_SECRET';

const GENERATE = `Generate one with \`openssl rand -hex 32\` and set ${COOKIE_SECRET_VARIABLE} in the environment this storefront reads.`;

/**
 * What is wrong with the key, as a sentence naming the variable, or `null` when it can be used.
 * Outside production a fixed development key stands in, so nothing is wrong there.
 */
export function cookieSecretProblem(): string | null {
  if (process.env['NODE_ENV'] !== 'production') return null;
  // The sentences are the backend boot check's (`production-secrets.ts`), so an operator reads one
  // message pattern for every weak key.
  const reason = weakSecretReason(process.env[COOKIE_SECRET_VARIABLE]);
  if (reason === null) return null;
  return `${COOKIE_SECRET_VARIABLE} ${
    reason === 'unset'
      ? 'is not set.'
      : reason === 'placeholder'
        ? 'is still a placeholder (it starts with "change-me").'
        : 'is shorter than 32 bytes.'
  }`;
}

/** The warning the serving process writes at start (`instrumentation.ts`), or `null`. */
export function cookieSecretStartWarning(): string | null {
  const problem = cookieSecretProblem();
  if (problem === null) return null;
  return (
    `Warning: ${problem} The storefront seals the cookies two-step verification passes between steps with it, ` +
    'so customers cannot switch two-step verification on, and a sign-in that must set it up cannot finish, until it is set. ' +
    `Everything else works. ${GENERATE}`
  );
}

/** Thrown where a cookie would have been sealed under a key that cannot be used. */
export class CookieSecretUnavailableError extends Error {
  constructor(problem: string) {
    super(
      // The opening words are the 0.115.0 upgrade note's, which operators were told to look for.
      `Refusing to start with NODE_ENV=production: ${problem} ` +
        'The storefront seals second-factor enrolment cookies with it, so no enrolment can start until it is set. ' +
        'A placeholder or a short value is a key somebody else can have. ' +
        GENERATE,
    );
    this.name = 'CookieSecretUnavailableError';
  }
}

/** Throws {@link CookieSecretUnavailableError} unless a cookie can be sealed now. */
export function assertCookieSecretUsable(): void {
  const problem = cookieSecretProblem();
  if (problem !== null) throw new CookieSecretUnavailableError(problem);
}

/**
 * For a server action's `catch`: whether `err` is the key's refusal. When it is, the refusal is
 * written to the storefront's log, since the customer is told only that the function is not
 * available.
 */
export function reportedCookieSecretRefusal(err: unknown): boolean {
  if (!(err instanceof CookieSecretUnavailableError)) return false;
  console.error(err.message);
  return true;
}
