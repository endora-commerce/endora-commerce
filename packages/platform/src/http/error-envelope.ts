import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { DeadlockException } from '@mikro-orm/core';
import { CustomerSessionRequiredError, ERROR_CODES, isAmountPrecisionIssue, isLineQuantityExceededIssue, isUnitPricePrecisionIssue, LINE_QUANTITY_MAX, type ErrorCode, type ErrorEnvelope, type ModuleErrorCode, type TranslationLanguage } from '@endora-commerce/contracts';
import { ZodError, type core as zodCore } from 'zod';
import { hasZodFastifySchemaValidationErrors } from '@fastify/type-provider-zod';
import { DATABASE_CONNECTION_WAIT_MS, isConnectionWaitTimeout } from '../db/connection-wait.js';
import { OrgWriteOutOfScopeError } from '../tenancy/tenant-context.js';
import { carriesNul } from './refused-character.js';
import { localizableDetail, localizableMessageRef } from './localizable-detail.js';
import { installResponseLanguage } from './response-language.js';
import { installResponseMessages, type ResponseMessageRef } from './response-messages.js';

/**
 * Fastify plugin that converts every error — Zod validation failures, MikroORM unique-constraint
 * violations, HttpError throws, or unexpected exceptions — into the project-wide error envelope
 * documented in specs/001-b2b-platform-foundation/contracts/README.md.
 */

export class HttpError extends Error {
  readonly statusCode: number;
  /**
   * The platform's own enumeration, or a code a module declared (feature 090,
   * D-182). `ModuleErrorCode` is branded and is produced only by
   * `defineModuleErrorCodes`, so a bare `'ACME_TYPO'` here is a compile error
   * rather than a code that travels the whole path and renders raw to an
   * operator with nothing reporting it.
   */
  readonly code: ErrorCode | ModuleErrorCode;
  // The legacy shape (an array of {path, issue}) is preserved for Zod-style
  // validation failures; `issue` is optional since spec 202, whose line refusal
  // names only the path (TM-15). Feature 022 introduced bulk-operation errors that
  // need a free-form object (e.g. `{ maxBatchSize: 200, attribute: "brand" }`).
  // Both shapes are propagated verbatim into the response envelope.
  readonly details?: Array<{ path: string; issue?: string }> | Record<string, unknown>;
  /**
   * Response headers this error implies, applied by the error handler below.
   *
   * A status code is sometimes only half the answer: `503 MODULE_DISABLED` is
   * `Retry-After` or it is an outage, and which one the client believes decides
   * whether it backs off or gives up. Before this, the header was set by the
   * one hook that knew it — `defineModuleRoutes` — so the identical error
   * thrown from a service call (`requireModuleEnabled`) or from a port
   * resolution reached the client without it. Carrying it on the error keeps
   * the answer the same wherever the throw happens.
   */
  readonly headers?: Readonly<Record<string, string>>;

  constructor(
    statusCode: number,
    code: ErrorCode | ModuleErrorCode,
    message: string,
    details?: Array<{ path: string; issue?: string }> | Record<string, unknown>,
    headers?: Readonly<Record<string, string>>,
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
    if (headers !== undefined) {
      this.headers = headers;
    }
    this.name = 'HttpError';
  }
}

/** Which translation bundle owns an error code's message. Injected — see below. */
export interface ErrorTranslationTargets {
  readonly [code: string]: { readonly moduleId: string; readonly key: string } | undefined;
}

export interface ErrorEnvelopeOptions {
  /**
   * `ErrorCode → {moduleId, key}`, injected by the composition root (D-54).
   *
   * The map lives in `_i18n` and used to be imported here directly — the one
   * thing in this plugin that was not injected, while the two functions below
   * already were. `src/http` is a kernel-obeying platform peer (D-52): the
   * kernel cannot compile without it, so a peer permitted to import a module is
   * a kernel importing modules with one extra hop, and in package terms it is
   * the cycle `kernel → http → mod-i18n → kernel`. Nothing was broken at
   * runtime — `_i18n` is `nonDeactivatable` and the map was then a static table
   * — but F4's precondition is that packages are not cyclic.
   *
   * **It stays injected rather than moving into `@endora-commerce/contracts`**, for symmetry
   * with the two functions below and because a routing table frozen into a
   * contracts release is a routing table a module cannot re-point when it takes
   * ownership of a code family.
   *
   * It is *not*, however, a per-deployment override, and this comment used to
   * say it was (issue #106). Translation values are shipped as module JSON,
   * reconciled into `translation_bundles` at boot and re-read on reload, and no
   * admin route edits one — so a deployment genuinely cannot change a sentence
   * by configuration. But re-routing a family through this map does not help:
   * both composition roots pass the same derivation, and a deployment cannot
   * substitute it without editing a core file, which is the thing the overlay
   * pattern exists to avoid. **A deployment's own overlay module can now change
   * the answer honestly** (feature 090): the map is
   * `buildErrorTranslationTargets` over the resolved manifest set, so an overlay
   * module that declares a code owns it — and one that declares a code a core
   * module already declares collides with it, and the code routes to neither.
   * What a deployment *can* already
   * do, with no new machinery, is decorate the `adminI18nService` registration
   * from its own overlay module (`ctx.di.decorate`, D-103) and answer
   * differently for the keys it cares about — a lever that reaches every string
   * rather than only an error family. Whether that is the answer #106 wants is a product
   * question, not a technical one, and nothing here assumes an answer: this hook
   * chooses the **key** and the **params**, never the value, so a value-level
   * override built later slots underneath both it and issue #65's token rule
   * without touching either.
   *
   * Absent, no message is translated; the envelope keeps the original text.
   */
  errorTranslationTargets?: ErrorTranslationTargets;
  translateErrorMessage?: (args: {
    moduleId: string;
    key: string;
    language: TranslationLanguage;
    originalMessage: string;
    /**
     * Values for the `{placeholder}`s in the sentence, read off the error's
     * `details` (issue #161).
     *
     * Substitution stays in `_i18n` — it already interpolates `{name}` for
     * every other backend-side lookup, and two implementations of one template
     * syntax is one too many. What this plugin decides is *which* values, and
     * the answer is the error's own structured metadata: `details` is already
     * on the wire, already survives the message replacement, and is already
     * where issue #65 put the discriminator this hook reads.
     */
    params?: Record<string, string | number>;
    request: FastifyRequest;
  }) => Promise<string>;
  /**
   * Which language this response is written in, decided per audience.
   *
   * Injected for the same reason the two functions above are: the *policy* —
   * the buyer's q-weighted header, the channel backstop, the admin's stored
   * preference — lives in `src/kernel/i18n/request-language.ts`, and
   * `src/http` may not import `src/kernel` (the kernel already imports
   * `HttpError` from here, so an edge back is the package cycle D-52 refuses).
   * Both composition roots may import both, and that is what joins them
   * (feature 083, D-137).
   *
   * Absent, or answering nothing, the envelope falls back to
   * `LANGUAGE_FALLBACK`. That fallback used to be reached by **every** buyer,
   * because both roots' closures returned `null` for a non-admin actor — issue
   * #234, and the reason the constant is no longer called "admin".
   */
  resolvePreferredLanguage?: (request: FastifyRequest) => Promise<TranslationLanguage | null | undefined>;
  /**
   * Each resolved module's manifest `name`, by id: what a refusal names a module
   * by when no bundle translates its name — the fallback the Modules screen
   * uses too (issue #3998). Absent, or without the module, the id is used.
   */
  moduleNames?: ReadonlyMap<string, string>;
}

