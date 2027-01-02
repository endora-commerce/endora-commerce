// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AttachmentField } from '../../components/returns/AttachmentField';

/**
 * Issue #4010 — a file accepted before a refused attempt comes back with its name, under the field it
 * was attached to, and can be removed. The field posts each id with the file's name and type, so the
 * route can keep them; a kept file has the same remove button as a file attached just now.
 */

class FakeXhr {
  static sent: FakeXhr[] = [];
  upload: { onprogress?: unknown } = {};
  status = 0;
  responseText = '';
  onload?: () => void;
  open(): void {}
  send(): void {
    FakeXhr.sent.push(this);
  }
  answer(status: number, body: string): void {
    this.status = status;
    this.responseText = body;
    act(() => this.onload?.());
  }
}

const RECEIPT = '7c3d0e22-2222-4222-8222-222222222222';
const PHOTO = '7c3d0e22-3333-4333-8333-333333333333';
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  FakeXhr.sent = [];
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const posted = (): Array<[string, string]> =>
  [...new FormData(host.querySelector('form')!).entries()].filter((e): e is [string, string] => typeof e[1] === 'string');

describe('AttachmentField — the files it posts and keeps (#4010)', () => {
  it('posts a file uploaded now with its name and type', () => {
    act(() => root.render(<form><AttachmentField type="proof_of_purchase" locale="en-US" id="receipt" label="Receipt" /></form>));
    const input = host.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'receipt.pdf', { type: 'application/pdf' })] });
    Object.defineProperty(input, 'value', { configurable: true, writable: true, value: '' });
    act(() => void input.dispatchEvent(new Event('change', { bubbles: true })));
    FakeXhr.sent[0]!.answer(201, `{"data":{"uploadId":"${RECEIPT}"}}`);
    expect(posted()).toEqual([
      ['uploadId', RECEIPT],
      [`uploadName.${RECEIPT}`, 'receipt.pdf'],
      [`uploadType.${RECEIPT}`, 'proof_of_purchase'],
    ]);
  });

  it('shows a kept file by its name, posts it again with its name and type, and lets it be removed', () => {
    act(() =>
      root.render(
        <form>
          <AttachmentField type="photo" locale="en-US" id="photos" label="Photos" line={0} kept={[{ uploadId: PHOTO, filename: 'crack.jpg' }]} />
        </form>,
      ),
    );
    expect(host.textContent).toContain('crack.jpg');
    expect(posted()).toEqual([
      ['lines.0.keepUpload', PHOTO],
      [`lines.0.uploadName.${PHOTO}`, 'crack.jpg'],
      [`lines.0.uploadType.${PHOTO}`, 'photo'],
    ]);
    const remove = host.querySelector<HTMLButtonElement>('button[aria-label="Remove crack.jpg"]');
    expect(remove).not.toBeNull();
    act(() => remove!.click());
    expect(host.textContent).not.toContain('crack.jpg');
    expect(posted()).toEqual([]);
  });
});
