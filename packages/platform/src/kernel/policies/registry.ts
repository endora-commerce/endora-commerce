import {
  POLICY_DEFAULT_PARTICIPANT_ID,
  POLICY_PARTICIPANT_ID_RE,
  toPolicyPointDeclaration,
  type AnyPolicyPointRef,
  type ModuleManifest,
  type ModuleOrigin,
  type PolicyContributionDeclaration,
  type PolicyPointDeclaration,
  type PolicyPointPlanItem,
  type PolicyPointPlanResponse,
} from '@endora-commerce/contracts';
import { platformLogger, type PlatformLogger } from '../logging.js';
import {
  DuplicatePolicyParticipantError,
  DuplicatePolicyPointError,
  OverrideOnCommutativePointError,
  PolicyOrderOnCommutativePointError,
  PolicyPointNotInManifestError,
  UndeclaredPolicyParticipantError,
  UndeclaredPolicyPointError,
  UnregisteredPolicyParticipantError,
} from './errors.js';
import { evaluateSealedPolicyPoint, type SealedPolicyParticipant, type SealedPolicyPoint } from './evaluate.js';
import { resolvePolicyGrants } from './grants.js';
import { orderPolicyParticipants } from './ordering.js';
import type { PolicyEvaluation, PolicyEvaluator, PolicyParticipantEntry, PolicyPointOptions } from './types.js';

/**
 * The policy-point registry (`specs/188-policy-points/` FR-001 – FR-019,
 * FR-026; `contracts/policy-points-api.md` §3, §4).
 *
 * One per composed application. Owners bind points through `ctx.policyPoint`
 * and contributors register participants through `ctx.policyParticipants`
 * while the composer runs them; the composer **seals** it once the last module
 * has registered — after the command-middleware seal, before the boot phase —
 * handing it the declarations as data and the origin map it resolved. Sealing
 * is where every composition refusal is raised and every `chain` order is
 * fixed; it follows `CommandHookRegistry`'s seal-then-freeze shape.
 *
 * Presence is not decided here: a participant whose module is off stays in
 * the plan and is skipped per evaluation, from the live effective state, so
 * switching a module needs no restart (FR-012, research R-9).
 */

export type PolicyPointOwnership = PolicyPointDeclaration & { readonly moduleId: string };
export type PolicyContributionOwnership = PolicyContributionDeclaration & { readonly moduleId: string };

/** What a root derives and the composer hands the seal — data, never a manifest read. */
export interface PolicyCompositionInput {
  /** `policyPointsFrom(manifests)`. */
  readonly policyPoints: readonly PolicyPointOwnership[];
  /** `policyContributionsFrom(manifests)`. */
  readonly policyContributions: readonly PolicyContributionOwnership[];
  /** `moduleDependencyClosureFrom(manifests)`. */
  readonly moduleDependencies: Readonly<Record<string, readonly string[]>>;
  /** From the deployment's `divergence.ts`. */
  readonly policyOrder?: Readonly<Record<string, readonly string[]>> | undefined;
  /** From the deployment's `divergence.ts` (D-295 item 5). Read by the trust step only. */
  readonly policyParticipantGrants?:
    | Readonly<Record<string, readonly { readonly moduleId: string; readonly packageName: string; readonly reason: string }[]>>
    | undefined;
}

/** The facts only `composeModules` may supply (`specs/189-command-middleware/contracts/module-origin.md` §2). */
export interface PolicyCompositionFacts {
  readonly origins: Readonly<Record<string, ModuleOrigin>>;
  readonly installedPackageNames: Readonly<Record<string, string>>;
}

export interface PolicyRegistryOptions {
  /** Whether a module is present on the effective state, asked per evaluation. Defaults to always. */
  readonly isPresent?: ((moduleId: string) => boolean) | undefined;
  readonly log?: PlatformLogger | undefined;
}

/** Every composed module's `policyPoints`, with its owner. */
export function policyPointsFrom(manifests: readonly ModuleManifest[]): readonly PolicyPointOwnership[] {
  return manifests.flatMap((manifest) => (manifest.policyPoints ?? []).map((point) => ({ moduleId: manifest.id, ...point })));
}

/** Every composed module's `policyContributions`, with its contributor. */
export function policyContributionsFrom(manifests: readonly ModuleManifest[]): readonly PolicyContributionOwnership[] {
  return manifests.flatMap((manifest) =>
    (manifest.policyContributions ?? []).map((contribution) => ({ moduleId: manifest.id, ...contribution })),
  );
}

