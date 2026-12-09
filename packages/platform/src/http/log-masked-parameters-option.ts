/**
 * The route option `logMaskedParameters`.
 *
 * The request log masks the value of every path or query parameter whose name
 * is on the platform's list (`LOG_MASKED_PARAMETERS` in `./log-redaction.ts`:
 * `token`, anything ending in `token` or `secret`, `signature`, the API-key
 * spellings, `password`). A route whose URL carries a credential under another
 * name declares that name here, and the request line shows `[REDACTED]` in its
 * place:
 *
 * ```ts
 * app.get('/api/v1/auth/customer/oauth/:provider/callback', {
 *   config: { logMaskedParameters: ['code', 'state'] },
 * }, handler);
 * ```
 *
 * The declaration adds to the platform list and cannot remove a name from it.
 *
 * Declared as an ambient augmentation, carried by the `./http` barrel for its
 * side effect exactly as `sales-channel-access-option.ts` is, so every consumer
 * of the subpath may write the option without naming this file. Exports
 * nothing.
 */
declare module 'fastify' {
  interface FastifyContextConfig {
    /** Path or query parameter names whose values the request log masks on this route. */
    logMaskedParameters?: readonly string[];
  }
}

export {};
