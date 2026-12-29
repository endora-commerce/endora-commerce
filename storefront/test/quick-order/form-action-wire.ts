import { createRequire } from 'node:module';

/**
 * Issue #3729 — the bytes Next's client puts on the wire for a `<form action>` server action,
 * measured with the real encoders and never with the helper the page uses.
 *
 * Next's client calls React's `encodeReply` on the action's arguments, `[formData]` for a form
 * action; for a `FormData` argument React answers a new `FormData` (each field renamed `_1_<name>`,
 * plus the root `0` = `["$K1"]`), and `fetch` sends it as `multipart/form-data`. Node's `Response`
 * (undici) is the multipart encoder here; it normalises line breaks and escapes names as the HTML
 * standard's encoding algorithm does, and differs from a browser only in its boundary. The bytes are
 * therefore re-counted for a boundary of `boundaryLength` characters — the boundary appears once per
 * part and once in the closing delimiter.
 */
const { encodeReply } = createRequire(import.meta.url)('next/dist/compiled/react-server-dom-webpack/client.edge') as {
  encodeReply: (value: unknown) => Promise<string | FormData>;
};

/** Node's own `FormData`, which `Response` encodes — under jsdom the global one is jsdom's. */
async function nodeFormData(): Promise<FormData> {
  const sample = await new Response('a=1', { headers: { 'content-type': 'application/x-www-form-urlencoded' } }).formData();
  const NodeFormData = sample.constructor as new () => FormData;
  return new NodeFormData();
}

/** The fields of a form, as the browser's `FormData` holds them. */
export type FormFields = Iterable<readonly [string, string]>;

export async function formActionWireBytes(fields: FormFields | FormData, boundaryLength: number): Promise<number> {
  const source = new FormData();
  for (const [name, value] of fields as Iterable<readonly [string, FormDataEntryValue]>) {
    if (typeof value !== 'string') throw new Error('expected text fields: the import forms send no file part');
    source.append(name, value);
  }
  const body = await encodeReply([source]);
  if (typeof body === 'string') throw new Error('expected a multipart body for a FormData argument');
  const wire = await nodeFormData();
  let parts = 0;
  for (const [name, value] of body.entries()) {
    if (typeof value !== 'string') throw new Error('expected text fields only');
    wire.append(name, value);
    parts += 1;
  }
  const response = new Response(wire);
  const boundary = /boundary=(.+)$/.exec(response.headers.get('content-type') ?? '')?.[1];
  if (!boundary) throw new Error('expected a multipart boundary');
  const bytes = (await response.arrayBuffer()).byteLength;
  return bytes + (boundaryLength - boundary.length) * (parts + 1);
}

/** The entries `encodeReply` produces for these form fields — what the action's body is made of. */
export async function formActionWireFields(fields: FormFields): Promise<Array<[string, string]>> {
  const source = new FormData();
  for (const [name, value] of fields) source.append(name, value);
  const body = await encodeReply([source]);
  if (typeof body === 'string') throw new Error('expected a multipart body for a FormData argument');
  return [...body.entries()].map(([name, value]) => [name, String(value)]);
}
