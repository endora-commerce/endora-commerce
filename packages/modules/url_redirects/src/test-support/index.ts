/**
 * `url_redirects`' test support (`@endora-commerce/test-kit/support`): the tables of this module
 * whose rows must not survive from one test file into the next. None of them hangs off a table
 * the harness truncates (the sales channel is referenced by id, with no foreign key), so each is
 * named here; `url_redirect_test_results` cascades from its run today and is named anyway, since a
 * cascade is a property of today's foreign keys, not a guarantee.
 */
export const volatileTables: readonly string[] = [
  'url_redirect_rules',
  'url_redirect_channel_states',
  'url_redirect_imports',
  'url_redirect_not_found_paths',
  'url_redirect_test_runs',
  'url_redirect_test_results',
  'url_redirect_known_addresses',
  'url_redirect_operations',
];
