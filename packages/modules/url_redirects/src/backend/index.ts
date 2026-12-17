import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { UrlRedirectChannelState } from './entities/url-redirect-channel-state.entity.js';
import { UrlRedirectImport } from './entities/url-redirect-import.entity.js';
import { UrlRedirectKnownAddress } from './entities/url-redirect-known-address.entity.js';
import { UrlRedirectNotFoundPath } from './entities/url-redirect-not-found-path.entity.js';
import { UrlRedirectRule } from './entities/url-redirect-rule.entity.js';
import { UrlRedirectTestResult } from './entities/url-redirect-test-result.entity.js';
import { UrlRedirectTestRun } from './entities/url-redirect-test-run.entity.js';

/**
 * `url_redirects` — composition root (`specs/213-url-redirects/`). Filled in by Phase 3.
 */
export function registerModule(_ctx: ModuleContext): void {}

/** The module's persisted entity classes, as one array and no named class export (D-168). */
export const entities = [
  UrlRedirectRule,
  UrlRedirectChannelState,
  UrlRedirectImport,
  UrlRedirectNotFoundPath,
  UrlRedirectTestRun,
  UrlRedirectTestResult,
  UrlRedirectKnownAddress,
];