export function registerErrorEnvelope(app: FastifyInstance, options: ErrorEnvelopeOptions = {}): void {
  // Feature 155 (D3/D4) — `request.responseLanguage()`, the one answer a
  // handler names a product in and this envelope translates the sentence into.
  const responseLanguage = installResponseLanguage(app, options.resolvePreferredLanguage);
  installResponseMessages(app, (request, ref) => bundleSentence(options, ref, request));
  app.addHook('preSerialization', async (request, reply, payload) => {
    if (!options.translateErrorMessage || !isErrorEnvelope(payload)) return payload;
    // A refusal marked with its own sentence (`localizableError`) names it; any
    // other is answered with the sentence registered for its code.
    const target = localizableMessageRef(payload.error) ?? options.errorTranslationTargets?.[payload.error.code];
    if (!target) return payload;
    try {
      return await localizeErrorEnvelope(options, target, payload, request, reply, responseLanguage);
    } catch (error) {
      // **Localising an error may never replace the error.**
      //
      // Every other way out of the decoration below already returns `payload`
      // unchanged — no target, a `VALIDATION_FAILED` carrying a machine token,
      // a sentence with a placeholder nothing filled — on the ruling that
      // untranslated prose which is true beats a rendered sentence that is
      // not. A throw was the one path that did neither, and it is the worst of
      // them: this hook runs during the serialisation of a reply Fastify is
      // already treating as an error, so Fastify cannot route the throw back
      // through `setErrorHandler`. It falls back to its own serialiser, and
      // the response stops being an `ErrorEnvelope` at all —
      // `{ statusCode, code, error, message }`, where `error` is the status
      // phrase and `error.code` is `undefined`.
      // The admin's API client (`@endora-commerce/admin-kit/lib`) sees
      // `'error' in body`, builds an `ApiError` out of it and reports
      // `undefined: undefined`.
      //
      // Both injected callbacks can throw and one of them measurably did:
      // feature 080's T052 turned the root's `adminPreferredLanguage` closure
      // into a read of the gated `adminUserReadPort`, so while `admin_users`
      // was platform-absent every error answered to a signed-in admin lost its
      // envelope — the `MODULE_DISABLED` refusal included, which is the one
      // whose job is to name the module an operator has to restore (issue
      // #161). `RequestLanguageDeps.adminPreferredLanguage` had said in
      // writing that a gated port here would do exactly that.
      //
      // So the guarantee is stated once, at the renderer, rather than at each
      // callback a root injects: an absent owner, a bundle store that cannot be
      // reached, and whatever the next callback turns out to be all degrade to
      // the untranslated envelope. This is deliberately **not** a
      // `catch` that hides a capability's absence from a caller — the caller
      // still gets the refusal, in full, in `LANGUAGE_FALLBACK`.
      request.log.warn(
        { err: error, code: payload.error.code, moduleId: target.moduleId },
        'error-envelope localisation failed; answering with the untranslated envelope',
      );
      return payload;
    }
  });

  app.setErrorHandler((error, request: FastifyRequest, reply: FastifyReply) => {
    const requestId = request.id;

    // The reply already went out, so no envelope can reach the client; log the
    // error, once, and send nothing (error-envelope-sent-reply.test.ts).
    //
    // - Fully sent (`reply.sent` is `writableEnded`) — typically a handler that
    //   sent without `return reply`, whose second send threw
    //   `ERR_HTTP_HEADERS_SENT`. Sending a 500 on top only made Fastify log
    //   `FST_ERR_REP_ALREADY_SENT` over the error worth reading.
    // - Headers sent, body unfinished — a body cut off half-way. Sending fails
    //   on `writeHead` and nothing ever ends the response, so the client waits
    //   until its own timeout; Fastify's default handler does the same.
    //   Destroying the response is what Fastify's own stream path does when a
    //   piped body fails after its headers (`sendStream` in `lib/reply.js`):
    //   the client sees the connection close instead of a body passed off as
    //   complete.
    if (reply.sent || reply.raw.headersSent) {
      request.log.error({ err: error }, 'error after the reply was sent; nothing more was sent');
      if (!reply.raw.writableEnded) reply.raw.destroy();
      return;
    }

    // Fastify wraps Zod validation errors from the Zod type provider — detect them via
    // the helper exposed by @fastify/type-provider-zod, then fall back to a plain ZodError.
    if (hasZodFastifySchemaValidationErrors(error)) {
      const validation = withDecidedUnionEntries(error.validation);
      const envelope: ErrorEnvelope = {
        error: {
          ...validationCode(validation),
          details: validation.map((issue) => ({
            path: issue.instancePath.replace(/^\//, '').replace(/\//g, '.'),
            issue: issue.message ?? 'invalid',
          })),
          requestId,
        },
      };
      reply.status(400).send(envelope);
      return;
    }

    if (error instanceof ZodError) {
      const issues = withDecidedUnions(error.issues);
      const envelope: ErrorEnvelope = {
        error: {
          ...validationCode(issues),
          details: issues.map((issue: zodCore.$ZodIssue) => ({
            path: issue.path.map(String).join('.'),
            issue: issue.message,
          })),
          requestId,
        },
      };
      reply.status(400).send(envelope);
      return;
    }

    if (error instanceof HttpError) {
      // A **server fault** is logged whether or not somebody wrapped it, and the
      // status code is what decides — not the class, and not the code.
      //
      // The 5xx branch used to return in silence, and that silence is what let
      // an instance answer `500 INTERNAL` to every request for months with
      // nothing to read: `NoSystemDefaultChannel` is an `HttpError`, so it never
      // reached the `request.log.error` at the bottom of this handler, and the
      // envelope's `requestId` was the entire trace. Diagnosing it needed a
      // `console.error` patched into an installed package.
      //
      // A 4xx stays silent, deliberately: it is the client saying something
      // wrong, its own envelope already says what, and logging it turns a
      // mistyped URL into log volume.
      if (error.statusCode >= 500) {
        request.log.error({ err: error, statusCode: error.statusCode, code: error.code }, 'server fault');
      }
      const envelope: ErrorEnvelope = {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
          requestId,
        },
      };
      const ownSentence = localizableMessageRef(error);
      if (ownSentence) localizableDetail(envelope.error, ownSentence);
      for (const [name, value] of Object.entries(error.headers ?? {})) {
        reply.header(name, value);
      }
      reply.status(error.statusCode).send(envelope);
      return;
    }

    // The organization-permission guard's refusal of a request that carries no
    // customer (`specs/170-organization-roles/`, research R-20). The guard is a
    // plain function in `@endora-commerce/contracts`, which cannot construct
    // `HttpError`, so it throws its own class; this is the same `401
    // UNAUTHORIZED` `requireCustomer` answers, and silent like it. Recognised
    // by class, never by its `statusCode` — that is not a claim this handler
    // takes from an arbitrary thrown object.
    if (error instanceof CustomerSessionRequiredError) {
      const envelope: ErrorEnvelope = {
        error: { code: ERROR_CODES.UNAUTHORIZED, message: error.message, requestId },
      };
      reply.status(401).send(envelope);
      return;
    }

    // The rate limiter's refusal. `@fastify/rate-limit` refuses by throwing a
    // plain `Error` with `statusCode: 429` (its default `errorResponseBuilder`),
    // having already set `Retry-After` and the `x-ratelimit-*` headers on the
    // reply — which `send` below keeps. Without this branch it reached the
    // fallback and every refusal, the host's global per-client limit and a
    // route's own (feature 146's draft-edit limit) alike, answered
    // `500 INTERNAL` and was logged as an unhandled error.
    //
    // **Only 429, deliberately.** Other throwers carry a `statusCode` too —
    // Fastify's content-type-parser errors among them — and mapping each of
    // those to a client error is a decision about that error, not this one.
    // A 5xx `statusCode` keeps reaching the logged fallback. Silent, like every
    // other 4xx: the client exceeded a budget; nothing is broken.
    //
    // **And only the limiter's own 429** (security review W4). A handler that
    // lets an upstream client's 429 escape is this server's fault, and mapping
    // it silently would hide it, so such an error reaches the logged
    // `500 INTERNAL` fallback like any other unrecognised `statusCode`. The
    // limiter's refusal is told apart by the `Retry-After` it has already set
    // on the reply: it writes that header on the exceeded path only, whereas
    // the `x-ratelimit-*` headers go on every request it counts — including
    // an allowed one whose handler then throws.
    if (isRateLimitRefusal(error, reply)) {
      const envelope: ErrorEnvelope = {
        error: {
          code: ERROR_CODES.RATE_LIMITED,
          message: 'Too many requests.',
          requestId,
        },
      };
      reply.status(429).send(envelope);
      return;
    }

    // The tenant write guard's refusal (D-260/A). Raised by
    // `tenancy/org-write-guard.ts` from inside `em.flush()`, so it arrives here
    // having rolled the whole transaction back — including the audit row.
    //
    // **403 and not 404, and this is deliberate** — a future reader will
    // otherwise "fix" it to a 404 by citing FR-008. FR-008 is about not
    // disclosing whether a *record* exists, and this is not that answer: it is a
    // **backstop** behind the surface's own gate (D-260/B), reached only when a
    // route accepted an organization id it never authorised. The caller supplied
    // the id, so "outside your scope" tells it nothing it did not already know,
    // and the error carries no organization and no set — see
    // `OrgWriteOutOfScopeError`. A 404 here would also be a lie about the one
    // thing the operator needs: that the request was refused rather than lost.
    // The indistinguishable-from-not-found answer is the *surface's* to give,
    // upstream, before the command runs.
    if (error instanceof OrgWriteOutOfScopeError) {
      const envelope: ErrorEnvelope = {
        error: {
          code: ERROR_CODES.FORBIDDEN,
          message: 'This write is outside your organization scope.',
          requestId,
        },
      };
      reply.status(403).send(envelope);
      return;
    }

    // MikroORM unique-constraint violation: `UniqueConstraintViolationException` has a
    // stable class name we can test without importing the full ORM type.
    //
    // **A 409 arriving from a tenant-keyed unique constraint is a missing scope
    // gate upstream, not a lost race** (D-260, corollary 1). The mapping is
    // right and stays: for a genuine duplicate, 409 and *"the resource was
    // changed by another process"* are the correct answer. What used to arrive
    // through it was a *refusal* — a scoped actor inserting a row for an
    // organization whose existing row its own narrowed read could not see, so
    // the composite primary key collided. Measured twice on the same shape, in
    // `quick_order` (087 §2.2) and in the five payment gateways. Both authors
    // delete it at its cause — the branch above refuses before the insert, and
    // the surface's own gate answers before the command runs — so a 409 on such
    // a path today means one of those two is missing, and the repair is
    // upstream rather than here.
    if ((error as { constructor?: { name?: string } }).constructor?.name === 'UniqueConstraintViolationException') {
      const envelope: ErrorEnvelope = {
        error: {
          code: ERROR_CODES.VERSION_CONFLICT,
          message: 'Unique constraint violated.',
          requestId,
        },
      };
      reply.status(409).send(envelope);
      return;
    }

    // Postgres deadlock (`40P01`) or serialization failure (`40001`) — issue
    // #2225. A concurrent write lost the race; the client should retry. Mapped
    // here, not in the Command Bus: hooks, the outbox and audit are not built
    // to re-run. Unlike the other 4xx it is logged, at `warn`: the request was
    // not at fault, and a deadlock that recurs is a lock-order defect the
    // operator has to be able to see — this branch is only the safety net.
    // A module that maps its own contention (`ORGANIZATION_WRITE_CONTENDED`)
    // throws an `HttpError`, answered above, so it never reaches this branch.
    if (isRetryableTransactionConflict(error)) {
      request.log.warn(
        { err: error, code: ERROR_CODES.TRANSACTION_CONFLICT },
        'transaction conflict (deadlock or serialization failure) answered 409',
      );
      const envelope: ErrorEnvelope = {
        error: {
          code: ERROR_CODES.TRANSACTION_CONFLICT,
          message: 'A concurrent write blocked this change. Try again.',
          requestId,
        },
      };
      reply.status(409).send(envelope);
      return;
    }

    // No database connection came free in time, or the database did not answer.
    // The next request may well be served, so it is a 503 with a pause, not a
    // 500. What the request had already saved stays saved, so the sentence does
    // not say that nothing changed. Logged like any other 5xx.
    if (someInChain(error, isConnectionWaitTimeout)) {
      request.log.error(
        { err: error, statusCode: 503, code: ERROR_CODES.DATABASE_BUSY },
        `no database connection within ${String(DATABASE_CONNECTION_WAIT_MS / 1000)} s`,
      );
      const envelope: ErrorEnvelope = {
        error: {
          code: ERROR_CODES.DATABASE_BUSY,
          message: 'The service is very busy right now. Try again in a moment.',
          requestId,
        },
      };
      reply.header('Retry-After', String(DATABASE_BUSY_RETRY_AFTER_SECONDS));
      reply.header('Cache-Control', 'private, no-store');
      reply.status(503).send(envelope);
      return;
    }

    // A character the database does not store: a NUL, which PostgreSQL refuses
    // ({@link UNSTORABLE_CHARACTER}). Answered as the client's
    // mistake only when the request carries one ({@link carriesNul}); the same
    // refusal of a value this server produced or fetched stays a logged 500.
    // Logged at `warn`, unlike the other 4xx: a route that meets it does not
    // check its input, and this branch is only the safety net.
    if (hasSqlState(error, UNSTORABLE_CHARACTER) && carriesNul(request)) {
      request.log.warn(
        { err: error, code: ERROR_CODES.VALIDATION_FAILED },
        'a character the database does not store, sent by the client, answered 400',
      );
      const envelope: ErrorEnvelope = {
        error: {
          code: ERROR_CODES.VALIDATION_FAILED,
          message: 'The request contains a character that cannot be used.',
          requestId,
        },
      };
      reply.status(400).send(envelope);
      return;
    }

    // A request Fastify itself refused before any route hook ran — an empty
    // body declared as JSON, a malformed one, one over `bodyLimit`, a media type
    // with no parser. Fastify raises these as `FST_*` errors carrying the 4xx
    // it means, and they used to reach the fallback below: `DELETE …/values`
    // with `Content-Type: application/json` and no body answered 500 INTERNAL
    // and was logged as an unhandled fault (error-envelope-body-parser.test.ts).
    //
    // The status is Fastify's, and the code is `VALIDATION_FAILED` because what
    // failed is the request's shape. Only Fastify's own codes are trusted: a
    // `statusCode` on an arbitrary thrown object is not a claim this handler
    // takes at face value, and a stray one stays a logged 500. Silent, like
    // every other 4xx here.
    if (isFastifyClientError(error)) {
      const envelope: ErrorEnvelope = {
        error: {
          code: ERROR_CODES.VALIDATION_FAILED,
          message: error.message,
          requestId,
        },
      };
      reply.status(error.statusCode).send(envelope);
      return;
    }

    // Fallback — 500. Log the full error; do not leak details to the client.
    request.log.error({ err: error }, 'unhandled error');
    const envelope: ErrorEnvelope = {
      error: {
        code: ERROR_CODES.INTERNAL,
        message: 'Internal server error.',
        requestId,
      },
    };
    reply.status(500).send(envelope);
  });

  // 404 fallback (Fastify's default is a plain text; we want the envelope).
  app.setNotFoundHandler((request: FastifyRequest, reply: FastifyReply) => {
    const envelope: ErrorEnvelope = {
      error: {
        code: ERROR_CODES.NOT_FOUND,
        message: `Route ${request.method} ${request.url} not found.`,
        requestId: request.id,
      },
    };
    reply.status(404).send(envelope);
  });
}

