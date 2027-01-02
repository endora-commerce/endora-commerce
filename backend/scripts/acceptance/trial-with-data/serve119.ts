// Serves packed 0.119.0 tarballs from the given directory; it sat one level up, beside `local-registry.ts`.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startLocalRegistry, tarballFrom } from '../local-registry.js';
const dir = process.argv[2]!;
const tarballs = readdirSync(dir).filter((n) => n.endsWith('.tgz')).map((n) => tarballFrom(join(dir, n), readFileSync(join(dir, n))));
const r = await startLocalRegistry({ tarballs, upstream: 'https://registry.npmjs.org', withPublished: true });
writeFileSync(join(dir, 'url'), r.url); console.log(r.url, tarballs.length);
await new Promise(() => {});
