import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { readStages } from '../../helpers/dockerfile.js';

/**
 * What the admin's own nginx and the host nginx example put on every response.
 *
 * The admin is a static bundle behind `admin/nginx.conf`, so that file is the
 * only place its response headers can come from. The host nginx in
 * `deploy/nginx.example.conf` is where TLS ends, so it is the only one that can
 * tell a browser to keep using HTTPS.
 */

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (path: string): string => readFileSync(`${ROOT}${path}`, 'utf8');

const ADMIN_CONF = read('admin/nginx.conf');
const ADMIN_DOCKERFILE = read('admin/Dockerfile');
const ADMIN_INDEX = read('admin/index.html');
const HOST_CONF = read('deploy/nginx.example.conf');

/** Comments removed, so a commented-out directive is not a directive. */
function uncommented(conf: string): string {
  return conf
    .split('\n')
    .map((line) => line.replace(/#.*$/, ''))
    .join('\n');
}

/** The body of every top-level `<keyword> … {` block, brace-matched. */
function blocks(conf: string, keyword: RegExp): readonly string[] {
  const text = uncommented(conf);
  const found: string[] = [];
  for (const match of text.matchAll(keyword)) {
    let depth = 0;
    const start = match.index! + match[0].length - 1;
    for (let i = start; i < text.length; i += 1) {
      if (text[i] === '{') depth += 1;
      if (text[i] === '}') depth -= 1;
      if (depth === 0) {
        found.push(text.slice(start + 1, i));
        break;
      }
    }
  }
  return found;
}

const serverBlocks = (conf: string): readonly string[] => blocks(conf, /^server\s*\{/gm);
const locationBlocks = (server: string): readonly string[] => blocks(server, /^\s*location\b[^{]*\{/gm);

interface AddHeader {
  readonly name: string;
  readonly value: string;
  readonly always: boolean;
}

/** The `add_header` directives at this block's own level, nested blocks excluded. */
function ownHeaders(block: string): readonly AddHeader[] {
  let own = block;
  for (const nested of locationBlocks(block)) own = own.replace(nested, '');
  return [...own.matchAll(/^\s*add_header\s+(\S+)\s+("[^"]*"|\S+?)(\s+always)?\s*;/gm)].map((m) => ({
    name: m[1]!,
    value: m[2]!.replace(/^"|"$/g, ''),
    always: m[3] !== undefined,
  }));
}

function header(block: string, name: string): AddHeader | undefined {
  return ownHeaders(block).find((h) => h.name.toLowerCase() === name.toLowerCase());
}

/** A policy as directive -> sources. */
function policy(value: string): ReadonlyMap<string, readonly string[]> {
  return new Map(
    value
      .split(';')
      .map((part) => part.trim().split(/\s+/))
      .filter((parts) => parts[0] !== '')
      .map(([directive, ...sources]) => [directive!, sources] as const),
  );
}

describe('the admin bundle is served with a content policy it works under', () => {
  const [server, ...others] = serverBlocks(ADMIN_CONF);

  it('has one server block, and its response headers are declared there and nowhere else', () => {
    expect(server).toBeDefined();
    expect(others).toEqual([]);
    // nginx drops every server-level `add_header` in a location that declares one of its own.
    for (const location of locationBlocks(server!)) {
      expect(location, 'a location that adds a header loses the server block\'s headers').not.toMatch(/\badd_header\b/);
    }
  });

  it('refuses to be shown inside another site\'s frame', () => {
    const csp = policy(header(server!, 'Content-Security-Policy')!.value);
    expect(csp.get('frame-ancestors')).toEqual(["'none'"]);
    expect(header(server!, 'X-Frame-Options')).toEqual({ name: 'X-Frame-Options', value: 'DENY', always: true });
  });

  it('runs scripts from its own origin only, and loads no plugin or base URL from elsewhere', () => {
    const csp = policy(header(server!, 'Content-Security-Policy')!.value);
    expect(csp.get('default-src')).toEqual(["'self'"]);
    expect(csp.get('script-src')).toEqual(["'self'"]);
    expect(csp.get('base-uri')).toEqual(["'self'"]);
    expect(csp.get('object-src')).toEqual(["'none'"]);
  });

  it('admits what the screens use: inline styles, the API origin, files from storage, embeds and blob previews', () => {
    const csp = policy(header(server!, 'Content-Security-Policy')!.value);
    // Radix, Tailwind's runtime styles, ECharts and Puck set `style` attributes.
    expect(csp.get('style-src')).toEqual(expect.arrayContaining(["'self'", "'unsafe-inline'"]));
    // The bundle calls the API at the origin it was built against.
    expect(csp.get('connect-src')).toEqual(["'self'", '${ADMIN_API_ORIGIN}']);
    // Product images and asset previews come from the API or a configured bucket or CDN.
    expect(csp.get('img-src')).toEqual(expect.arrayContaining(["'self'", 'data:', 'blob:', 'https:', '${ADMIN_API_ORIGIN}']));
    // The page-builder canvas renders video and map embeds; PDF previews are `blob:` frames.
    expect(csp.get('frame-src')).toEqual(expect.arrayContaining(["'self'", 'blob:', 'https:']));
    expect(csp.get('worker-src')).toEqual(["'self'"]);
  });

  it('admits every host the entry document loads a stylesheet or font from, and has no inline script', () => {
    const csp = policy(header(server!, 'Content-Security-Policy')!.value);
    const scripts = [...ADMIN_INDEX.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scripts.length).toBeGreaterThan(0);
    for (const [, attributes, body] of scripts) {
      expect(attributes, 'an inline script would need a hash or a nonce').toMatch(/\bsrc=/);
      expect(body!.trim()).toBe('');
    }
    const links = [...ADMIN_INDEX.matchAll(/<link\b[^>]*>/g)].map(([tag]) => tag);
    for (const tag of links.filter((link) => /\brel="stylesheet"/.test(link))) {
      const origin = /\bhref="(https:\/\/[^"/]+)/.exec(tag)?.[1];
      if (origin) expect(csp.get('style-src')).toContain(origin);
    }
    if (ADMIN_INDEX.includes('fonts.googleapis.com')) {
      expect(csp.get('font-src')).toContain('https://fonts.gstatic.com');
    }
  });

  it('sends nosniff and a referrer policy on every response', () => {
    expect(header(server!, 'X-Content-Type-Options')).toEqual({ name: 'X-Content-Type-Options', value: 'nosniff', always: true });
    expect(header(server!, 'Referrer-Policy')).toEqual({
      name: 'Referrer-Policy',
      value: 'strict-origin-when-cross-origin',
      always: true,
    });
    expect(header(server!, 'Content-Security-Policy')!.always).toBe(true);
  });

  it('keeps the caching rules: hashed assets immutable, the entry document never cached', () => {
    const cache = header(server!, 'Cache-Control');
    expect(cache?.value).toBe('$admin_cache_control');
    const map = blocks(ADMIN_CONF, /^map\s+\$uri\s+\$admin_cache_control\s*\{/gm)[0];
    expect(map).toMatch(/~\^\/assets\/\s+"public, immutable";/);
    expect(map).toMatch(/\/index\.html\s+"no-cache";/);
  });

  it('sends no Strict-Transport-Security: it serves plain HTTP behind the host nginx', () => {
    expect(header(server!, 'Strict-Transport-Security')).toBeUndefined();
  });
});

describe('the admin image fills in the API origin the bundle was built against', () => {
  const stages = readStages(ADMIN_DOCKERFILE);
  const build = stages.find((stage) => stage.name === 'build')!;
  const run = stages.at(-1)!;

  it('renders the configuration in the build stage, from the same argument the bundle reads', () => {
    const render = build.instructions.find(
      (instruction) => instruction.keyword === 'RUN' && instruction.rest.includes('admin/nginx.conf'),
    );
    expect(render, 'no build step renders admin/nginx.conf').toBeDefined();
    expect(render!.rest).toContain('VITE_API_BASE_URL');
    expect(render!.rest).toContain('${ADMIN_API_ORIGIN}');
    // The bundle's own fallback, so an image built without the argument still reaches its API.
    expect(render!.rest).toContain('http://localhost:3001');
  });

  it('serves the rendered file, not the one with the placeholder in it', () => {
    const copies = run.instructions.filter((instruction) => instruction.keyword === 'COPY');
    expect(copies.some((copy) => /admin\/nginx\.conf/.test(copy.rest))).toBe(false);
    expect(copies.some((copy) => copy.rest.startsWith('--from=build') && copy.rest.endsWith('/etc/nginx/conf.d/default.conf'))).toBe(
      true,
    );
  });
});

describe('the host nginx example tells browsers to keep to HTTPS, and only over HTTPS', () => {
  it('derives the Strict-Transport-Security value from the connection, empty on plain HTTP', () => {
    const map = blocks(HOST_CONF, /^map\s+\$https\s+\$strict_transport_security\s*\{/gm)[0];
    expect(map, 'no map from $https').toBeDefined();
    expect(map).toMatch(/\bon\s+"max-age=31536000";/);
    expect(map).toMatch(/\bdefault\s+"";/);
    // Subdomains and the preload list are an operator's decision, not an example's.
    expect(map).not.toMatch(/includeSubDomains|preload/);
  });

  it('every server block sends it', () => {
    const servers = serverBlocks(HOST_CONF);
    expect(servers.length).toBe(3);
    for (const server of servers) {
      expect(header(server, 'Strict-Transport-Security')).toEqual({
        name: 'Strict-Transport-Security',
        value: '$strict_transport_security',
        always: true,
      });
      for (const location of locationBlocks(server)) expect(location).not.toMatch(/\badd_header\b/);
    }
  });
});
