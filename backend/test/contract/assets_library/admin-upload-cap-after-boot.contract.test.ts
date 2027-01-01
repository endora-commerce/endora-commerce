import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Asset } from '../../helpers/package-entities.js';
import {
  multipartBody,
  overrideAssetSetting,
  useTemporaryAssetStore,
} from '../../helpers/crm-attachment-upload.js';
import {
  ADMIN,
  forgetAssets,
  pdfBytes,
  replaceAsset,
  runName,
  uploadAsset,
  type AssetBody,
} from '../../helpers/asset-replace-fixtures.js';

/**
 * Issue #2515 — `assets.max_file_size_mb` changed after the backend booted.
 *
 * The backend boots with a 1 MB cap. The admin upload and replace routes then
 * answer by the cap as it is when the request arrives:
 *   - raised to 10 MB, or switched to "no cap" (0), a 3 MB file is stored
 *     whole — every byte that was sent, never the first megabyte of it;
 *   - left at 1 MB, the same file answers `413 ASSET_UPLOAD_TOO_LARGE` and
 *     stores nothing: no asset row, no object in the store, and a replaced
 *     asset keeps its file and its content version.
 */

const MIB = 1024 * 1024;
const BOOT_CAP_MB = 1;

interface ErrorBody {
  error: { code: string };
}

/** A 3 MB PDF whose last bytes differ from its first megabyte's. */
function threeMegabytePdf(marker: string): Buffer {
  const head = pdfBytes(marker);
  const tail = Buffer.from(`\n% end of ${marker}\n%%EOF\n`);
  return Buffer.concat([head, Buffer.alloc(3 * MIB - head.length - tail.length, 0x20), tail]);
}

/** Every file under `dir`, relative to it, sorted. */
async function storedFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(dir.length + 1))
    .sort();
}

describe('admin upload and replace after the size cap changed without a restart (issue #2515)', () => {
  let h: BackendServerHandle;
  let store: Awaited<ReturnType<typeof useTemporaryAssetStore>>;
  const created: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer({ bootSettings: { 'assets.max_file_size_mb': BOOT_CAP_MB } });
    store = await useTemporaryAssetStore(h);
  }, 120_000);

  afterAll(async () => {
    await forgetAssets(h, created);
    await store.undo();
    await teardownBackendServer(h);
  });

  async function withLiveCap(capMb: number, run: () => Promise<void>): Promise<void> {
    // `restore` writes back the value the backend booted with.
    const restore = await overrideAssetSetting(h, 'assets.max_file_size_mb', capMb);
    try {
      await run();
    } finally {
      await restore();
    }
  }

  async function postUpload(filename: string, value: Buffer) {
    const { body, contentType } = multipartBody([
      { name: 'file', filename, mime: 'application/pdf', value },
    ]);
    return h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/assets',
      headers: { 'content-type': contentType },
      cookies: ADMIN,
      payload: body,
    });
  }

  async function storedBytesOf(assetId: string): Promise<Buffer> {
    const row = await h.em().findOneOrFail(Asset, { id: assetId });
    return readFile(join(store.baseDir, row.storageLocator));
  }

  async function seedAsset(): Promise<{ asset: AssetBody; bytes: Buffer }> {
    const bytes = pdfBytes(`original-${runName()}`);
    const asset = await uploadAsset(h, { filename: `${runName()}.pdf`, mime: 'application/pdf', value: bytes });
    created.push(asset.id);
    return { asset, bytes };
  }

  async function assetRowsNamed(filename: string): Promise<number> {
    return h.em().count(Asset, { filename });
  }

  for (const [label, liveCapMb] of [
    ['raised to 10 MB', 10],
    ['switched to no cap', 0],
  ] as const) {
    describe(`cap ${label}`, () => {
      it('the upload route stores every byte of a 3 MB file', async () => {
        await withLiveCap(liveCapMb, async () => {
          const before = await storedFiles(store.baseDir);
          const filename = `${runName()}.pdf`;
          const sent = threeMegabytePdf(runName());
          const res = await postUpload(filename, sent);
          const rows = await h.em().find(Asset, { filename });
          for (const row of rows) created.push(row.id);

          // Whatever the answer, no row stands for fewer bytes than were sent.
          for (const row of rows) {
            const stored = await storedBytesOf(row.id);
            expect(stored.length, `asset ${row.id} stores ${stored.length} bytes`).toBe(sent.length);
          }
          if (res.statusCode !== 201) {
            expect(await storedFiles(store.baseDir), 'a refused upload stores nothing').toEqual(before);
          }
          expect(res.statusCode, res.body).toBe(201);
          const asset = (res.json() as { data: AssetBody }).data;
          expect(asset.sizeBytes).toBe(sent.length);
          expect((await storedBytesOf(asset.id)).equals(sent)).toBe(true);
        });
      });

      it('the replace route puts every byte of a 3 MB file in place of the asset\'s file', async () => {
        const { asset, bytes } = await seedAsset();
        await withLiveCap(liveCapMb, async () => {
          const sent = threeMegabytePdf(runName());
          const res = await replaceAsset(h, asset.id, {
            filename: `${runName()}.pdf`,
            mime: 'application/pdf',
            value: sent,
          });

          // Whatever the answer, the asset holds its old file or every byte of the new one.
          const stored = await storedBytesOf(asset.id);
          expect(
            stored.equals(bytes) || stored.equals(sent),
            `the asset's file holds ${stored.length} bytes`,
          ).toBe(true);
          expect(res.statusCode, res.body).toBe(200);
          expect((res.json() as { data: AssetBody }).data.sizeBytes).toBe(sent.length);
          expect(stored.equals(sent)).toBe(true);
        });
      });
    });
  }

  describe('cap left at the value read at boot', () => {
    it('the upload route answers 413 for a 3 MB file and stores nothing', async () => {
      const before = await storedFiles(store.baseDir);
      const filename = `${runName()}.pdf`;
      const res = await postUpload(filename, threeMegabytePdf(runName()));
      if (res.statusCode === 201) created.push((res.json() as { data: AssetBody }).data.id);
      for (const row of await h.em().find(Asset, { filename })) created.push(row.id);

      expect(await assetRowsNamed(filename)).toBe(0);
      expect(await storedFiles(store.baseDir)).toEqual(before);
      expect(res.statusCode, res.body).toBe(413);
      expect((res.json() as ErrorBody).error.code).toBe('ASSET_UPLOAD_TOO_LARGE');
    });

    it('the replace route answers 413 for a 3 MB file and leaves the asset\'s file as it was', async () => {
      const { asset, bytes } = await seedAsset();
      const before = await storedFiles(store.baseDir);

      const res = await replaceAsset(h, asset.id, {
        filename: `${runName()}.pdf`,
        mime: 'application/pdf',
        value: threeMegabytePdf(runName()),
      });

      const stored = await storedBytesOf(asset.id);
      expect(stored.equals(bytes), `the asset's file holds ${stored.length} bytes`).toBe(true);
      const row = await h.em().findOneOrFail(Asset, { id: asset.id });
      expect(row.contentVersion).toBe(asset.contentVersion);
      expect(await storedFiles(store.baseDir)).toEqual(before);
      expect(res.statusCode, res.body).toBe(413);
      expect((res.json() as ErrorBody).error.code).toBe('ASSET_UPLOAD_TOO_LARGE');
    });
  });
});
