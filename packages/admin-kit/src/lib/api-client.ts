/**
 * The admin's HTTP client — the fetch wrapper, the origin it talks to and the
 * unauthorized-listener seam around both.
 *
 * The wrapper below was `@endora-commerce/api-client` until D-202. That
 * package's own header called it *"the typed HTTP client shared by storefront
 * and admin"*, and half of that sentence had never been true: no storefront
 * file ever imported it, and this file was its only production consumer —
 * 81 lines behind a package boundary, wrapped by the 30 lines that follow them.
 * The ruling folded it in here rather than answer what the boundary was for.
 *
 * It stays deliberately thin: it carries cookies for session auth and an
 * optional API key for integration-scope calls, applies the project's envelope
 * conventions, and surfaces typed errors from `@endora-commerce/contracts`.
 */
import type { ErrorEnvelope } from '@endora-commerce/contracts';

export interface ApiClientOptions {
  baseUrl: string;
  /** Optional API-key for server-to-server integrations. Overrides cookie auth when set. */
  apiKey?: string;
  /**
   * Optional custom fetch implementation (useful in tests and server-side
   * rendering). Absent, the global `fetch` is looked up on every request, so a
   * test that stubs it reaches this client too.
   */
  fetchFn?: typeof fetch;
}

export class ApiError extends Error {
  readonly status: number;
  readonly envelope: ErrorEnvelope;
  /**
   * The refused response's headers (issue #3742) — `Retry-After` on a `429` says when to ask
   * again. Empty for an error built without a response.
   */
  readonly headers: Headers;
  constructor(status: number, envelope: ErrorEnvelope, headers?: Headers) {
    super(`${envelope.error.code}: ${envelope.error.message}`);
    this.status = status;
    this.envelope = envelope;
    this.headers = headers ?? new Headers();
    this.name = 'ApiError';
  }
}

/** A failed fetch, distinguished from an HTTP refusal and from a client-side exception. */
export class ApiNetworkError extends Error {
  constructor(cause: TypeError) {
    super('The API could not be reached.', { cause });
    this.name = 'ApiNetworkError';
  }
}

export interface ApiClient {
  get<T>(path: string, init?: RequestInit): Promise<T>;
  post<T>(path: string, body?: unknown, init?: RequestInit): Promise<T>;
  put<T>(path: string, body?: unknown, init?: RequestInit): Promise<T>;
  patch<T>(path: string, body?: unknown, init?: RequestInit): Promise<T>;
  delete<T>(path: string, init?: RequestInit): Promise<T>;
}

/**
 * The `ApiError` of a response that is not 2xx: its error envelope when the body is one, else
 * `INTERNAL` naming the status. One reading for the JSON client and for {@link getBlob}.
 */
async function apiErrorOf(response: Response): Promise<ApiError> {
  const envelope = (await response.json().catch(() => null)) as ErrorEnvelope | null;
  if (envelope && 'error' in envelope) {
    return new ApiError(response.status, envelope, response.headers);
  }
  return new ApiError(
    response.status,
    { error: { code: 'INTERNAL', message: `HTTP ${response.status}` } },
    response.headers,
  );
}

export function createApiClient(options: ApiClientOptions): ApiClient {
  const { baseUrl, apiKey, fetchFn } = options;

  async function request<T>(method: string, path: string, body?: unknown, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    // A `FormData` body is sent as it is: the runtime writes the multipart
    // content type with its boundary, which a JSON content type would replace.
    // A `Blob` (a `File` is one) is sent as its bytes too, under the content
    // type the caller names (spec 216: an import file reaches the server's
    // strict UTF-8 decode byte for byte, instead of as a JSON string).
    const raw = body instanceof FormData || body instanceof Blob;
    if (body !== undefined && !raw) {
      headers.set('Content-Type', 'application/json');
    }
    if (apiKey) {
      headers.set('Authorization', `Bearer ${apiKey}`);
    }

    const url = `${baseUrl}${path}`;
    const requestInit: RequestInit = {
      ...init,
      method,
      headers,
      credentials: apiKey ? 'omit' : 'include',
      ...(body === undefined ? {} : { body: raw ? body : JSON.stringify(body) }),
    };
    let response: Response;
    try {
      response = await (fetchFn ?? fetch)(url, requestInit);
    } catch (error) {
      // Fetch rejects with TypeError when the network fails. Keep any other
      // exception (including aborts and bugs) distinct from an outage. An
      // aborted signal is authoritative even if a fetch implementation reports
      // cancellation as a TypeError rather than a DOMException.
      if (error instanceof TypeError && error.name !== 'AbortError' && !init.signal?.aborted) {
        throw new ApiNetworkError(error);
      }
      throw error;
    }

    if (!response.ok) {
      throw await apiErrorOf(response);
    }

    if (response.status === 204) {
      return undefined as T;
    }
    return (await response.json()) as T;
  }

  return {
    get: <T>(path: string, init?: RequestInit) => request<T>('GET', path, undefined, init),
    post: <T>(path: string, body?: unknown, init?: RequestInit) => request<T>('POST', path, body, init),
    put: <T>(path: string, body?: unknown, init?: RequestInit) => request<T>('PUT', path, body, init),
    patch: <T>(path: string, body?: unknown, init?: RequestInit) => request<T>('PATCH', path, body, init),
    delete: <T>(path: string, init?: RequestInit) => request<T>('DELETE', path, undefined, init),
  };
}

