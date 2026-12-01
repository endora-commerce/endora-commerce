/**
 * The tax ID's input mask (`contracts/field-rules.md` §4): spaces, hyphens and
 * dots are dropped and letters upper-cased as the operator types, so
 * `pl 526-000-12-46` becomes `PL5260001246`. UI only — the tax ID invites no
 * `validation`, so no server pattern pairs with it, and the manifest's override
 * declares `maskEnforced: false` (FR-044).
 */
export default {
  mask: (raw: string): string => raw.replace(/[\s.-]+/gu, '').toUpperCase(),
};
