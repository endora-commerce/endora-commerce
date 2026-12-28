#!/usr/bin/env node
/**
 * After `changeset publish`: one line per package npm published, saying which
 * npm did it and whether npm trusted publishing (the OIDC exchange) or the
 * token in `.npmrc` authenticated it, then one summary line.
 *
 *     node scripts/npm-publish-auth-report.mjs <npm logs-dir>
 *
 * `.github/workflows/publish.yml` runs it in the publish step, over the
 * directory it hands npm as `NPM_CONFIG_LOGS_DIR`.
 *
 * ## Why npm's debug logs
 *
 * `changeset publish` pipes the output of each `pnpm publish` it spawns and
 * discards it when the publish succeeds, and npm reports the outcome of the
 * exchange at `verbose` or `silly` only. npm's debug log file records every
 * level whatever `loglevel` says, one file per npm process, so it is the one
 * place the answer survives.
 *
 * ## What is read, and what is never printed
 *
 * A debug log also holds config, headers and request URLs. Nothing is copied
 * from it except npm's own fixed messages: the `info using npm@` line, the
 * `oidc` reason lines, and the status of the id-token request, of the exchange
 * POST, of the packument lookup and of the PUT — the status, not the URL. The
 * only free text is what npm appends to an `oidc` message (the registry's
 * reason for refusing an exchange), and every output line goes through
 * {@link redact} before it is printed. The files themselves are never printed
 * whole and never leave the runner.
 *
 * ## A first publish
 *
 * A trusted publisher is set on a package that already exists, so a package's
 * first version is expected to use the token. npm 11 asks the registry for the
 * package's packument before the PUT (`lib/commands/publish.js`, the
 * `#registryVersions` lookup) and logs the answer: a 404 there is the registry
 * saying, in the same process and moments before the publish, that the name
 * has no version yet. That is read instead of asking the registry again,
 * which would need the network and would race the publish itself. npm 10 makes
 * no such lookup, so its packages read `first-publish=unknown`.
 *
 * Exit status: 0 whenever the directory could be read, whatever the logs say;
 * the publish step's own status is the publish's, not this report's.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** npm's log-file line: a running number per process, the level, the message. */
const LINE = /^\d+ (\w+) (.*)$/;
const PUBLISH_ARGV = /^argv "publish"/;
const NPM_VERSION = /^using npm@(\S+)$/;
const OIDC_REASON = /^oidc (.+)$/;
const ID_TOKEN = /^fetch GET \S*[?&]audience=npm%3A\S* (\d{3}) /;
const EXCHANGE = /^fetch POST (\d{3}) \S*\/-\/npm\/v1\/oidc\/token\/exchange\/package\/\S+/;
const GET = /^fetch GET (\d{3}) (\S+)/;
const PUT = /^fetch PUT (\d{3}) \S+/;
const EXIT = /^exit (-?\d+)$/;
const OIDC_SUCCESS = 'Successfully retrieved and set token';

/**
 * Masks whatever resembles a credential: npm tokens, JWTs (the GitHub id
 * token among them), `Bearer`/`Basic` values, `Authorization` values, any
 * `_authToken=`/`_auth=`/`_password=` assignment, and credentials in a URL.
 */