/**
 * `request.responseMessage()`'s lookup (issue #2143): the bundle's sentence, or
 * `null` where the envelope would keep the thrower's English. The empty string is
 * no sentence of a bundle, so it stands for "nothing found".
 */
async function bundleSentence(
  options: ErrorEnvelopeOptions,
  ref: ResponseMessageRef,
  request: FastifyRequest,
): Promise<string | null> {
  const target = 'code' in ref ? options.errorTranslationTargets?.[ref.code] : ref;
  if (!options.translateErrorMessage || !target) return null;
  const sentence = await options.translateErrorMessage({
    moduleId: target.moduleId,
    key: target.key,
    language: await request.responseLanguage(),
    originalMessage: '',
    ...('params' in ref && ref.params ? { params: { ...ref.params } } : {}),
    request,
  });
  return sentence === '' || hasUnfilledPlaceholder(sentence) ? null : sentence;
}

/**
 * The decoration itself: the written message replaced by the registered
 * sentence for its code, in the language this response is being answered in.
 *
 * Split out of the hook so the guard above wraps the whole of it and nothing
 * else — a `try` opened around the early returns too would be a blanket catch
 * over a payload that never entered the decoration.
 */
async function localizeErrorEnvelope(
  options: ErrorEnvelopeOptions,
  target: { moduleId: string; key: string },
  payload: ErrorEnvelope,
  request: FastifyRequest,
  reply: FastifyReply,
  responseLanguage: (request: FastifyRequest) => Promise<TranslationLanguage>,
): Promise<ErrorEnvelope> {
  // Narrowing only: the hook already refused a composition that injects no
  // translator, and this is the same `options` object.
  if (!options.translateErrorMessage) return payload;
  // VALIDATION_FAILED is overloaded: besides generic Zod failures it is the
  // code several services reuse while putting a specific, machine-readable
  // token in the message (e.g. `sku_in_use`, `attribute_not_found`,
  // `language_not_in_channel`). Unlike other registered codes — whose
  // message is human prose safe to localize wholesale — replacing this one
  // with the generic localized string would destroy the token that API
  // consumers (and contract tests) depend on. Leave its message verbatim.
  // One that marks its sentence (`localizableError`, issue #3869) has said it is prose.
  const own = localizableMessageRef(payload.error);
  if (own === undefined && payload.error.code === ERROR_CODES.VALIDATION_FAILED) return payload;
  // The same phenomenon one code lower, written down somewhere else (issue
  // #65). A code such as `FORBIDDEN` is shared by every permission failure in
  // the tree, so its sentence has to be generic — "You do not have permission
  // to perform this action." A refusal that is *not* about permission carries
  // a machine-readable token in `details.code` to say so, and the four
  // transact gates (`orders`, its external intake, `carts`, `quote_requests`)
  // all publish `organization_cannot_transact` there. Replacing their written
  // message with the family sentence told a buyer whose Organization was
  // blocked for a business reason that they lack permission: wrong, and
  // unactionable — they contact support about access rather than about the
  // block.
  //
  // So the token keys the sentence: `errors.<CODE>.<token>` when the bundle
  // has one, `errors.<CODE>` when the error carries no token. A token with no
  // sentence yet resolves to nothing, and both roots' translators answer a
  // missing key with the original message — which is the right fallback here,
  // because untranslated prose that is true beats a translated sentence that
  // is false. Re-routing the family to another module's bundle keeps working:
  // the module is still chosen by the injected map, and only the key inside it
  // changes. (That routing is not the per-deployment override this comment
  // once called it — see `errorTranslationTargets` above, issue #106.)
  //
  // The same reasoning one step further along (issue #161). `MODULE_DISABLED`
  // is one code for every gated port in the platform, so its sentence is
  // generic for the same reason `FORBIDDEN`'s is — but the specific part is
  // not a token choosing a different sentence, it is a *value* the one
  // sentence is missing. An operator refused a refund because a payment
  // gateway is switched off read "Module Disabled." and was not told which
  // module to switch back on, while `ModuleDisabledError` had carried the id
  // on the error object all along.
  //
  // So the error's structured metadata fills the sentence: `details`' scalar
  // members become the interpolation parameters. It is the same `details` the
  // token above is read from — already on the wire, already surviving this
  // replacement — so a thrower that wants its refusal named says so once, in
  // the place a client can branch on too.
  const params = own ? own.params && { ...own.params } : messageParams(payload.error.details);
  const token = own ? null : refusalToken(payload.error.details);
  const language = await responseLanguage(request);
  // Issue #3998 — and the module a refusal names is named the way the Modules
  // screen names it. `details.module` is an id (`inventory`, `admin_users`),
  // which is what a tool reads and what stays on the wire; the sentence is for
  // an operator, who knows the module by its translated name. Only a value
  // this hook read off `details` is replaced: a thrower that filled its own
  // sentence (`localizableError`) chose its params.
  if (!own && params && typeof params['module'] === 'string') {
    params['module'] = await moduleName(options.translateErrorMessage, options.moduleNames, params['module'], language, request);
  }
  const translated = await options.translateErrorMessage({
    moduleId: target.moduleId,
    key: token === null ? target.key : `${target.key}.${token}`,
    language,
    originalMessage: payload.error.message,
    ...(params ? { params } : {}),
    request,
  });
  // `specs/193-admin-form-extensions/` FR-042 — the entries a thrower marked
  // with the sentence they carry, in the same language. The same reference
  // when nothing is marked, which is every error but the field-rule ones.
  const details = await localizeDetails(options.translateErrorMessage, payload.error.details, language, request);
  const withDetails = details === payload.error.details ? payload : { ...payload, error: { ...payload.error, details } };
  // A sentence with a placeholder nothing filled is worse than the prose the
  // thrower wrote: `The "{module}" module is off` tells the operator less than
  // the original message and looks broken doing it. Same ruling as the missing
  // token key above — untranslated prose that is true beats a rendered
  // sentence that is not.
  if (hasUnfilledPlaceholder(translated)) {
    // The details may still have been translated: then the body is in that
    // language, and says so, for the reason the header is set below.
    if (withDetails !== payload) {
      reply.header('Content-Language', language);
      varyBy(reply, 'Accept-Language');
    }
    return withDetails;
  }
  // Say which language was chosen, and that the body varies with the header
  // that chose it (D-139 § 8.2). The sales-channel resolver already echoes
  // `X-Sales-Channel` on every response for exactly this reason, and the
  // precedent is the right one: a resolution nobody can see is a resolution
  // nobody audits. Had this header existed, issue #234 — every buyer
  // answered in English — would have been visible in a browser's network tab
  // from the first day.
  //
  // `Vary` is set only here, on a response whose body genuinely varies:
  // `catalog`, `search` and `cms` vary content on the same header and carry
  // no `Vary` either, which is a pre-existing cache-key gap this feature does
  // not widen and does not fix (T024).
  reply.header('Content-Language', language);
  varyBy(reply, 'Accept-Language');
  return {
    ...withDetails,
    error: {
      ...withDetails.error,
      message: translated,
    },
  };
}

