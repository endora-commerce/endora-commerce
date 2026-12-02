import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type FormLayoutDetail,
  type FormLayoutFieldInput,
  type FormLayoutListResponse,
  type FormLayoutOverrideRow,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { FormLayoutRegistry, FormLayoutRekey } from '@endora-commerce/platform/kernel';
import {
  isLayoutKeyTaken,
  rekeyFormLayoutCommand,
  resetFormLayoutCommand,
  setFormLayoutCommand,
  toRow,
  undoFormLayoutCommand,
  versionConflict,
  type FormLayoutUndoResult,
  type FormLayoutWriteResult,
} from '../commands/form-layout-commands.js';
import { FormLayoutOverride } from '../entities/form-layout-override.entity.js';
import type { FormLayoutOverrideCache } from './form-layout-cache.js';

export interface FormLayoutServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly cache: FormLayoutOverrideCache;
  /** The root's form registry; absent in a composition that mounts none, where every form is unknown. */
  readonly registry: () => FormLayoutRegistry | undefined;
  readonly log?: { warn(object: Record<string, unknown>, message: string): void };
}

/** A registry that knows no form: a composition without one has nothing to lay out. */
const NO_FORMS: FormLayoutRegistry = {
  validateLayout: () => [{ path: 'formId', code: 'unknown-form' }],
  layoutForms: () => ({ forms: [] }),
  layoutForm: () => undefined,
  layoutRekeys: () => [],
  bumpLayoutGeneration: () => undefined,
};

/**
 * The operator form layout (`specs/193-admin-form-extensions/` FR-090 –
 * FR-099, `contracts/operator-form-layout.md`): the screen's reads, and its
 * writes as Commands (Principle XIII), each followed — after the commit, and
 * awaited — by the invalidation of §4: this process's cache and its
 * effective-forms memo first, then `b2b:form-layout:changed` for every other
 * process.
 *
 * The screen reads the table, never the cache: an operator who just saved
 * sees the save, whichever process answers.
 */
export class FormLayoutService {
  constructor(private readonly deps: FormLayoutServiceDeps) {}

  #registry(): FormLayoutRegistry {
    return this.deps.registry() ?? NO_FORMS;
  }

  async #rows(formId?: string): Promise<FormLayoutOverrideRow[]> {
    const em = this.deps.emFactory();
    return (await em.find(FormLayoutOverride, formId === undefined ? {} : { formId }, { orderBy: { formId: 'asc', fieldKey: 'asc' } })).map(toRow);
  }

  async list(): Promise<FormLayoutListResponse> {
    return this.#registry().layoutForms(await this.#rows());
  }

  /**
   * The screen's detail. A row on a family member is also judged against the
   * members that exist (`specs/193-admin-form-extensions/` D-300.86): the
   * registry asks the field set owner's source, once and only when the form
   * has a member row, and the detail then says which member rows name a
   * removed member (`orphaned`) or anchor on one (`position-fallback`).
   */
  async detail(formId: string): Promise<FormLayoutDetail | undefined> {
    const registry = this.#registry();
    const rows = await this.#rows(formId);
    const live = await registry.liveFamilyMembers?.(formId, rows);
    return registry.layoutForm(formId, rows, live);
  }

  async set(formId: string, fields: readonly FormLayoutFieldInput[]): Promise<FormLayoutWriteResult> {
    const result = await this.#run(setFormLayoutCommand(this.#registry(), formId, fields), fields.map((field) => field.key));
    if (result.operationId !== null) await this.#announce(formId);
    return result;
  }

  /**
   * Delete the operator rows of `keys`, or of the whole form. A form nobody
   * declares any longer may still be reset while rows remain on it, so a
   * removed form's rows stay deletable.
   */
  async reset(formId: string, keys?: readonly string[]): Promise<FormLayoutWriteResult> {
    const known = this.#registry().layoutForm(formId, []) !== undefined;
    if (!known && (await this.#rows(formId)).length === 0) {
      throw new HttpError(422, ERROR_CODES.FORM_LAYOUT_OVERRIDE_INVALID, 'No such form.', [{ path: 'formId', code: 'unknown-form' }] as unknown as Record<string, unknown>);
    }
    const result = await this.#run(resetFormLayoutCommand(formId, keys), keys ?? []);
    if (result.operationId !== null) await this.#announce(formId);
    return result;
  }

  /**
   * Undo one `set` or `reset` by its operation (FR-093, D-300.43). The revert
   * state is the operation row's, on the server; nothing a client sends is
   * restored.
   */
  async undo(operationId: string): Promise<FormLayoutUndoResult> {
    const result = await this.#run(undoFormLayoutCommand(this.#registry(), operationId), []);
    if (result.reverted.length > 0) await this.#announce(result.formId);
    return result;
  }

  /**
   * FR-099, at boot: one system `rekey` Command per form with rows on a live
   * deprecated alias. Never fatal — presentation only, and the next boot
   * tries again — so a table not yet migrated, or a second process racing
   * this one, costs a warning and nothing else.
   */
  async rekeyAtBoot(): Promise<number> {
    let rekeys: readonly FormLayoutRekey[];
    try {
      rekeys = this.#registry().layoutRekeys(await this.#rows());
    } catch (error) {
      this.deps.log?.warn({ err: error }, '[custom_fields] the form layout rows on renamed keys could not be read; the next boot tries again');
      return 0;
    }
    let rewritten = 0;
    // One form at a time, each on its own: a form that fails costs its own rewrite only.
    for (const formId of [...new Set(rekeys.map((rekey) => rekey.formId))]) {
      try {
        const { rekeyed } = await this.deps.commandBus.run(rekeyFormLayoutCommand(formId, rekeys));
        if (rekeyed.length > 0) {
          rewritten += rekeyed.length;
          await this.#announce(formId);
        }
      } catch (error) {
        this.deps.log?.warn({ err: error, formId }, '[custom_fields] the form layout rows on renamed keys of one form could not be rewritten; the next boot tries again');
      }
    }
    return rewritten;
  }

  async #run<T>(command: Command<T>, keys: readonly string[]): Promise<T> {
    try {
      return await this.deps.commandBus.run(command);
    } catch (error) {
      // A commit-time refusal of a concurrent first write of the same key.
      if (isLayoutKeyTaken(error)) throw versionConflict(keys);
      throw error;
    }
  }

  /** §4, in this order: no read can memo the old rows under the new generation. */
  async #announce(formId: string): Promise<void> {
    this.deps.cache.invalidateLocal();
    this.#registry().bumpLayoutGeneration();
    await this.deps.cache.announce(formId);
  }
}
