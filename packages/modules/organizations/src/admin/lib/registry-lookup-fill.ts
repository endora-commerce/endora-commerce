import { REGISTRY_LOOKUP_COUNTRIES, type AdminRegistryLookupCompany } from '@endora-commerce/contracts';

/**
 * *Fetch company data* on *New organization*: how a registry answer meets what
 * is in the form. Conservative by rule — a field is filled while it is empty or
 * still holds what an earlier lookup filled (the operator did not type it),
 * never one the declared form hides or locks, and a typed value that differs
 * from the registry's is kept and reported, so the operator decides.
 */

export type RegistryFillField = 'name' | 'street' | 'postalCode' | 'city' | 'country';

export interface RegistryFillValues {
  name: string;
  registeredAddress: { street: string; postalCode: string; city: string; country: string };
}

/** Which declared fields the operator may write (shown, not read-only, permitted). */
export interface RegistryFillWritable {
  name: boolean;
  registeredAddress: boolean;
}

/** What the previous lookup put in each field it filled. */
export type RegistryFilledValues = Partial<Record<RegistryFillField, string>>;

export interface RegistryFillOutcome {
  values: RegistryFillValues;
  /** Filled from the registry, in form order. */
  filled: RegistryFillField[];
  /** Typed by the operator and different from the registry's, in form order. */
  kept: RegistryFillField[];
  /** The registry supplies them, but the form does not let them be written. */
  notEditable: RegistryFillField[];
  /** What this lookup put in the fields it filled — the next lookup may replace those. */
  filledValues: RegistryFilledValues;
}

const same = (a: string, b: string): boolean => a.trim().toLocaleUpperCase() === b.trim().toLocaleUpperCase();

export function fillFromRegistry(
  current: RegistryFillValues,
  company: AdminRegistryLookupCompany,
  writable: RegistryFillWritable,
  previouslyFilled: RegistryFilledValues = {},
): RegistryFillOutcome {
  const filled: RegistryFillField[] = [];
  const kept: RegistryFillField[] = [];
  const notEditable: RegistryFillField[] = [];
  const filledValues: RegistryFilledValues = {};
  const pick = (field: RegistryFillField, inForm: string, registry: string | null, canWrite: boolean): string => {
    const supplied = registry !== null && registry.trim() !== '';
    // Empty, or still exactly what an earlier lookup put there: not the operator's.
    const replaceable = inForm.trim() === '' || inForm === previouslyFilled[field];
    if (!canWrite) {
      if (supplied && replaceable && !same(inForm, registry)) notEditable.push(field);
      return inForm;
    }
    if (!supplied) {
      // An earlier company's value is not left behind; an empty field beats it.
      return inForm !== '' && inForm === previouslyFilled[field] ? '' : inForm;
    }
    if (replaceable) {
      if (inForm !== registry) filled.push(field);
      filledValues[field] = registry;
      return registry;
    }
    if (!same(inForm, registry)) kept.push(field);
    return inForm;
  };
  const address = current.registeredAddress;
  const values: RegistryFillValues = {
    name: pick('name', current.name, company.name, writable.name),
    registeredAddress: {
      street: pick('street', address.street, company.street, writable.registeredAddress),
      postalCode: pick('postalCode', address.postalCode, company.postalCode, writable.registeredAddress),
      city: pick('city', address.city, company.city, writable.registeredAddress),
      country: pick('country', address.country, company.country, writable.registeredAddress),
    },
  };
  return { values, filled, kept, notEditable, filledValues };
}

/**
 * A lookup that found nothing for another tax ID: what an earlier lookup filled
 * and nobody has changed since is that other company's, so it is emptied. A
 * value corrected or typed by hand stays, and so does a field the form does not
 * let the operator write.
 */
export function clearRegistryFills(
  current: RegistryFillValues,
  previouslyFilled: RegistryFilledValues,
  writable: RegistryFillWritable,
): { values: RegistryFillValues; cleared: RegistryFillField[] } {
  const cleared: RegistryFillField[] = [];
  const clear = (field: RegistryFillField, inForm: string, canWrite: boolean): string => {
    if (!canWrite || inForm === '' || inForm !== previouslyFilled[field]) return inForm;
    cleared.push(field);
    return '';
  };
  const address = current.registeredAddress;
  const values: RegistryFillValues = {
    name: clear('name', current.name, writable.name),
    registeredAddress: {
      street: clear('street', address.street, writable.registeredAddress),
      postalCode: clear('postalCode', address.postalCode, writable.registeredAddress),
      city: clear('city', address.city, writable.registeredAddress),
      country: clear('country', address.country, writable.registeredAddress),
    },
  };
  return { values, cleared };
}

/** A tax ID as the registries compare it: no spaces, dots or dashes, upper case. */
export function comparableTaxId(taxId: string): string {
  return taxId.replace(/[\s.-]+/g, '').toUpperCase();
}

const LOOKUP_COUNTRIES: ReadonlySet<string> = new Set([...REGISTRY_LOOKUP_COUNTRIES, 'GR']);

/** ISO `GR` and VIES's `EL` are one country. */
const pickerCountry = (code: string): string => (code === 'EL' ? 'GR' : code);

export type LookupCountry =
  | { kind: 'ok'; country: string }
  | { kind: 'missing' }
  | { kind: 'conflict'; prefix: string; country: string };

/**
 * The country a lookup asks about: the two-letter code typed in the form, else
 * an EU prefix the tax ID starts with (`DE123456789`). Neither, or a malformed
 * code, is `missing` — the form never guesses one. A prefix naming another
 * country than the one typed is a `conflict` for the operator to resolve: the
 * registry would answer for the prefix's country, and its address would land
 * under the typed one.
 */
export function lookupCountryOf(taxId: string, typedCountry: string): LookupCountry {
  const typed = typedCountry.trim().toUpperCase();
  const rawPrefix = /^[A-Z]{2}/.exec(taxId.replace(/[\s.-]+/g, '').toUpperCase())?.[0];
  const prefix = rawPrefix !== undefined && LOOKUP_COUNTRIES.has(rawPrefix) ? pickerCountry(rawPrefix) : null;
  if (typed !== '') {
    if (!/^[A-Z]{2}$/.test(typed)) return { kind: 'missing' };
    if (prefix !== null && prefix !== pickerCountry(typed)) return { kind: 'conflict', prefix, country: typed };
    return { kind: 'ok', country: typed };
  }
  return prefix === null ? { kind: 'missing' } : { kind: 'ok', country: prefix };
}
