import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AssetByteFetcher, IMAGE_FALLBACK_BYTES } from './asset-byte-fetcher.js';

/**
 * The comparison PDF embeds the image bytes at the URLs the catalogue answers. Those are
 * http(s) URLs; a URL naming the server's own file system is never read.
 */
describe('AssetByteFetcher — what it reads', () => {
  const content = Buffer.from('not the fallback image');
  let dir: string;
  let file: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'asset-byte-fetcher-'));
    file = join(dir, 'image.png');
    await writeFile(file, content);
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('answers the fallback image for a file:// URL', async () => {
    expect(await new AssetByteFetcher().fetch(pathToFileURL(file).href)).toEqual(IMAGE_FALLBACK_BYTES);
  });

  it('answers the fallback image for an absolute path', async () => {
    expect(await new AssetByteFetcher().fetch(file)).toEqual(IMAGE_FALLBACK_BYTES);
  });

  it('answers the fallback image for a relative path', async () => {
    const path = `./${relative(process.cwd(), file)}`;
    expect(await new AssetByteFetcher().fetch(path)).toEqual(IMAGE_FALLBACK_BYTES);
  });
});
