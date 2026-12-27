// Retry options the GCS adapter hands `@google-cloud/storage`.
//
// From 9.0 the client's transport is gaxios, and it passes gaxios a custom
// `shouldRetry` built from `retryOptions.retryableErrorFn`. gaxios consults its
// own attempt counter only when no custom `shouldRetry` is given, so with the
// library's defaults an idempotent request — `bucket.exists`, `createReadStream`
// — that keeps failing with a retryable status (408, 429, 5xx) or a network
// error is retried without end, a few milliseconds apart. The function below
// keeps the library's own idempotency and transient-error decision and adds the
// bound back. `gcs-retry.test.ts` records the unbounded default, so the day the
// library bounds retries itself that case fails and this can go.

import {
  RETRYABLE_ERR_FN_DEFAULT,
  type GaxiosError,
  type StorageOptions,
} from '@google-cloud/storage';

type RetryOptions = NonNullable<StorageOptions['retryOptions']>;

/** Automatic retries after the first attempt — the library's documented default. */
export const GCS_MAX_RETRIES = 3;

/** The library's retry decision, refused once `GCS_MAX_RETRIES` retries have run. */
export function gcsRetryableErrorFn(err: GaxiosError): boolean {
  const attempt = err.config?.retryConfig?.currentRetryAttempt ?? 0;
  return attempt < GCS_MAX_RETRIES && RETRYABLE_ERR_FN_DEFAULT(err);
}

/**
 * `maxRetries` alone does not bound anything on 9.x (above), and the delay
 * fields are left out on purpose: the client hands them to gaxios, which reads
 * milliseconds where the library documents seconds, so its defaults would cap
 * every back-off at 64 ms. Without them gaxios backs off 0.1 s, 0.5 s and 1.5 s.
 */
export const gcsRetryOptions: RetryOptions = {
  autoRetry: true,
  maxRetries: GCS_MAX_RETRIES,
  retryableErrorFn: gcsRetryableErrorFn,
};