/**
 * Where a module keeps its translated name: `MODULE_TEXT_KEYS.name` in
 * `lifecycle/module-text.ts`, the key the Modules screen's list is localised
 * from. Restated rather than imported because `src/http` is a peer the kernel
 * depends on and imports nothing of the platform's other directories; the
 * envelope's translation test holds the two equal.
 */
const MODULE_NAME_KEY = 'module.name';

/**
 * A module's name in `language`, from its own bundle (issue #3998). When no
 * bundle names it — an overlay module that ships no translations, a lookup that
 * fails — the manifest's `name`, as the Modules screen shows it; the id when
 * that is not known either, a value that is not a module id among them: a
 * refusal that names the module by its id is still true, and a refusal lost to
 * a name lookup is not.
 */
async function moduleName(
  translate: NonNullable<ErrorEnvelopeOptions['translateErrorMessage']>,
  manifestNames: ErrorEnvelopeOptions['moduleNames'],
  moduleId: string,
  language: TranslationLanguage,
  request: FastifyRequest,
): Promise<string> {
  const fallback = manifestNames?.get(moduleId) || moduleId;
  try {
    const name = await translate({ moduleId, key: MODULE_NAME_KEY, language, originalMessage: fallback, request });
    return name.trim() === '' || name === `${moduleId}.${MODULE_NAME_KEY}` ? fallback : name;
  } catch {
    return fallback;
  }
}

