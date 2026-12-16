import {
  pickOperatorText,
  type OrderStatusDefinitionRecord,
  type ProjectRecordKind,
  type TranslationLanguage,
} from '@endora-commerce/contracts';
import type { LinkedRecordPorts } from './linked-records.js';

/**
 * A linked record's status by the name its owner gives it, in the reader's
 * language (issue #455) — never the stored code, and never a copy of the
 * owner's wording kept here. Each owner is asked through its own read port:
 * `orders` publishes its configured definitions (`findStatusDefinition`),
 * `quote_requests` and `crm` name a status themselves (`statusName`).
 *
 * Ask only for a record already found — its owner is then present; this
 * decides no presence and catches nothing.
 *
 * A function rather than an object literal at the composition site:
 * `check:port-catches` follows the ports through the value.
 */
export interface LinkedRecordStatusNames {
  nameOf(kind: ProjectRecordKind, status: string, language: TranslationLanguage): Promise<string>;
  /** Several at once, keyed `<kind>:<status>`; each distinct status is asked once. */
  namesOf(
    records: ReadonlyArray<{ kind: ProjectRecordKind; status: string }>,
    language: TranslationLanguage,
  ): Promise<Map<string, string>>;
}

/**
 * An Order status's name: the operator's wording in `language` (exact, then a
 * regional variant — `de` reads `de-DE`), else the default name, else English,
 * else the code — `pickOperatorText`'s order (issue #2557).
 */
function orderStatusName(definition: OrderStatusDefinitionRecord | null, code: string, language: string): string {
  if (!definition) return code;
  return pickOperatorText(definition.name, language, definition.defaultName) || code;
}

export function createLinkedRecordStatusNames(ports: LinkedRecordPorts): LinkedRecordStatusNames {
  const nameOf = async (kind: ProjectRecordKind, status: string, language: TranslationLanguage): Promise<string> => {
    if (kind === 'order') return orderStatusName(await ports.orders.findStatusDefinition(status), status, language);
    if (kind === 'quote_request') return ports.quoteRequests.statusName(status, language);
    return ports.opportunities.statusName(status, language);
  };
  return {
    nameOf,
    async namesOf(records, language) {
      const keys = new Map(records.map((record) => [`${record.kind}:${record.status}`, record]));
      const named = await Promise.all(
        [...keys].map(async ([key, record]) => [key, await nameOf(record.kind, record.status, language)] as const),
      );
      return new Map(named);
    },
  };
}
