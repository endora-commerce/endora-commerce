import type { StaffAnnouncementPerson } from '@endora-commerce/contracts';

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** A person's live name, or the module's word for one that no longer resolves. */
export function personName(person: StaffAnnouncementPerson | null | undefined, t: Translate): string {
  return person?.name ?? t('person.unknown');
}

/** A count in the reader's language — `20,000` / `20 000`. */
export function formatCount(value: number, language: string): string {
  try {
    return new Intl.NumberFormat(language).format(value);
  } catch {
    return String(value);
  }
}