interface BoundPoint {
  readonly moduleId: string;
  readonly ref: AnyPolicyPointRef;
  readonly options: PolicyPointOptions<unknown, unknown, unknown>;
  readonly log: PlatformLogger;
}

interface Registration {
  readonly moduleId: string;
  readonly participantId: string;
  readonly pointId: string;
  readonly decide: (...args: never[]) => unknown;
  readonly log: PlatformLogger;
  readonly seq: number;
}

interface Counters {
  evaluations: number;
  previousReads: number;
  warned: boolean;
}

const sameDeclaration = (a: PolicyPointDeclaration, b: PolicyPointDeclaration): boolean =>
  a.id === b.id &&
  a.combiner === b.combiner &&
  a.budgetMs === b.budgetMs &&
  a.onFailure === b.onFailure &&
  a.defaultReasonCodes.length === b.defaultReasonCodes.length &&
  a.defaultReasonCodes.every((code, index) => code === b.defaultReasonCodes[index]);

export class PolicyRegistry {
  readonly #isPresent: (moduleId: string) => boolean;
  readonly #log: PlatformLogger;
  readonly #bound = new Map<string, BoundPoint>();
  readonly #registrations: Registration[] = [];
  readonly #counters = new Map<string, Counters>();
  #sealed = false;
  #seq = 0;
  #points = new Map<string, SealedPolicyPoint>();

  constructor(options: PolicyRegistryOptions = {}) {
    this.#isPresent = options.isPresent ?? ((): boolean => true);
    this.#log = options.log ?? platformLogger();
  }

  get isSealed(): boolean {
    return this.#sealed;
  }

