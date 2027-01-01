/**
 * The form of a webhook's target URL that an audit-log entry records (issue
 * #2564): scheme, host, port and path — the URL cut at its first `?` or `#`,
 * so neither the query string nor the fragment is recorded. Some receivers
 * expect a token in the query string, and the entry is read by everyone who
 * can read the audit log.
 *
 * A URL with neither is returned unchanged, byte for byte. A user name or a
 * password never reaches here: saving refuses a URL that carries one.
 *
 * This is the only place an entry's URL is shaped. The subscription itself
 * stores, and is delivered to, the full URL.
 */
export function recordedWebhookUrl(url: string): string {
  const end = url.search(/[?#]/);
  return end === -1 ? url : url.slice(0, end);
}
