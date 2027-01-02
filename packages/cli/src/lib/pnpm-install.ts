/**
 * The install that follows a change of `package.json` or `pnpm-lock.yaml` made by this CLI.
 *
 * In a pipeline pnpm freezes the lockfile by default, and then refuses exactly the change the
 * command has just made (`ERR_PNPM_OUTDATED_LOCKFILE`). No setting overrules that default, only
 * the flag does. In a terminal the flag changes nothing. An install of files nobody changed
 * (`endora install`, a deployment's image) does not use this.
 */
export const INSTALL_AFTER_CHANGE: readonly string[] = ['install', '--no-frozen-lockfile'];

/** The same, as it is printed and as a person types it. */
export const INSTALL_AFTER_CHANGE_COMMAND = `pnpm ${INSTALL_AFTER_CHANGE.join(' ')}`;
