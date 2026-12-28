import { describe, expect, it } from 'vitest';
import { GaxiosError } from '@google-cloud/storage';
import { BackendUnavailableError, isObjectNotFound } from './errors.js';

// `isObjectNotFound` against the errors `@google-cloud/storage` 9 actually
// produces. Since 9.0 its transport is gaxios and its errors are `GaxiosError`s:
// the HTTP status sits on `.status` and `.response.status`, and `.code` holds a
// number only once the library's own transport has copied the status onto it.
// The class is the one the client library re-exports from the gaxios it
// resolves, so the shape under test is the real one, not a guess at it.
// `gcs-retry.test.ts` drives the real client against a local server.

const OBJECT_URL = 'https://storage.googleapis.com/storage/v1/b/media-bucket/o/aa%2Fbb%2Fx.pdf';

function httpError(status: number, statusText: string): GaxiosError {
  const config = { url: new URL(OBJECT_URL), method: 'DELETE' as const, headers: new Headers() };
  return new GaxiosError(`Request failed with status ${status}`, config, {
    status,
    statusText,
    headers: new Headers(),
    config,
    data: undefined,
  } as unknown as ConstructorParameters<typeof GaxiosError>[2]);
}

function networkError(code: string): GaxiosError {
  const config = { url: new URL(OBJECT_URL), method: 'GET' as const, headers: new Headers() };
  const cause = Object.assign(new Error(`connect ${code}`), { code });
  return new GaxiosError(`request to ${OBJECT_URL} failed`, config, undefined, cause);
}

describe('isObjectNotFound — @google-cloud/storage 9 (GaxiosError)', () => {
  it('builds the real class: status on .status and .response.status, no numeric .code', () => {
    const err = httpError(404, 'Not Found');
    expect(err.status).toBe(404);
    expect(err.response?.status).toBe(404);
    expect(err.code).toBeUndefined();
  });

  it('is true for a GaxiosError with status 404, bare and as a cause', () => {
    const err = httpError(404, 'Not Found');
    expect(isObjectNotFound(err)).toBe(true);
    expect(isObjectNotFound(new BackendUnavailableError('x', err))).toBe(true);
  });

  it('is true for an error carrying only response.status 404', () => {
    const err = httpError(404, 'Not Found');
    delete err.status;
    expect(err.response?.status).toBe(404);
    expect(isObjectNotFound(err)).toBe(true);
    expect(isObjectNotFound(new BackendUnavailableError('x', err))).toBe(true);
  });

  it('is true for the error as the storage transport rejects it (code copied from the status)', () => {
    const err = httpError(404, 'Not Found');
    err.code = err.response!.status;
    expect(isObjectNotFound(new BackendUnavailableError('x', err))).toBe(true);
  });

  it.each([
    [403, 'Forbidden'],
    [412, 'Precondition Failed'],
    [500, 'Internal Server Error'],
  ])('is false for a GaxiosError with status %i', (status, statusText) => {
    const err = httpError(status, statusText);
    expect(isObjectNotFound(err)).toBe(false);
    expect(isObjectNotFound(new BackendUnavailableError('x', err))).toBe(false);
    err.code = status;
    expect(isObjectNotFound(new BackendUnavailableError('x', err))).toBe(false);
  });

  it.each(['ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT'])('is false for a network failure (%s)', (code) => {
    const err = networkError(code);
    expect(err.code).toBe(code);
    expect(err.response).toBeUndefined();
    expect(isObjectNotFound(err)).toBe(false);
    expect(isObjectNotFound(new BackendUnavailableError('x', err))).toBe(false);
  });

  it('does not read a 404 out of a message', () => {
    expect(isObjectNotFound(new Error('Request failed with status 404'))).toBe(false);
  });
});

describe('isObjectNotFound — the 7.x and emulator shapes still count', () => {
  it.each([404, '404'])('is true for code %j', (code) => {
    const err = Object.assign(new Error('No such object'), { code });
    expect(isObjectNotFound(err)).toBe(true);
    expect(isObjectNotFound(new BackendUnavailableError('x', err))).toBe(true);
  });

  it.each([403, 412, '403'])('is false for code %j', (code) => {
    const err = Object.assign(new Error('nope'), { code });
    expect(isObjectNotFound(new BackendUnavailableError('x', err))).toBe(false);
  });

  it('ignores a status that is not a number', () => {
    expect(isObjectNotFound({ status: 'Not Found' })).toBe(false);
    expect(isObjectNotFound({ response: { status: '404' } })).toBe(false);
  });
});