/**
 * Each `details[]` entry marked by `localizableDetail` with its `message` in
 * `language`, from the bundle the mark names; a sentence the bundle lacks, or
 * one with a placeholder nothing filled, keeps the thrower's English. The new
 * entries are plain copies, so the mark stays off the wire either way. The
 * same `details` reference when no entry is marked.
 */
async function localizeDetails(
  translate: NonNullable<ErrorEnvelopeOptions['translateErrorMessage']>,
  details: ErrorEnvelope['error']['details'],
  language: TranslationLanguage,
  request: FastifyRequest,
): Promise<ErrorEnvelope['error']['details']> {
  if (!Array.isArray(details) || !details.some((entry) => localizableMessageRef(entry) !== undefined)) return details;
  return Promise.all(
    (details as readonly Record<string, unknown>[]).map(async (entry) => {
      const ref = localizableMessageRef(entry);
      if (ref === undefined || typeof entry['message'] !== 'string') return entry;
      const message = await translate({
        moduleId: ref.moduleId,
        key: ref.key,
        language,
        originalMessage: entry['message'],
        ...(ref.params ? { params: { ...ref.params } } : {}),
        request,
      });
      return { ...entry, message: hasUnfilledPlaceholder(message) ? entry['message'] : message };
    }),
  ) as Promise<ErrorEnvelope['error']['details']>;
}

