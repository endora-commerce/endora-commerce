import { REGISTRY_LOOKUP_COUNTRIES, type AdminRegistryLookupCompany } from '@endora-commerce/contracts';

/**
 * *Fetch company data* on *New organization*: how a registry answer meets what
 * the operator already typed. Conservative by rule — a field is filled only
 * while it is empty, never one the declared form made read-only or hides, and a
 * typed value that differs from the registry's is kept and reported, so the
 * operator decides.
 */

export type RegistryFillField = 'name' | 'street' | 'postalCode' | 'city' | 'country';

export interface RegistryFillValues {
  name: string;
  registeredAddress: { street: string; postalCode: string; city: string; country: string };
}

/** Which declared fields the operator may write right now (rendered and not read-only). */
export interface RegistryFillWritable {
  name: boolean;
  registeredAddress: boolean;
}

export interface RegistryFillOutcome {
  values: RegistryFillValues;
  /** Filled from the registry, in form order. */
  filled: RegistryFillField[];
  /** Typed by the operator and different from the registry's, in form order. */
  kept: RegistryFillField[];
}

const same = (a: string, b: string): boolean => a.trim().toLocaleUpperCase() === b.trim().toLocaleUpperCase();

export function fillFromRegistry(
  current: RegistryFillValues,
  company: AdminRegistryLookupCompany,
  writable: RegistryFillWritable,
): RegistryFillOutcome {
  const filled: RegistryFillField[] = [];
  const kept: RegistryFillField[] = [];
  const pick = (field: RegistryFillField, typed: string, registry: string | null, canWrite: boolean): string => {
    if (!canWrite || registry === null || registry.trim() === '') return typed;
    if (typed.trim() === '') {
      filled.push(field);
      return registry;
    }
    if (!same(typed, registry)) kept.push(field);
    return typed;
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
  return { values, filled, kept };
}

const LOOKUP_COUNTRIES: ReadonlySet<string> = new Set([...REGISTRY_LOOKUP_COUNTRIES, 'GR']);

/**
 * The country a lookup asks about: the two-letter code typed in the form, else
 * an EU prefix the tax ID starts with (`DE123456789`), else none — the form
 * never guesses one. The backend lets a prefix override the country either way.
 */
export function lookupCountryOf(taxId: string, typedCountry: string): string | null {
  const typed = typedCountry.trim().toUpperCase();
  // A country typed but not a two-letter code is no country to ask about.
  if (typed !== '') return /^[A-Z]{2}$/.test(typed) ? typed : null;
  const prefix = /^[A-Z]{2}/.exec(taxId.replace(/[\s.-]+/g, '').toUpperCase())?.[0];
  if (prefix === undefined || !LOOKUP_COUNTRIES.has(prefix)) return null;
  return prefix === 'EL' ? 'GR' : prefix;
}
