/**
 * The `local-registry` acceptance mode's stand-in registry
 * (`specs/080-f4-real-scope/rulings.md` D-271 clause 4).
 *
 * The mode itself packs every publishable package, runs `npx` and boots an
 * instance, so it is a script and not a test. What is proven here is the part
 * a later reader would otherwise have to take on trust: that the packument is
 * the minimal shape the ruling names, that a tarball is served byte for byte
 * under the integrity the packument states, that every other name is forwarded
 * rather than answered, and that nothing can be written to it.
 */
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

import {
  blamesRegistry,
  packedManifest,
  packumentFor,
  startLocalRegistry,
  tarballFrom,
  type LocalRegistry,
} from '../../../scripts/acceptance/local-registry.js';

/** A gzipped ustar archive holding the given files — the shape `npm pack` writes. */
function tgz(files: Readonly<Record<string, string>>): Buffer {
  const blocks: Buffer[] = [];
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text, 'utf8');
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, 'utf8');
    header.write('0000644\0', 100, 8, 'utf8');
    header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'utf8');
    header.write('0', 156, 1, 'utf8');
    header.write('ustar\0', 257, 6, 'utf8');
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

function packed(name: string, version: string, extra: Record<string, unknown> = {}): Buffer {
  return tgz({
    'package/README.md': 'readme\n',
    'package/package.json': JSON.stringify({ name, version, ...extra }),
  });
}

const running: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  while (running.length > 0) await running.pop()!.close();
});

/** A fake upstream that answers every path with its own name, so forwarding is visible. */
async function fakeUpstream(): Promise<{ url: string; paths: string[] }> {
  const paths: string[] = [];
  const server: Server = createServer((request, response) => {
    paths.push(request.url ?? '');
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ upstream: request.url }));
  });
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  running.push({
    close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
  });
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, paths };
}

async function registry(tarballs: Parameters<typeof startLocalRegistry>[0]['tarballs'], upstream: string): Promise<LocalRegistry> {
  const started = await startLocalRegistry({ tarballs, upstream });
  running.push(started);
  return started;
}

describe('the packed manifest', () => {
  it('is read out of the tarball, which is where `pnpm pack` rewrote the workspace ranges', () => {
    const bytes = packed('@endora-commerce/cli', '0.14.0', { dependencies: { a: '1.0.0' } });
    expect(packedManifest(bytes)).toEqual({
      name: '@endora-commerce/cli',
      version: '0.14.0',
      dependencies: { a: '1.0.0' },
    });
    expect(() => packedManifest(tgz({ 'package/index.js': '' }))).toThrow(/package\/package\.json/);
  });
});

describe('the packument', () => {
  it('is the minimal shape: name, dist-tags.latest, and each version with its dist', () => {
    const bytes = packed('create-endora-commerce', '0.0.0');
    const packument = packumentFor([tarballFrom('/x/create-endora-commerce-0.0.0.tgz', bytes)], 'http://r');
    expect(Object.keys(packument).sort()).toEqual(['dist-tags', 'name', 'versions']);
    expect(packument['dist-tags']).toEqual({ latest: '0.0.0' });
    const version = (packument['versions'] as Record<string, Record<string, unknown>>)['0.0.0']!;
    expect(version['name']).toBe('create-endora-commerce');
    expect(version['dist']).toEqual({
      tarball: 'http://r/-/tarballs/create-endora-commerce-0.0.0.tgz',
      integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
      shasum: createHash('sha1').update(bytes).digest('hex'),
    });
  });
});

describe('a registry that failed a command', () => {
  it('is told from a command that failed on its own', () => {
    for (const output of [
      ' ERR_PNPM_FETCH_503  GET http://127.0.0.1:1/react: Service Unavailable - 503',
      ' ERR_PNPM_META_FETCH_FAIL  GET http://127.0.0.1:1/react: request failed',
      'npm error code E502',
      'npm error code ECONNRESET',
      'the registry did not answer which libraries @endora-commerce/mod-pwa@1.0.0 needs',
    ]) {
      expect(blamesRegistry(output), output).toBe(true);
    }
    for (const output of [
      ' ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with "frozen-lockfile"',
      ' ERR_PNPM_FETCH_404  GET http://127.0.0.1:1/@endora-commerce%2fmod-x: Not Found - 404',
      "SyntaxError: Named export 'sendNotification' not found.",
      'npm error code ELIFECYCLE',
    ]) {
      expect(blamesRegistry(output), output).toBe(false);
    }
  });
});