/**
 * Issue codes saying the input is not this shape at all, as opposed to a value
 * of the right shape that fails a check (`too_big`, `custom`, a format).
 */
const SHAPE_MISMATCH_CODES = new Set([
  'invalid_type',
  'invalid_value',
  'unrecognized_keys',
  'invalid_union',
  'invalid_key',
  'invalid_element',
]);

interface BranchIssue {
  readonly code: string;
  readonly path: readonly PropertyKey[];
  readonly message: string;
  readonly [key: string]: unknown;
}

/**
 * The issues of the one branch of a failed union whose shape the input has, or
 * `null` when none or several qualify.
 *
 * A union reports `invalid_union`, at its own path, when every branch failed
 * and none can be told apart as the one meant. Zod 4.3 told them apart by
 * whether a branch's failure was a check (it went on) or a shape mismatch (it
 * aborted); Zod 4.6 also aborts on an oversized array (it caps the array before
 * reading its elements), so a request in the right shape with one line too
 * many came back as `path: ''` instead of `lines`. Asking which branch failed
 * only on values restores the answer clients read.
 */
function decidedUnionBranch(errors: unknown): readonly BranchIssue[] | null {
  if (!Array.isArray(errors)) return null;
  const matched = errors.filter(
    (branch): branch is BranchIssue[] =>
      Array.isArray(branch) &&
      branch.length > 0 &&
      branch.every(
        (issue: unknown) =>
          typeof issue === 'object' &&
          issue !== null &&
          typeof (issue as { code?: unknown }).code === 'string' &&
          Array.isArray((issue as { path?: unknown }).path) &&
          !SHAPE_MISMATCH_CODES.has((issue as { code: string }).code),
      ),
  );
  return matched.length === 1 ? matched[0]! : null;
}