/**
 * The API origin this admin talks to, and the **one** place the environment
 * variable behind it is read.
 *
 * Published (feature 091) because a screen that builds a URL the fetch client
 * cannot make for it — a `<a download>` href, a form action — needs the same
 * origin, and a module package cannot read `import.meta.env` for itself
 * without acquiring `vite/client` types and a second copy of this fallback.
 * Vite replaces the expression `import.meta.env.VITE_API_BASE_URL` at build
 * time, so it is written **verbatim** here: a cast or an indirection is a
 * chance for that replacement to stop happening in a way no type-check can
 * see.
 */
export const apiBaseUrl: string =
  (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? 'http://localhost:3001';

/**
 * The storefront origin, for a screen that sends the operator there — the
 * customer detail's impersonation hand-off (issue #1328). Published for
 * {@link apiBaseUrl}'s reason, and read verbatim for the same one; the default
 * is the storefront's development port, as `admin/.env.example` sets it. It is
 * the value as configured, so a caller trims a trailing slash before appending a
 * path: a call here would be an import-time side effect (#175).
 */
export const storefrontBaseUrl: string =
  (import.meta.env.VITE_STOREFRONT_BASE_URL as string | undefined) ?? 'http://localhost:3000';

const inner = createApiClient({ baseUrl: apiBaseUrl });

type Listener = () => void;
const unauthorizedListeners = new Set<Listener>();

export function onUnauthorized(listener: Listener): () => void {
  unauthorizedListeners.add(listener);
  return (): void => {
    unauthorizedListeners.delete(listener);
  };
}

function trap<T>(promise: Promise<T>): Promise<T> {
  return promise.catch((err: unknown) => {
    if (err instanceof ApiError && err.status === 401) {
      for (const l of unauthorizedListeners) l();
    }
    throw err;
  });
}

/**
 * A multipart `POST` through the same 401 trap as {@link apiClient} (issue
 * #354): a `401` notifies the `onUnauthorized` listeners and every failure is
 * an {@link ApiError}. The asset upload used a bare `fetch` and stranded an
 * operator whose session had expired on the page.
 */
export function postMultipart<T>(path: string, form: FormData, init?: RequestInit): Promise<T> {
  return trap(inner.post<T>(path, form, init));
}

/** What {@link getBlob} answers: the body, and the response for its headers. */
export interface BlobResponse {
  blob: Blob;
  response: Response;
}

/**
 * A `GET` whose body is a file rather than JSON — a CSV export the screen hands to the browser as
 * a download (spec 216, PR-4a design review). It goes through the session cookies and the same 401
 * trap as {@link apiClient}, so an operator whose session expired during an export is sent to the
 * sign-in screen, and a non-2xx answer is the same {@link ApiError} the JSON client throws. A bare
 * `fetch` misses both, which is issue #354's defect. The global `fetch` is looked up on every
 * call, as the client does, so a test that stubs it reaches this read too.
 */
export function getBlob(path: string, init: RequestInit = {}): Promise<BlobResponse> {
  return trap(
    (async (): Promise<BlobResponse> => {
      const response = await fetch(`${apiBaseUrl}${path}`, {
        ...init,
        method: 'GET',
        credentials: 'include',
      });
      if (!response.ok) throw await apiErrorOf(response);
      return { blob: await response.blob(), response };
    })(),
  );
}

export const apiClient: ApiClient = {
  get: (p, init) => trap(inner.get(p, init)),
  post: (p, b, init) => trap(inner.post(p, b, init)),
  put: (p, b, init) => trap(inner.put(p, b, init)),
  patch: (p, b, init) => trap(inner.patch(p, b, init)),
  delete: (p, init) => trap(inner.delete(p, init)),
};
