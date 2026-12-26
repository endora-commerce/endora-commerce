/**
 * The request limit an operator sets: `BACKEND_RATE_LIMIT_MAX` and
 * `BACKEND_RATE_LIMIT_DISABLED`, read by `buildServer` itself so that no entry
 * point can leave them without effect.
 */

/** Requests one client may make a minute when nothing says otherwise. */
export const DEFAULT_REQUEST_LIMIT = 1000;

export interface RequestLimitEnv {
  max: string | undefined;
  disabled: string | undefined;
}

export interface RequestLimit {
  /** `null` switches the limiter off. */
  max: number | null;
  /** One sentence per variable whose value was not used. */
  warnings: string[];
}

export function parseRequestLimit(env: RequestLimitEnv): RequestLimit {
  const warnings: string[] = [];

  const disabled = (env.disabled ?? '').trim();
  if (disabled === 'true' || disabled === '1') return { max: null, warnings };
  if (disabled !== '' && disabled !== 'false' && disabled !== '0') {
    warnings.push(
      `BACKEND_RATE_LIMIT_DISABLED is ${JSON.stringify(disabled)}, which is neither "true" nor "1": the request limit stays on.`,
    );
  }

  const written = (env.max ?? '').trim();
  if (written === '') return { max: DEFAULT_REQUEST_LIMIT, warnings };
  const max = /^\d+$/.test(written) ? Number(written) : 0;
  if (max > 0 && Number.isSafeInteger(max)) return { max, warnings };
  warnings.push(
    `BACKEND_RATE_LIMIT_MAX is ${JSON.stringify(written)}, not a positive whole number: ` +
      `the default of ${String(DEFAULT_REQUEST_LIMIT)} requests a minute applies.`,
  );
  return { max: DEFAULT_REQUEST_LIMIT, warnings };
}