describe('the server', () => {
  it('serves a local packument by scoped name, in either spelling, and the tarball byte for byte', async () => {
    const upstream = await fakeUpstream();
    const bytes = packed('@endora-commerce/platform', '1.2.3');
    const local = await registry([tarballFrom('/x/endora-commerce-platform-1.2.3.tgz', bytes)], upstream.url);
    for (const path of ['/@endora-commerce%2fplatform', '/@endora-commerce/platform']) {
      const reply = await fetch(`${local.url}${path}`);
      expect(reply.status).toBe(200);
      const packument = (await reply.json()) as { versions: Record<string, { dist: { tarball: string } }> };
      const tarball = await fetch(packument.versions['1.2.3']!.dist.tarball);
      expect(Buffer.from(await tarball.arrayBuffer()).equals(bytes)).toBe(true);
    }
    expect(local.served).toEqual(['@endora-commerce/platform']);
    expect(upstream.paths).toEqual([]);
  });

  it('serves the published versions beside the packed one on request, with the packed as `latest`', async () => {
    const upstream = createServer((request, response) => {
      const known = request.url === '/@endora-commerce%2fplatform';
      const down = request.url === '/@endora-commerce%2fcli';
      response.writeHead(known ? 200 : down ? 503 : 404, { 'content-type': 'application/json' });
      response.end(known ? JSON.stringify({ 'dist-tags': { latest: '1.2.2' }, versions: { '1.2.2': { from: 'npm' } } }) : '{}');
    });
    await new Promise<void>((done) => upstream.listen(0, '127.0.0.1', done));
    running.push({ close: () => new Promise<void>((done) => upstream.close(() => done())) });
    const names = ['platform', 'new-in-this-release', 'cli'];
    const local = await startLocalRegistry({
      tarballs: names.map((name) => tarballFrom(`/x/${name}.tgz`, packed(`@endora-commerce/${name}`, '1.2.3'))),
      upstream: `http://127.0.0.1:${String((upstream.address() as AddressInfo).port)}`,
      withPublished: true,
    });
    running.push(local);
    const packument = async (name: string) =>
      (await (await fetch(`${local.url}/@endora-commerce%2f${name}`)).json()) as {
        'dist-tags': { latest: string };
        versions: Record<string, unknown>;
      };
    const platform = await packument('platform');
    expect(platform['dist-tags']).toEqual({ latest: '1.2.3' });
    expect(Object.keys(platform.versions)).toEqual(['1.2.2', '1.2.3']);
    expect(Object.keys((await packument('new-in-this-release')).versions)).toEqual(['1.2.3']);
    // An upstream that fails must not read as "never published".
    expect(local.upstreamFailures()).toBe(0);
    expect((await fetch(`${local.url}/@endora-commerce%2fcli`)).status).toBeGreaterThanOrEqual(500);
    expect(local.upstreamFailures()).toBe(1);
  });

  it('forwards every other name upstream, and counts it', async () => {
    const upstream = await fakeUpstream();
    const local = await registry([], upstream.url);
    const reply = await fetch(`${local.url}/fastify`);
    expect(await reply.json()).toEqual({ upstream: '/fastify' });
    expect(upstream.paths).toEqual(['/fastify']);
    expect(local.forwarded()).toBe(1);
  });

  it('survives an upstream that drops a body half-way: that request fails, the registry does not', async () => {
    // Measured: npmjs reset one stream in the middle of a tarball
    // (`NGHTTP2_PROTOCOL_ERROR`). The body was piped with no error handler, so
    // the reset was an unhandled `error` event and took down the process — the
    // registry, and the forty-minute run it was serving.
    let calls = 0;
    const flaky: Server = createServer((request, response) => {
      calls += 1;
      if (calls === 1) {
        response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': '1000' });
        response.write('half');
        setTimeout(() => response.destroy(), 20);
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ upstream: request.url }));
    });
    await new Promise<void>((resolveListen) => flaky.listen(0, '127.0.0.1', resolveListen));
    running.push({ close: () => new Promise<void>((resolveClose) => flaky.close(() => resolveClose())) });
    const local = await registry([], `http://127.0.0.1:${String((flaky.address() as AddressInfo).port)}`);

    // The client sees a broken download, which is what it retries.
    await expect(fetch(`${local.url}/broken`).then((reply) => reply.arrayBuffer())).rejects.toThrow();
    expect(local.upstreamFailures()).toBe(1);
    // And the registry is still there for the retry.
    const again = await fetch(`${local.url}/fastify`);
    expect(await again.json()).toEqual({ upstream: '/fastify' });
  });

  it('refuses every write', async () => {
    const upstream = await fakeUpstream();
    const local = await registry([], upstream.url);
    const reply = await fetch(`${local.url}/@endora-commerce%2fplatform`, { method: 'PUT', body: '{}' });
    expect(reply.status).toBe(405);
    expect(upstream.paths).toEqual([]);
  });
});

/**
 * An upstream that breaks off in the middle of a body. npmjs does it — an
 * HTTP/2 stream reset under load — and the forwarded stream then emits `error`
 * with nobody listening, which is an uncaught exception: it took the whole
 * acceptance run down, past its `finally`, and left its containers running.
 */
describe('an upstream that breaks off mid-body', () => {
  it('fails that one response, and the registry keeps answering', async () => {
    const upstream: Server = createServer((request, response) => {
      if (request.url === '/breaks') {
        response.writeHead(200, { 'content-type': 'application/json', 'content-length': '1000' });
        response.write('{"partial":');
        setTimeout(() => response.destroy(), 20);
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    });
    await new Promise<void>((done) => upstream.listen(0, '127.0.0.1', done));
    running.push({ close: () => new Promise<void>((done) => upstream.close(() => done())) });
    const registry: LocalRegistry = await startLocalRegistry({
      tarballs: [],
      upstream: `http://127.0.0.1:${String((upstream.address() as AddressInfo).port)}`,
    });
    running.push(registry);

    const uncaught: unknown[] = [];
    const onUncaught = (error: unknown): void => void uncaught.push(error);
    process.on('uncaughtException', onUncaught);
    try {
      const broken = await fetch(`${registry.url}/breaks`).then(
        (response) => response.text().then(() => 'read to the end', () => 'broke off'),
        () => 'broke off',
      );
      expect(broken).toBe('broke off');
      await new Promise((done) => setTimeout(done, 50));
      expect(uncaught).toEqual([]);
      // …and the next request is answered: the process is still there.
      expect(await (await fetch(`${registry.url}/still-here`)).text()).toBe('{"ok":true}');
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });
});
