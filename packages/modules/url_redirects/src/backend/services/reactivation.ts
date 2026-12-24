/**
 * `specs/213-url-redirects/` T038, review of PR #2735 (S3), and issue #3068 — which presence changes
 * make this process drop every channel's serving copy, so that the next read compiles:
 *
 * - **this module, off → on.** While it is off its gated subscribers drop the owners' change events,
 *   so nothing asks for a compile when a product key or a page path changes meanwhile;
 * - **a module that owns an address source, either way.** A compiled map holds the addresses its
 *   present owners gave: without the drop a rule keeps sending visitors to a page of an owner now
 *   off, and a map compiled while the owner was off keeps the rule out after it is back. While this
 *   module is off itself there is nothing to drop for an owner: its own return does.
 *
 * Registered in every process whatever the module's presence — it is what remembers that the
 * subscribers were silent here — and level-triggered like the presence installs it listens to:
 * only a change acts, so the installs that move nothing cost nothing, and one install that moves
 * several modules drops once. Nothing is compiled here, so switches in a row cost one compile, on the
 * next read. A process that starts with the module off acts on its first install that finds it on. An
 * owner that registered after this was set up has no earlier presence to compare with and counts as
 * changed on the first install, once.
 */
export function forgetMapsOnPresenceChange(input: {
  readonly isPresent: (moduleId: string) => boolean;
  readonly onPresenceInstalled: (listener: () => void) => () => void;
  /** The module of every registered address source, present or not. */
  readonly owners: () => readonly string[];
  readonly forgetAll: () => Promise<void>;
  readonly log: { warn(obj: object, msg: string): void };
}): () => void {
  let present = input.isPresent('url_redirects');
  const ownersSeen = new Map(input.owners().map((id) => [id, input.isPresent(id)]));
  return input.onPresenceInstalled(() => {
    const now = input.isPresent('url_redirects');
    const cameBack = now && !present;
    present = now;
    let ownerChanged = false;
    for (const id of new Set(input.owners())) {
      const owner = input.isPresent(id);
      if (ownersSeen.get(id) !== owner) ownerChanged = true;
      ownersSeen.set(id, owner);
    }
    if (!cameBack && !(now && ownerChanged)) return;
    input.forgetAll().catch((err: unknown) => {
      input.log.warn({ err }, 'url_redirects: could not drop the serving maps after a module was switched; they are replaced by the next compile');
    });
  });
}
