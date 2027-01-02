/**
 * The `./migrations` subpath — every migration class this module owns, as one ordered `migrations`
 * array. The platform reads the array when the package is installed; a class that is in neither the
 * array nor the barrel is a migration that does not run. The host's generated registry imports each
 * class by name from this specifier.
 */

import { Migration20261222T144536ProductReviewsInit } from './20261222T144536_product_reviews_init.js';
import { Migration20261222T235500ProductReviewsKeptOrder } from './20261222T235500_product_reviews_kept_order.js';
import { Migration20261223T053101ProductReviewsReportAttributionCheck } from './20261223T053101_product_reviews_report_attribution_check.js';
import { Migration20261223T155405ProductReviewsRequests } from './20261223T155405_product_reviews_requests.js';
import { Migration20270102T171227ProductReviewsRequestSending } from './20270102T171227_product_reviews_request_sending.js';

export const migrations = [
  Migration20261222T144536ProductReviewsInit,
  Migration20261222T235500ProductReviewsKeptOrder,
  Migration20261223T053101ProductReviewsReportAttributionCheck,
  Migration20261223T155405ProductReviewsRequests,
  Migration20270102T171227ProductReviewsRequestSending,
];

export {
  Migration20261222T144536ProductReviewsInit,
  Migration20261222T235500ProductReviewsKeptOrder,
  Migration20261223T053101ProductReviewsReportAttributionCheck,
  Migration20261223T155405ProductReviewsRequests,
  Migration20270102T171227ProductReviewsRequestSending,
};
