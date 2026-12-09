import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  QUICK_ORDER_IMPORT_MAX_COLUMNS,
  QUICK_ORDER_IMPORT_MAX_EXPANDED_BYTES,
  QUICK_ORDER_IMPORT_MAX_FILE_BYTES,
} from '@endora-commerce/contracts';
import { parseImportRequest } from './import-from-request.js';
import { parseXlsxRows } from './excel-importer.js';
import { QUICK_ORDER_IMPORT_ROWS_CEILING } from './import-pipeline.js';

/**
 * The quick-order file import refuses a file it would not finish reading: a file over the byte
 * limit, a workbook whose parts expand past the expanded-size limit, or a sheet with more rows
 * than the import ceiling. Each is refused before the workbook is parsed, with one code and a
 * `details.code` naming the limit.
 */

// ---- a hand-built workbook --------------------------------------------------------------------

interface ZipPart {
  readonly name: string;
  readonly content: Buffer;
  /** The uncompressed size the archive states, when it should not be the real one. */
  readonly statedSize?: number;
}

/** A ZIP archive of deflated parts — just enough of the format for a workbook. */
function zip(parts: readonly ZipPart[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    const name = Buffer.from(part.name, 'utf8');
    const data = deflateRawSync(part.content);
    const size = part.statedSize ?? part.content.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

const cell = (ref: string, text: string): string => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
const row = (n: number, cells: string[]): string => `<row r="${n}">${cells.join('')}</row>`;

/** A one-sheet workbook whose sheet XML is `sheetData`, optionally padded and with a stated size. */
function workbook(sheetData: string, options: { padding?: number; statedSheetSize?: number } = {}): Buffer {
  const sheet = Buffer.from(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${MAIN}"><sheetData>${sheetData}</sheetData>${' '.repeat(options.padding ?? 0)}</worksheet>`,
  );
  return zip([
    {
      name: '[Content_Types].xml',
      content: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
          '</Types>',
      ),
    },
    {
      name: '_rels/.rels',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      ),
    },
    {
      name: 'xl/workbook.xml',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      ),
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      content: sheet,
      ...(options.statedSheetSize !== undefined ? { statedSize: options.statedSheetSize } : {}),
    },
  ]);
}

const HEADER = row(1, [cell('A1', 'sku'), cell('B1', 'quantity')]);
const dataRows = (count: number): string =>
  Array.from({ length: count }, (_, i) => row(i + 2, [cell(`A${i + 2}`, `SKU-${i}`), cell(`B${i + 2}`, '1')])).join('');

const asUpload = (filename: string, bytes: Buffer) => ({ file: { filename, contentBase64: bytes.toString('base64') } });

// ---- the limits -------------------------------------------------------------------------------

describe('quick-order file import — the limits', () => {
  it('reads a hand-built workbook within every limit', async () => {
    const out = await parseXlsxRows(workbook(HEADER + dataRows(2)));
    expect(out.headerOk).toBe(true);
    expect(out.rows.map((r) => r.sku)).toEqual(['SKU-0', 'SKU-1']);
  });

  it('refuses an uploaded file over the byte limit, whatever its kind', async () => {
    const big = Buffer.alloc(QUICK_ORDER_IMPORT_MAX_FILE_BYTES + 1, 0x61);
    for (const filename of ['list.xlsx', 'list.csv']) {
      await expect(parseImportRequest(asUpload(filename, big))).rejects.toMatchObject({
        statusCode: 413,
        code: 'QUICK_ORDER_IMPORT_TOO_LARGE',
        details: { code: 'file_bytes' },
      });
    }
  });

  it('refuses a workbook whose sheet holds more rows than the import ceiling', async () => {
    const file = workbook(HEADER + dataRows(QUICK_ORDER_IMPORT_ROWS_CEILING + 1));
    expect(file.length).toBeLessThan(QUICK_ORDER_IMPORT_MAX_FILE_BYTES);
    await expect(parseImportRequest(asUpload('list.xlsx', file))).rejects.toMatchObject({
      statusCode: 413,
      code: 'QUICK_ORDER_IMPORT_TOO_LARGE',
      details: { code: 'rows', maxRows: QUICK_ORDER_IMPORT_ROWS_CEILING },
    });
  });

  it('reads a sheet of exactly the ceiling', async () => {
    const out = await parseXlsxRows(workbook(HEADER + dataRows(QUICK_ORDER_IMPORT_ROWS_CEILING)));
    expect(out.rows).toHaveLength(QUICK_ORDER_IMPORT_ROWS_CEILING);
  });

  it('refuses a small file whose parts expand past the limit', async () => {
    const file = workbook(HEADER + dataRows(1), { padding: QUICK_ORDER_IMPORT_MAX_EXPANDED_BYTES });
    expect(file.length).toBeLessThan(QUICK_ORDER_IMPORT_MAX_FILE_BYTES);
    await expect(parseXlsxRows(file)).rejects.toMatchObject({
      statusCode: 413,
      code: 'QUICK_ORDER_IMPORT_TOO_LARGE',
      details: { code: 'expanded_bytes' },
    });
  });

  it('refuses it when the archive understates the expanded size', async () => {
    const file = workbook(HEADER + dataRows(1), { padding: QUICK_ORDER_IMPORT_MAX_EXPANDED_BYTES, statedSheetSize: 100 });
    await expect(parseXlsxRows(file)).rejects.toMatchObject({
      code: 'QUICK_ORDER_IMPORT_TOO_LARGE',
      details: { code: 'expanded_bytes' },
    });
  });

  it('reads no further than the column limit on a row with a far-right cell', async () => {
    const out = await parseXlsxRows(workbook(HEADER + row(2, [cell('A2', 'SKU-0'), cell('B2', '1'), cell('XFD2', 'x')])));
    expect(out.rows[0]).toMatchObject({ sku: 'SKU-0', quantityRaw: '1' });
    expect(out.rows[0]!.raw.split(',').length).toBeLessThanOrEqual(QUICK_ORDER_IMPORT_MAX_COLUMNS);
  });
});