/** {@link decidedUnionBranch} over a `ZodError`'s issues: a decided union is replaced by its branch's issues. */
function withDecidedUnions(issues: readonly zodCore.$ZodIssue[]): zodCore.$ZodIssue[] {
  return issues.flatMap((issue) => {
    if (issue.code !== 'invalid_union') return [issue];
    const branch = decidedUnionBranch(issue.errors);
    if (!branch) return [issue];
    return withDecidedUnions(
      branch.map((inner) => ({ ...inner, path: [...issue.path, ...inner.path] }) as unknown as zodCore.$ZodIssue),
    );
  });
}

/**
 * {@link withDecidedUnions} over the type provider's wrapped issues, whose
 * `instancePath` is the issue's path and whose `params` carry the rest of it.
 */
function withDecidedUnionEntries<T extends { keyword: string; instancePath: string; message?: string; params: object }>(
  entries: readonly T[],
): T[] {
  return entries.flatMap((entry) => {
    if (entry.keyword !== 'invalid_union') return [entry];
    const branch = decidedUnionBranch((entry.params as { errors?: unknown }).errors);
    if (!branch) return [entry];
    const prefix = entry.instancePath.replace(/\/$/, '');
    return withDecidedUnionEntries(
      branch.map((inner) => {
        const { code, path, message, ...rest } = inner;
        const instancePath = `${prefix}/${path.map(String).join('/')}`;
        return { ...entry, keyword: code, instancePath, schemaPath: `#${instancePath}/${code}`, message, params: rest };
      }),
    );
  });
}

/**
 * The code and message a failed validation answers with. `VALIDATION_FAILED`,
 * unless every issue is the money-precision refusal (issue #417, owner ruling
 * of 2026-10-24): a typed amount with more than two decimal places is
 * `AMOUNT_PRECISION_EXCEEDED`, one code for every money field, and a code the
 * envelope translates — `VALIDATION_FAILED` is never translated (see
 * `localizeErrorEnvelope`). A request that fails anything else as well keeps
 * the generic code, with the precision issue listed among its details.
 *
 * A typed **unit price** keeps four places (owner ruling of 2026-10-25), and
 * one with more is `UNIT_PRICE_PRECISION_EXCEEDED`, a sibling code whose
 * sentence says four. A request refused for both kinds at once has no one
 * sentence that is true, so it keeps the generic code.
 *
 * A line quantity past `LINE_QUANTITY_MAX` is `LINE_QUANTITY_EXCEEDED`, on the
 * same terms (issue #351, architect ruling R1 on PR #1009): only when every
 * issue is that one.
 */
function validationCode(issues: readonly unknown[]): { code: ErrorCode; message: string } {
  if (issues.length > 0 && issues.every(isAmountPrecisionIssue)) {
    return { code: ERROR_CODES.AMOUNT_PRECISION_EXCEEDED, message: 'An amount has more than two decimal places.' };
  }
  if (issues.length > 0 && issues.every(isUnitPricePrecisionIssue)) {
    return { code: ERROR_CODES.UNIT_PRICE_PRECISION_EXCEEDED, message: 'A unit price has more than four decimal places.' };
  }
  if (issues.length > 0 && issues.every(isLineQuantityExceededIssue)) {
    return {
      code: ERROR_CODES.LINE_QUANTITY_EXCEEDED,
      message: `A line quantity may be at most ${LINE_QUANTITY_MAX.toLocaleString('en-US')}.`,
    };
  }
  return { code: ERROR_CODES.VALIDATION_FAILED, message: 'Request failed validation.' };
}

/**
 * The refusal token an error carries, or `null`.
 *
 * `details` has two shapes (see `errorEnvelopeSchema`): the Zod-style array of
 * `{path, issue}` pairs, which carries no token, and the free-form object a
 * domain error uses for structured metadata. Only the second can name one, and
 * only a non-empty string counts.
 */
