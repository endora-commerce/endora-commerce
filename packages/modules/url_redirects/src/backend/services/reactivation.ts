/**
 * `specs/213-url-redirects/` T038, review of PR #2735 (S3) — off → on. While this module is off its
 * gated subscribers drop the owners' change events, so nothing asks for a compile when a product
 * key or a page path changes meanwhile, and the serving copies keep the addresses of the last
 * compile before it went off. On the transition back on, this process drops every channel's
 * serving copy; the next read compiles the current addresses.
 *
 * Registered in every process whatever the module's presence — it is what remembers that the
 * subscribers were silent here — and level-triggered like the presence installs it listens to:
 * only a change from absent to present acts, so the installs that move nothing cost nothing. A
 * process that starts with the module off acts on its first install that finds it on.
 */
export function forgetMapsOnReactivation(input: {
  readonly isPresent: () => boolean;
  readonly onPresenceInstalled: (listener: () => void) => () => void;
  readonly forgetAll: () => Promise<void>;
  readonly log: { warn(obj: object, msg: string): void };
}): () => void {
  let present = input.isPresent();
  return input.onPresenceInstalled(() => {
    const now = input.isPresent();
    const cameBack = now && !present;
    present = now;
    if (!cameBack) return;
    input.forgetAll().catch((err: unknown) => {
      input.log.warn({ err }, 'url_redirects: could not drop the serving maps after re-activation; they expire on the next compile');
    });
  });
}
