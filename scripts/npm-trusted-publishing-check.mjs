#!/usr/bin/env node
/**
 * Before `changeset publish`: asks npm, for every package about to be
 * published, whether it accepts this workflow as the package's trusted
 * publisher, and stops the publish when it refuses one.
 *
 *     node scripts/npm-trusted-publishing-check.mjs <registry>
 *
 * `.github/workflows/publish.yml` runs it in the publish step. Trusted
 * publishing is the only credential there is, and `changeset publish` goes
 * dependency level by dependency level: without this question the packages npm
 * accepts are published before the first one it refuses, and a release stands
 * half published, at versions npm never gives back (run 53283180151 published
 * one package of 87 that way).
 *
 * It makes the two requests npm itself makes before a publish
 * (`lib/utils/oidc.js` of npm 11): an id token from GitHub, exchanged at the
 * registry for a credential for that one package. The credential is dropped
 * unread. Nothing of either answer is printed except its HTTP status.
 *
 * Packages whose version the registry already serves are not asked about:
 * `changeset publish` skips them.
 *
 * Exit status: 0 when npm accepted every package, 2 otherwise.
 */
import { execFileSync } from 'node:child_process';

const PREFIX = 'publish:packages —';
const PROCEDURE = 'specs/conventions/release-intent.md, "A package that is new on npm"';
const TRIES = 3;
const PAUSE_MS = Number(process.env.NPM_TRUSTED_PUBLISHING_RETRY_MS ?? 2000);

const registry = process.argv[2];
if (!registry) {
  process.stderr.write('usage: node scripts/npm-trusted-publishing-check.mjs <registry>\n');
  process.exit(2);
}
const base = registry.endsWith('/') ? registry : `${registry}/`;
const escaped = (name) => name.replace('/', '%2f');

/** The answer of the last try; `status` 0 when none came. A 429 or 5xx is tried again. */
async function request(url, init) {
  for (let attempt = 1; ; attempt += 1) {
    let status = 0;
    let body = null;
    try {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
      status = response.status;
      body = await response.json().catch(() => null);
    } catch {
      // No answer: reported as status 0, never with the error, which can name the URL.
    }
    if ((status !== 0 && status !== 429 && status < 500) || attempt === TRIES) return { status, body };
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS * attempt));
  }
}

/** The workspace's public packages, as pnpm lists them. */
function publicPackages() {
  const listed = execFileSync('pnpm', ['ls', '--recursive', '--depth', '-1', '--json'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(listed).filter((each) => each.name && each.version && !each.private);
}

/** `null` when npm accepts the package, else what went wrong, by kind. */
async function ask(name, version) {
  const packument = await request(`${base}${escaped(name)}`, {
    headers: { accept: 'application/vnd.npm.install-v1+json' },
  });
  if (packument.status !== 200 && packument.status !== 404) {
    return { kind: 'unanswered', detail: `the registry answered ${packument.status}` };
  }
  if (packument.body?.versions?.[version] !== undefined) return { kind: 'published' };
  if (packument.status === 404) return { kind: 'new' };

  const url = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.set('audience', `npm:${new URL(base).hostname}`);
  const idToken = await request(url, {
    headers: { authorization: `Bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
  });
  if (!idToken.body?.value) {
    return { kind: 'unanswered', detail: `GitHub gave no id token (${idToken.status})` };
  }
  const exchange = await request(`${base}-/npm/v1/oidc/token/exchange/package/${escaped(name)}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${idToken.body.value}` },
  });
  if (exchange.body?.token) return null;
  const kind = exchange.status >= 400 && exchange.status < 500 && exchange.status !== 429 ? 'refused' : 'unanswered';
  return { kind, detail: `the exchange answered ${exchange.status}` };
}

if (!process.env.ACTIONS_ID_TOKEN_REQUEST_URL || !process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) {
  process.stderr.write(`${PREFIX} no OIDC token is available, so npm cannot be asked about any package. Nothing was published.\n`);
  process.exit(2);
}

const problems = [];
let accepted = 0;
let published = 0;
for (const { name, version } of publicPackages()) {
  const problem = await ask(name, version);
  if (problem === null) accepted += 1;
  else if (problem.kind === 'published') published += 1;
  else problems.push({ name, version, ...problem });
}

if (problems.length === 0) {
  process.stdout.write(
    `${PREFIX} npm accepts this workflow as the trusted publisher of all ${accepted} packages to publish` +
      `${published === 0 ? '' : `; ${published} already published`}\n`,
  );
  process.exit(0);
}

const ADVICE = {
  new:
    'not on npm yet. A trusted publisher can only be set on a package that exists: ' +
    `create it and register this workflow first (${PROCEDURE})`,
  refused:
    'npm does not accept this workflow as the trusted publisher. On npmjs, under Settings > Trusted publishing, the ' +
    'entry is missing, names another repository, workflow file or environment, does not allow `npm publish`, or has ' +
    'expired: npm drops an entry that published nothing within 2 days of its creation. Create it again, then dispatch',
  unanswered: 'no usable answer. Dispatch again; if it repeats, look at the status pages of npm and GitHub',
};
const lines = [`${PREFIX} nothing was published: trusted publishing would fail for ${problems.length} of ${accepted + problems.length} packages.`];
for (const [kind, advice] of Object.entries(ADVICE)) {
  const some = problems.filter((problem) => problem.kind === kind);
  if (some.length === 0) continue;
  lines.push(`${some.length} × ${advice}:`);
  for (const { name, version, detail } of some) lines.push(`  ${name}@${version}${detail ? ` (${detail})` : ''}`);
}
process.stderr.write(`${lines.join('\n')}\n`);
process.exit(2);
