/**
 * `1` on the request the middleware rewrites to `/q`, the page of a printed code that leads to no
 * file (`specs/225-asset-qr-codes/`). Removed from every incoming request, so a visitor cannot set it.
 */
export const ASSET_CODE_UNAVAILABLE_REQUEST_HEADER = 'x-endora-asset-code-unavailable';