  #refuseIfSealed(moduleId: string, what: string): void {
    if (this.#sealed) {
      throw new Error(
        `[policies] the registry is sealed — module '${moduleId}' tried to register ${what} after composition. ` +
          'Register from registerModule.',
      );
    }
  }

  /** Bind `moduleId`'s point. Called by `ctx.policyPoint`, which stamps the id. Resolves nothing. */
  definePoint<I, V, D>(
    moduleId: string,
    ref: AnyPolicyPointRef,
    options: PolicyPointOptions<I, V, D>,
    log?: PlatformLogger,
  ): PolicyEvaluator<I, D> {
    this.#refuseIfSealed(moduleId, `policy point '${ref.id}'`);
    const existing = this.#bound.get(ref.id);
    if (existing !== undefined) throw new DuplicatePolicyPointError(ref.id, [existing.moduleId, moduleId]);
    this.#bound.set(ref.id, {
      moduleId,
      ref,
      options: options as unknown as PolicyPointOptions<unknown, unknown, unknown>,
      log: log ?? this.#log,
    });
    const pointId = ref.id;
    return Object.freeze({
      pointId,
      evaluate: async (input: I): Promise<PolicyEvaluation<D>> => {
        const point = this.#points.get(pointId);
        if (!this.#sealed || point === undefined) {
          throw new Error(
            `[policies] policy point '${pointId}' is not sealed yet: evaluate it from a route, a subscriber, a worker ` +
              'or a boot hook, never while modules register.',
          );
        }
        return (await evaluateSealedPolicyPoint(point, input, {
          isPresent: this.#isPresent,
          log: this.#log,
          observeChainRead: (participant, read) => this.#observe(pointId, participant, read),
        })) as PolicyEvaluation<D>;
      },
    });
  }

  /** Register `moduleId`'s participants. Called by `ctx.policyParticipants`, which stamps the id. */
  registerParticipants<const T extends readonly AnyPolicyPointRef[]>(
    moduleId: string,
    entries: { readonly [K in keyof T]: PolicyParticipantEntry<T[K]> },
    log?: PlatformLogger,
  ): void {
    this.#refuseIfSealed(moduleId, 'a policy participant');
    for (const entry of entries as readonly PolicyParticipantEntry[]) {
      if (!POLICY_PARTICIPANT_ID_RE.test(entry.id)) {
        throw new Error(
          `[policies] module '${moduleId}' registers participant '${entry.id}' on '${entry.point.id}'; a participant id ` +
            "is kebab-case (e.g. 'registry-confirmed').",
        );
      }
      if (this.#registrations.some((r) => r.moduleId === moduleId && r.pointId === entry.point.id && r.participantId === entry.id)) {
        throw new DuplicatePolicyParticipantError(moduleId, entry.id, entry.point.id);
      }
      this.#seq += 1;
      this.#registrations.push({
        moduleId,
        participantId: entry.id,
        pointId: entry.point.id,
        decide: entry.decide as Registration['decide'],
        log: log ?? this.#log,
        seq: this.#seq,
      });
    }
  }

  /**
   * Validate every registration against the composition and fix each `chain`
   * order, in the order of `contracts/policy-points-api.md` §3. Called once by
   * `composeModules`; a second call throws.
   */
  seal(input: PolicyCompositionInput, facts: PolicyCompositionFacts): void {
    if (this.#sealed) throw new Error('[policies] the registry is already sealed.');
    const originOf = (moduleId: string): ModuleOrigin => facts.origins[moduleId] ?? 'core';

    // ---- 1. Declarations against registrations (FR-002, FR-003) ----------
    const declared = new Map<string, PolicyPointOwnership>();
    for (const point of [...input.policyPoints].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
      const first = declared.get(point.id);
      if (first !== undefined) throw new DuplicatePolicyPointError(point.id, [first.moduleId, point.moduleId].sort());
      declared.set(point.id, point);
    }
    for (const [pointId, bound] of this.#bound) {
      const declaration = declared.get(pointId);
      if (declaration === undefined || declaration.moduleId !== bound.moduleId) {
        throw new PolicyPointNotInManifestError(bound.moduleId, pointId, 'its manifest does not list it');
      }
      if (!sameDeclaration(declaration, toPolicyPointDeclaration(bound.ref))) {
        throw new PolicyPointNotInManifestError(bound.moduleId, pointId, 'its manifest lists it differently from the ref');
      }
    }
    for (const [pointId, declaration] of declared) {
      if (!this.#bound.has(pointId)) throw new UndeclaredPolicyPointError(declaration.moduleId, pointId);
    }

    const contributions = new Map<string, PolicyContributionOwnership>();
    for (const contribution of input.policyContributions) {
      contributions.set(`${contribution.moduleId}\0${contribution.point}\0${contribution.id}`, contribution);
    }
    for (const registration of this.#registrations) {
      if (!contributions.has(`${registration.moduleId}\0${registration.pointId}\0${registration.participantId}`)) {
        throw new UndeclaredPolicyParticipantError(registration.moduleId, registration.participantId, registration.pointId);
      }
    }
    // ---- 2. Drop what no composed module declares (FR-004) ----------------
    const live = [...contributions.values()].filter((contribution) => declared.has(contribution.point));
    for (const contribution of live) {
      const registered = this.#registrations.some(
        (r) => r.moduleId === contribution.moduleId && r.pointId === contribution.point && r.participantId === contribution.id,
      );
      if (!registered) throw new UnregisteredPolicyParticipantError(contribution.moduleId, contribution.id, contribution.point);
    }

    // ---- 3. Trust: package participants need a grant (FR-013, FR-023 – FR-025)
    const granted = resolvePolicyGrants({
      composedPoints: new Set(declared.keys()),
      participations: live.map((contribution) => ({ moduleId: contribution.moduleId, pointId: contribution.point })),
      grants: input.policyParticipantGrants ?? {},
      origins: facts.origins,
      installedPackageNames: facts.installedPackageNames,
    });

    // ---- 5. Combiner-specific refusals — before ordering, so a commutative entry is named as such
    const order = input.policyOrder ?? {};
    for (const pointId of Object.keys(order).sort()) {
      if (declared.has(pointId) && this.#bound.get(pointId)?.ref.combiner === 'commutative') {
        throw new PolicyOrderOnCommutativePointError(pointId);
      }
    }
    for (const contribution of live) {
      if (contribution.overrides === true && this.#bound.get(contribution.point)?.ref.combiner === 'commutative') {
        throw new OverrideOnCommutativePointError(contribution.moduleId, contribution.id, contribution.point);
      }
    }

    // ---- 4. Order each chain point, per origin tier (FR-006, FR-019) -------
    const points = new Map<string, SealedPolicyPoint>();
    for (const [pointId, bound] of [...this.#bound].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const { ref } = bound;
      const onPoint = this.#registrations.filter((r) => r.pointId === pointId);
      const ordered = ref.combiner === 'chain'
        ? orderPolicyParticipants(pointId, onPoint, { origins: facts.origins, dependencies: input.moduleDependencies, tieBreak: order[pointId] })
        : [...onPoint].sort((a, b) => (a.moduleId < b.moduleId ? -1 : a.moduleId > b.moduleId ? 1 : a.seq - b.seq));
      const defaultParticipant: SealedPolicyParticipant = {
        moduleId: bound.moduleId,
        participantId: POLICY_DEFAULT_PARTICIPANT_ID,
        origin: originOf(bound.moduleId),
        granted: false,
        isDefault: true,
        reasonCodes: new Set(ref.defaultReasonCodes),
        declaredOverride: false,
        decide: bound.options.default as SealedPolicyParticipant['decide'],
        log: bound.log,
      };
      const contributed = ordered.map((registration): SealedPolicyParticipant => {
        const declaration = contributions.get(`${registration.moduleId}\0${pointId}\0${registration.participantId}`)!;
        return {
          moduleId: registration.moduleId,
          participantId: registration.participantId,
          origin: originOf(registration.moduleId),
          granted: granted.get(pointId)?.has(registration.moduleId) ?? false,
          isDefault: false,
          reasonCodes: new Set(declaration.reasonCodes),
          declaredOverride: declaration.overrides === true,
          decide: registration.decide,
          log: registration.log,
        };
      });
      points.set(
        pointId,
        Object.freeze({
          ref,
          ownerModuleId: bound.moduleId,
          participants: Object.freeze([defaultParticipant, ...contributed]),
          ...(bound.options.validate === undefined
            ? {}
            : { validate: bound.options.validate as SealedPolicyPoint['validate'] }),
        }),
      );
    }

    this.#points = points;
    this.#sealed = true;
  }

  #observe(pointId: string, participant: SealedPolicyParticipant, read: boolean): void {
    const key = `${pointId}\0${participant.moduleId}\0${participant.participantId}`;
    const counters = this.#counters.get(key) ?? { evaluations: 0, previousReads: 0, warned: false };
    counters.evaluations += 1;
    if (read) counters.previousReads += 1;
    this.#counters.set(key, counters);
    if (!participant.declaredOverride && counters.previousReads === 0 && !counters.warned) {
      counters.warned = true;
      this.#log.warn(
        { module: participant.moduleId, participantId: participant.participantId, point: pointId },
        'kernel.policy-override',
      );
    }
  }

  /**
   * The plan (FR-015, FR-026): every declared point and every participant, at
   * its position for `chain`, with its module's live presence, its origin and
   * whether a grant admitted it. Serves `GET /api/v1/admin/policy-points`.
   */
  plan(): PolicyPointPlanResponse {
    const sorted = [...this.#points.values()].sort((a, b) => (a.ref.id < b.ref.id ? -1 : a.ref.id > b.ref.id ? 1 : 0));
    const points = sorted.map((point) => ({
      id: point.ref.id,
      owner: point.ownerModuleId,
      combiner: point.ref.combiner,
      budgetMs: point.ref.budgetMs,
      onFailure: point.ref.onParticipantFailure === undefined ? ('refuse' as const) : ('substitute' as const),
    }));
    const items = sorted.flatMap((point) => {
      const chain = point.ref.combiner === 'chain';
      const rows = point.participants.map((participant, index): PolicyPointPlanItem => {
        const counters = this.#counters.get(`${point.ref.id}\0${participant.moduleId}\0${participant.participantId}`);
        return {
          point: point.ref.id,
          module: participant.moduleId,
          participantId: participant.participantId,
          isDefault: participant.isDefault,
          position: chain ? index + 1 : null,
          reasonCodes: [...participant.reasonCodes],
          declaredOverride: participant.declaredOverride,
          observedOverride:
            !chain || participant.isDefault
              ? null
              : !participant.declaredOverride && counters !== undefined && counters.evaluations > 0 && counters.previousReads === 0,
          moduleEnabled: this.#isPresent(participant.moduleId),
          origin: participant.origin,
          granted: participant.granted,
        };
      });
      return chain
        ? rows
        : rows.sort((a, b) => (a.module < b.module ? -1 : a.module > b.module ? 1 : a.participantId < b.participantId ? -1 : a.participantId > b.participantId ? 1 : 0));
    });
    return { points, items };
  }
}
