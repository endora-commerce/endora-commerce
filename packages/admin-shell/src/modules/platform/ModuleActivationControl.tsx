import { useCallback, useState, type ReactNode } from 'react';
import type { ModulePresence } from '@endora-commerce/contracts';
import { useConfirmDialog } from '@endora-commerce/admin-kit/components';
import { Switch } from '@endora-commerce/admin-kit/ui';
import { ApiError, setModuleActivation, useModulePresence } from '@endora-commerce/admin-kit/lib';

/**
 * A module's one activation control — Constitution XVII, relocated by D-36.
 *
 * It used to render on the Settings screen. That put the control that switches
 * modules on and off inside a module, so switching Settings off took the
 * control that would switch it back on with it. The three binding requirements
 * are unchanged — exactly one control per module, declared by the owning
 * module's manifest, reachable without CLI access — and only the surface moved.
 *
 * The write goes to `POST /admin/modules/:id/activation`, whose audited Command
 * is the only door: the ordinary settings write path refuses activation codes.
 * No optimistic update — the flip is re-read from the server's projection, so
 * what the operator sees is what the platform resolved rather than what this
 * component assumed.
 */

interface Props {
  moduleId: string;
  moduleName: string;
  presence: ModulePresence;
  t: (key: string, params?: Record<string, string | number>) => string;
  onError: (message: string) => void;
  /**
   * Issue #3238 — set when the reader may not switch modules (the write needs
   * `platform.modules.activate`): the switch still shows the state, stays
   * focusable, carries this reason as its description and tooltip, and does nothing.
   */
  disabledReason?: string | undefined;
  /**
   * The module's manifest declares `activation.keepsPersonalDataWhileOff`
   * (`specs/conventions/module-activation.md`): the switch-off question says,
   * as a second sentence, that anonymised customers' data is still erased and
   * that retention waits until the module is on again. A statement, not a gate — the operator still
   * answers the same question.
   */
  keepsPersonalDataWhileOff?: boolean | undefined;
  /**
   * Issue #3998 — a module's name as this screen shows it, by id, for the
   * refusals that name other modules. The id when the screen knows no name.
   */
  nameOf?: ((moduleId: string) => string) | undefined;
}

const byId = (moduleId: string): string => moduleId;

/**
 * The two dependency refusals (FR-008), by envelope code and by the field of
 * `details` that names the modules to act on.
 *
 * They are translated here rather than shown as the server's sentence because
 * the sentence is the only part that is copy: the modules are data, and
 * carrying them separately means no bundle can drop or reorder them — the same
 * treatment the version-drift numbers get on this screen. `details` carries
 * ids; the sentence names each module the way the row above it does (issue
 * #3998), and the id only when the screen knows no name.
 *
 * Every other refusal keeps the server's message. `MODULE_NOT_DEACTIVATABLE`
 * carries the module's **own declared reason**, and replacing that with a
 * generic sentence would be the hard-coded exception list Constitution XVII
 * prohibits, spelled in the bundle instead of in the code.
 */
const DEPENDENCY_REFUSALS: Readonly<Record<string, { key: string; field: string }>> = {
  MODULE_DEPENDENTS_PRESENT: {
    key: 'platform.modules.error.dependentsPresent',
    field: 'blockedBy',
  },
  MODULE_DEPENDENCIES_ABSENT: {
    key: 'platform.modules.error.dependenciesAbsent',
    field: 'missing',
  },
};

export function activationErrorMessage(
  err: unknown,
  moduleName: string,
  t: Props['t'],
  nameOf: (moduleId: string) => string = byId,
): string {
  if (!(err instanceof ApiError)) return String(err);
  const code = err.envelope.error.code;
  const details = err.envelope.error.details;

  if (code === 'PIM_CONNECTOR_ALREADY_ACTIVE' && details && !Array.isArray(details)) {
    const activeModuleId = (details as Record<string, unknown>)['activeModuleId'];
    if (typeof activeModuleId === 'string' && activeModuleId.length > 0) {
      return t('platform.modules.error.pimConnectorAlreadyActive', {
        name: moduleName,
        activeModuleId: nameOf(activeModuleId),
      });
    }
  }

  if (code === 'ERP_CONNECTOR_ALREADY_ACTIVE' && details && !Array.isArray(details)) {
    const activeModuleId = (details as Record<string, unknown>)['activeModuleId'];
    if (typeof activeModuleId === 'string' && activeModuleId.length > 0) {
      return t('platform.modules.error.erpConnectorAlreadyActive', {
        name: moduleName,
        activeModuleId: nameOf(activeModuleId),
      });
    }
  }

  const refusal = DEPENDENCY_REFUSALS[code];
  if (refusal && details && !Array.isArray(details)) {
    const named = (details as Record<string, unknown>)[refusal.field];
    if (Array.isArray(named) && named.length > 0) {
      return t(refusal.key, {
        name: moduleName,
        modules: named.map((id) => (typeof id === 'string' ? nameOf(id) : String(id))).join(', '),
      });
    }
  }
  return err.envelope.error.message;
}

export function ModuleActivationControl({
  moduleId,
  moduleName,
  presence,
  t,
  onError,
  disabledReason,
  keepsPersonalDataWhileOff = false,
  nameOf = byId,
}: Props): ReactNode {
  const { refresh } = useModulePresence();
  const [pending, setPending] = useState(false);
  const { confirm, confirmDialog } = useConfirmDialog();
  const activated = presence.activated;

  const toggle = useCallback(async (): Promise<void> => {
    const question = t('platform.modules.action.confirmDisable', { name: moduleName });
    if (
      activated &&
      !(await confirm({
        message: keepsPersonalDataWhileOff ? (
          <>
            <p>{question}</p>
            <p className="mt-2">{t('platform.modules.action.confirmDisableKeepsPersonalData')}</p>
          </>
        ) : (
          question
        ),
        confirmLabel: t('platform.modules.action.disable'),
        destructive: true,
      }))
    ) {
      return;
    }
    setPending(true);
    try {
      await setModuleActivation(moduleId, !activated);
      await refresh();
    } catch (err) {
      onError(activationErrorMessage(err, moduleName, t, nameOf));
    } finally {
      setPending(false);
    }
  }, [activated, confirm, keepsPersonalDataWhileOff, moduleId, moduleName, nameOf, onError, refresh, t]);

  // Issue #1520 (SHELL-12): a `Switch`, not a filled "Switch on" button per
  // switched-off row — the screen used to carry as many primaries as it had
  // modules off (Von Restorff). The switch takes effect at once, so it is busy
  // while the write is in flight and cannot be pressed twice (Doherty); turning
  // a module off still asks first. The visible word beside it says the state in
  // text, so it is never carried by the track's colour alone (SC 1.4.1).
  return (
    <>
      <span className="inline-flex items-center gap-2">
        <Switch
          checked={activated}
          busy={pending}
          onCheckedChange={disabledReason === undefined ? () => void toggle() : () => {}}
          {...(disabledReason === undefined ? {} : { disabledReason })}
          aria-label={t('platform.modules.activation.switchLabel', { name: moduleName })}
          data-testid={`module-activation-${moduleId}`}
        />
        <span className="text-sm">
          {activated
            ? t('platform.modules.activation.on')
            : t('platform.modules.activation.off')}
        </span>
      </span>
      {confirmDialog}
    </>
  );
}
