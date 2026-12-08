// Backend entry point.

//
// Composes every business module via `composeApp()` (see composition.ts) on
// top of the bare HTTP server from http/server.ts. The dev script
// (`pnpm --filter backend run dev`) and production both go through this.

import { buildServer } from '@endora-commerce/platform/composition';
import { composeApp, resolveSessionCookieSecret } from './composition.js';
import { deploymentRoot, deploymentSourceRoot } from './overlay/overlay-roots.js';

/** The sources the compiled overlays are judged against (#1848, FR-016); none under `tsx`'s. */
const sourceRoot = (): { deploymentSourceRoot?: string } => {
  const root = deploymentSourceRoot();
  return root === undefined ? {} : { deploymentSourceRoot: root };
};

async function main(): Promise<void> {
  const port = Number(process.env['PORT'] ?? 3001);
  // The development default this line used to compute lived in this `const` and
  // nowhere else, so the platform's composition — which reads the same variable
  // to sign newsletter links with — could not see it. It is resolved into the
  // environment now; see `composition.ts`. What this file does with
  // the value is unchanged, including refusing to start without one.
  const sessionCookieSecret = resolveSessionCookieSecret();

  if (!sessionCookieSecret) {
    console.error('SESSION_COOKIE_SECRET must be set in production');
    process.exit(1);
  }

  // Issue #220 — which proxy hop is believed about the client address is read by
  // `buildServer` itself, from TRUSTED_PROXY_HOPS / TRUSTED_PROXY_ADDRESSES, so
  // nothing is passed for it below; a value it cannot parse fails the build
  // and the boot with it. `check:trusted-proxy-entries` keeps it that way.

  // composeApp() wires every module and instantiates services eagerly (cipher
  // keys, registries, queue consumers). A misconfiguration (bad secret, missing
  // env) throws here — outside the listen try/catch below — which would surface
  // as an unhandled rejection with no context. Catch it and fail loud + clean.
  let composition: Awaited<ReturnType<typeof composeApp>>;
  try {
    composition = await composeApp({ deploymentRoot: deploymentRoot(), ...sourceRoot() });
  } catch (err) {
    console.error(
      '[boot] composeApp() failed — the backend cannot start. ' +
        'This is almost always a configuration problem (a required secret/env var ' +
        'missing or malformed). Original error follows:',
    );
    console.error(err);
    process.exit(1);
  }

  // Rate-limit knobs:
  //   BACKEND_RATE_LIMIT_DISABLED=true → bypass the limiter entirely
  //   BACKEND_RATE_LIMIT_MAX=<int>     → override the per-IP req/min ceiling
  // Default ceiling is 1000/min (set in buildServer); local SSR dev can
  // easily fire 10+ calls per page render across layout hooks, cart, /me,
  // upsells, etc. — a tighter limit makes every navigation flaky.
  const disableRateLimit =
    process.env['BACKEND_RATE_LIMIT_DISABLED'] === 'true' ||
    process.env['BACKEND_RATE_LIMIT_DISABLED'] === '1';
  const rateLimitMaxEnv = process.env['BACKEND_RATE_LIMIT_MAX'];
  const rateLimitMax = rateLimitMaxEnv ? Number(rateLimitMaxEnv) : undefined;

  let app: Awaited<ReturnType<typeof buildServer>>;
  try {
    app = await buildServer({
      sessionCookieSecret,
      openApi: {
        title: 'B2B Platform API',
        version: '0.0.0',
        serverUrl: `http://localhost:${port}`,
      },
      modules: composition.modules,
      errorEnvelope: composition.errorEnvelope,
      apiInterceptors: composition.apiInterceptors,
      ...(disableRateLimit ? { disableRateLimit: true } : {}),
      ...(rateLimitMax && Number.isFinite(rateLimitMax) ? { rateLimitMax } : {}),
    });
  } catch (err) {
    console.error('[boot] buildServer() failed — backend cannot start. Original error follows:');
    console.error(err);
    await composition.dispose();
    process.exit(1);
  }

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'shutting down backend');
    try {
      await app.close();
      await composition.dispose();
    } finally {
      process.exit(0);
    }
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  try {
    await app.listen({ port, host: '0.0.0.0' });
    app.log.info({ port }, 'backend listening');
  } catch (err) {
    app.log.error({ err }, 'failed to start backend');
    await composition.dispose();
    process.exit(1);
  }
}

void main();