function redact(text) {
  return text
    .replace(/\S*_(?:authToken|auth|password)\s*=\s*\S*/gi, '[redacted]')
    .replace(/\b(Bearer|Basic)\s+\S+/gi, '$1 [redacted]')
    .replace(/(authorization["']?\s*[:=]\s*)(?!\[redacted\])\S+/gi, '$1[redacted]')
    .replace(/eyJ[A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]*)*/g, '[redacted]')
    .replace(/npm_[A-Za-z0-9]{16,}/g, '[redacted]')
    .replace(/\/\/[^/\s:@]+:[^/\s@]+@/g, '//[redacted]@');
}

/** `@scope/name` -> the stem npm gives its tarball, `scope-name`. */
function tarballStem(name) {
  return name.replace(/^@/, '').replace('/', '-');
}

/**
 * The package and version behind a tarball, read off a URL npm requested for
 * it: the URL's last segment is the package's escaped name exactly when that
 * name, in tarball form, is what the tarball's file name starts with.
 */
function packageOf(tarball, url) {
  let name;
  try {
    const segment = new URL(url).pathname.split('/').filter(Boolean).at(-1);
    name = decodeURIComponent(segment ?? '');
  } catch {
    return null;
  }
  const stem = `${tarballStem(name)}-`;
  if (name === '' || !tarball.startsWith(stem) || !tarball.endsWith('.tgz')) return null;
  const version = tarball.slice(stem.length, -'.tgz'.length);
  return /^\d+\.\d+\.\d+/.test(version) ? { name, version } : null;
}

/** What one npm publish log says. */
function readPublishLog(file, text) {
  const entries = text
    .split('\n')
    .map((line) => LINE.exec(line))
    .filter((match) => match !== null)
    .map((match) => ({ level: match[1], message: match[2] }));
  const argv = entries.filter((entry) => entry.level === 'verbose' && PUBLISH_ARGV.test(entry.message));
  if (argv.length === 0) return null;
  if (argv.length > 1) return { file, unreadable: true };

  const tarball = /"([^"]+\.tgz)"/.exec(argv[0].message)?.[1]?.split('/').at(-1) ?? null;
  let npm = null;
  let auth = 'token';
  let first = 'unknown';
  let exit = null;
  let pkg = null;
  const why = [];
  for (const { level, message } of entries) {
    let match;
    if (level === 'info' && npm === null && (match = NPM_VERSION.exec(message))) {
      npm = match[1];
    } else if ((level === 'verbose' || level === 'silly') && (match = OIDC_REASON.exec(message))) {
      if (match[1] === OIDC_SUCCESS) auth = 'oidc';
      why.push(`oidc ${match[1]}`);
    } else if (level === 'http' && (match = ID_TOKEN.exec(message))) {
      why.push(`id_token GET ${match[1]}`);
    } else if (level === 'http' && (match = EXCHANGE.exec(message))) {
      why.push(`exchange POST ${match[1]}`);
    } else if (level === 'http' && (match = PUT.exec(message))) {
      why.push(`PUT ${match[1]}`);
    } else if (level === 'http' && tarball !== null && (match = GET.exec(message))) {
      const found = packageOf(tarball, match[2]);
      if (found !== null) {
        pkg = found;
        // A retried lookup logs each answer; any 404 means no version exists.
        if (match[1] === '404') first = 'yes';
        else if (first !== 'yes' && /^[23]\d\d$/.test(match[1])) first = 'no';
      }
    } else if (level === 'verbose' && (match = EXIT.exec(message))) {
      exit = Number(match[1]);
    }
  }
  const label = pkg === null ? (tarball ?? file) : `${pkg.name}@${pkg.version}`;
  return { file, label, npm, auth, first, exit, why };
}

function formatLine(entry) {
  if (entry.unreadable) {
    return `${entry.file} auth=unknown: more than one npm process wrote this log file, so its lines cannot be told apart`;
  }
  const reasons = entry.why.some((reason) => reason.startsWith('oidc ') || reason.startsWith('exchange '))
    ? entry.why
    : [...entry.why, '[no oidc line: this npm has no trusted publishing, or it did not detect CI]'];
  return (
    `${entry.label} npm=${entry.npm ?? '?'} auth=${entry.auth} first-publish=${entry.first} ` +
    `exit=${entry.exit ?? '?'} | ${reasons.join('; ')}`
  );
}

function list(title, labels) {
  return `${title} (${labels.length})${labels.length === 0 ? '' : `: ${labels.join(', ')}`}`;
}

function formatSummary(entries) {
  const read = entries.filter((entry) => !entry.unreadable);
  const token = read.filter((entry) => entry.auth === 'token');
  return (
    `summary: ${read.filter((entry) => entry.auth === 'oidc').length} via OIDC, ${token.length} via token; ` +
    [
      list('first publishes, token expected', token.filter((entry) => entry.first === 'yes').map((e) => e.label)),
      list('token on an existing package', token.filter((entry) => entry.first !== 'yes').map((e) => e.label)),
      list('npm exited non-zero', read.filter((entry) => entry.exit !== 0).map((e) => e.label)),
      list('unreadable', entries.filter((entry) => entry.unreadable).map((e) => e.file)),
    ].join('; ')
  );
}

function report(directory) {
  const files = readdirSync(directory)
    .filter((file) => /-debug-\d+\.log$/.test(file))
    .sort();
  const entries = files
    .map((file) => readPublishLog(file, readFileSync(join(directory, file), 'utf8')))
    .filter((entry) => entry !== null);
  if (entries.length === 0) return [`no npm publish log in ${directory}`];
  return [...entries.map(formatLine), formatSummary(entries)].map(redact);
}

const directory = process.argv[2];
if (directory === undefined) {
  process.stderr.write('usage: node scripts/npm-publish-auth-report.mjs <npm logs-dir>\n');
  process.exit(2);
}
let lines;
try {
  lines = report(directory);
} catch (error) {
  process.stderr.write(redact(`npm-publish-auth-report: cannot read ${directory}: ${error.message}\n`));
  process.exit(1);
}
process.stdout.write(`${lines.join('\n')}\n`);
