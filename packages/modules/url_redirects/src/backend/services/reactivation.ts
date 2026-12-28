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
 *
 * Issue #3113 — a module switched while no process ran is not a change any listener sees: the copies
 * outlive the processes in Redis. Each copy records the owners it was compiled with, and the set-up
 * compares those with the owners present, once.
 */
export function forgetMapsOnPresenceChange(input: {
  readonly isPresent: (moduleId: string) => boolean;
  readonly onPresenceInstalled: (listener: () => void) => () => void;
  /** The module of every registered address source, present or not. */
  readonly owners: () => readonly string[];
  readonly forgetAll: () => Promise<void>;
  /**
   * Issue #3113 — drops the stored copies compiled with other owners than the present ones. Asked
   * once, here, where every owner that registers from a boot hook has registered: what this process
   * records next as the owners' earlier presence is then also what the stored copies hold.
   */
  readonly forgetChangedSinceCompile?: () => Promise<unknown>;
  readonly log: { warn(obj: object, msg: string): void };
}): () => void {
  let present = input.isPresent('url_redirects');
  const ownersSeen = new Map(input.owners().map((id) => [id, input.isPresent(id)]));
  // While this module is off nothing serves the copies: its return drops every one of them.
  if (present && input.forgetChangedSinceCompile !== undefined) {
    input.forgetChangedSinceCompile().catch((err: unknown) => {
      input.log.warn(
        { err },
        'url_redirects: could not compare the stored maps with the modules present at start; a map compiled before a module was switched stays until the next compile',
      );
    });
  }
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