function refusalToken(details: ErrorEnvelope['error']['details']): string | null {
  if (!details || Array.isArray(details)) return null;
  const code = (details as Record<string, unknown>)['code'];
  return typeof code === 'string' && code.length > 0 ? code : null;
}

/**
 * The values a sentence's `{placeholder}`s may be filled from, or `undefined`.
 *
 * Same two shapes as {@link refusalToken}: the Zod-style array carries
 * `{path, issue}` pairs and nothing a sentence names, so it contributes
 * nothing. From the free-form object only **scalars** are taken — an array or a
 * nested object has no defensible rendering inside prose, and one that
 * stringified to `[object Object]` in front of an operator would be a worse
 * message than the one it replaced.
 */
function messageParams(
  details: ErrorEnvelope['error']['details'],
): Record<string, string | number> | undefined {
  if (!details || Array.isArray(details)) return undefined;
  const params: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(details as Record<string, unknown>)) {
    if (typeof value === 'string' || typeof value === 'number') params[name] = value;
  }
  return Object.keys(params).length > 0 ? params : undefined;
}

/**
 * Add one field name to the response's `Vary`, keeping whatever is already
 * there.
 *
 * `reply.header('Vary', …)` replaces, and `@fastify/cors` writes `Vary: Origin`
 * on a cross-origin response — so a plain set would trade one cache-key defect
 * for another: every buyer's language, or every allowed origin, collapsing onto
 * one cached entry.
 */
function varyBy(reply: FastifyReply, field: string): void {
  const existing = reply.getHeader('Vary');
  const current = Array.isArray(existing) ? existing.join(', ') : (existing ?? '');
  const fields = String(current)
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (fields.some((part) => part.toLowerCase() === field.toLowerCase())) return;
  reply.header('Vary', [...fields, field].join(', '));
}

/**
 * The rate limiter's refusal: a thrown `statusCode: 429` on a reply the limiter
 * has stamped with `Retry-After` and `x-ratelimit-limit`; see the call site.
 */
function isRateLimitRefusal(error: unknown, reply: FastifyReply): boolean {
  if (!error || typeof error !== 'object') return false;
  if ((error as { statusCode?: unknown }).statusCode !== 429) return false;
  return reply.hasHeader('retry-after') && reply.hasHeader('x-ratelimit-limit');
}

/** `{name}` left standing after interpolation — see the call site. */
function hasUnfilledPlaceholder(message: string): boolean {
  return /\{\w+\}/.test(message);
}

/** A 4xx Fastify raised about the request itself — see the call site. */
function isFastifyClientError(error: unknown): error is { statusCode: number; message: string } {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; statusCode?: unknown; message?: unknown };
  return (
    typeof candidate.code === 'string' &&
    candidate.code.startsWith('FST_') &&
    typeof candidate.statusCode === 'number' &&
    candidate.statusCode >= 400 &&
    candidate.statusCode < 500 &&
    typeof candidate.message === 'string'
  );
}

/** How many levels of `cause` / `previous` {@link someInChain} reads. */
const ERROR_CHAIN_MAX_DEPTH = 6;

/** The pause a `503 DATABASE_BUSY` names. */
const DATABASE_BUSY_RETRY_AFTER_SECONDS = 10;

/** Deadlock and serialization failure. */
const RETRYABLE_CONFLICT = ['40P01', '40001'];

/**
 * What PostgreSQL answers to a NUL character: in a text parameter, in a JSON
 * value, and in the text of the statement itself, where the ORM writes some
 * values and which the character cuts short (`08P01`, a protocol violation).
 */
const UNSTORABLE_CHARACTER = ['22021', '22P05', '08P01'];

/**
 * A Postgres deadlock or serialization failure the client may retry (issue
 * #2225). Recognised by MikroORM's `DeadlockException`, or by the SQLSTATE on
 * the error or anything it wraps (`40P01` / `40001` only — other class-40
 * codes, and `55P03`, stay a logged 500).
 */
function isRetryableTransactionConflict(error: unknown): boolean {
  return someInChain(error, (current) => current instanceof DeadlockException) || hasSqlState(error, RETRYABLE_CONFLICT);
}

/** Whether `error`, or anything it wraps, carries one of these SQLSTATEs. */
function hasSqlState(error: unknown, codes: readonly string[]): boolean {
  return someInChain(error, (current) => {
    const { code } = current as { code?: unknown };
    return typeof code === 'string' && codes.includes(code);
  });
}

/**
 * The walk follows both `cause` and MikroORM's `previous`, like
 * `isWriteContention` in `organizations`; it is capped at
 * {@link ERROR_CHAIN_MAX_DEPTH} levels and visits each error once, so a cyclic
 * chain terminates.
 */
function someInChain(error: unknown, matches: (current: Error) => boolean): boolean {
  const seen = new Set<Error>();
  let level: unknown[] = [error];
  for (let depth = 0; depth < ERROR_CHAIN_MAX_DEPTH && level.length > 0; depth += 1) {
    const next: unknown[] = [];
    for (const current of level) {
      if (!(current instanceof Error) || seen.has(current)) continue;
      seen.add(current);
      if (matches(current)) return true;
      const { cause, previous } = current as { cause?: unknown; previous?: unknown };
      next.push(cause, previous);
    }
    level = next;
  }
  return false;
}

function isErrorEnvelope(payload: unknown): payload is ErrorEnvelope {
  if (!payload || typeof payload !== 'object') return false;
  const error = (payload as { error?: unknown }).error;
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; message?: unknown };
  return typeof candidate.code === 'string' && typeof candidate.message === 'string';
}
