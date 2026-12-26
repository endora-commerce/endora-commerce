// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AttachmentField } from '../../components/returns/AttachmentField';

/** Issue #3360 — an upload that failed is not a file of the wrong type, and can be sent again. */

class FakeXhr {
  static sent: FakeXhr[] = [];
  upload: { onprogress?: unknown } = {};
  status = 0;
  responseText = '';
  onload?: () => void;
  onerror?: () => void;
  body?: FormData;
  open(): void {}
  send(body: FormData): void {
    this.body = body;
    FakeXhr.sent.push(this);
  }
  answer(status: number, body: string): void {
    this.status = status;
    this.responseText = body;
    act(() => this.onload?.());
  }
}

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

function choose(locale: string): FakeXhr {
  act(() => root.render(<form><AttachmentField type="photo" locale={locale} id="photos" label="Photos" /></form>));
  const input = host.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'p.png', { type: 'image/png' })] });
  Object.defineProperty(input, 'value', { configurable: true, writable: true, value: '' });
  act(() => void input.dispatchEvent(new Event('change', { bubbles: true })));
  return FakeXhr.sent.at(-1)!;
}
const retryButton = (name: string): HTMLButtonElement | null => host.querySelector(`button[aria-label="${name}"]`);

describe('AttachmentField, an upload that fails', () => {
  it.each([
    ['a server error', 500, '{"error":{"code":"INTERNAL_ERROR"}}'],
    ['an ended session', 401, '{"error":{"code":"RETURN_GUEST_SESSION_REQUIRED"}}'],
    ['a reason that says nothing about the file', 400, '{"error":{"reason":"something_else"}}'],
    ['an answer that is not JSON', 502, '<html>'],
  ])('says the file was not uploaded after %s', (_name, status, body) => {
    choose('en-US').answer(status, body);
    expect(host.textContent).toContain('p.png was not uploaded.');
    expect(host.textContent).not.toContain('isn’t a JPEG');
    expect(host.textContent).toContain('0 of 10 files');
  });

  it('sends the same file again on "Try again", and keeps its id', () => {
    choose('en-US').answer(500, '{}');
    act(() => retryButton('Try again: p.png')!.click());
    const again = FakeXhr.sent[1]!;
    expect((again.body!.get('file') as File).name).toBe('p.png');
    expect(host.textContent).not.toContain('was not uploaded');
    again.answer(201, '{"data":{"uploadId":"u-1"}}');
    expect(host.querySelector<HTMLInputElement>('input[name=uploadId]')?.value).toBe('u-1');
    expect(retryButton('Try again: p.png')).toBeNull();
  });

  it('says it in Polish', () => {
    choose('pl-PL').answer(500, '{}');
    expect(host.textContent).toContain('Nie udało się wysłać pliku p.png.');
    expect(retryButton('Spróbuj ponownie: p.png')).not.toBeNull();
  });

  it('still names a file the server refuses, without offering to send it again', () => {
    choose('en-US').answer(422, '{"error":{"reason":"type_not_accepted"}}');
    expect(host.textContent).toContain('p.png isn’t a JPEG, PNG, WebP or PDF file.');
    expect(retryButton('Try again: p.png')).toBeNull();
  });
});
