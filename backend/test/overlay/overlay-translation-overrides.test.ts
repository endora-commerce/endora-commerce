import { dirname } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isSourcePluralGroup,
  splitPluralKey,
  validateOverride,
  type PluralForms,
  type TranslationReference,
} from '@endora-commerce/contracts';
import {
  loadModuleBundles,
  loadOverlayOverrides,
} from '@endora-commerce/mod-i18n/backend';
import { selectedDeployment } from '../../src/overlay/overlay-roots.js';
import { resolvedManifestEntries } from '../../src/lifecycle/registered-manifests.js';

/**
 * Spec 206, T014 (FR-005, FR-030 – FR-037) — every overlay override file the
 * selected deployment ships passes the same validator an operator's edit does.
 *
 * Deployment-scoped: run with `DEPLOYMENT=<name>`, which is how
 * `test:backend:deployment` (`.github/workflows/backend-suite.yml`) runs
 * `test/overlay`. Without a deployment there is nothing to validate and the
 * file says so by skipping.
 *
 * An overlay file is code a developer commits, so it is held to the editor's
 * rules **in CI** rather than at boot: an unknown placeholder, a missing plural
 * category, a stray HTML tag or a tag set that differs from the default's is a
 * build failure here, not a raw `{oldName}` in front of a buyer. Each key must
 * also exist in its namespace — an override of a key no module ships would be
 * `orphaned` from its first boot.
 *
 * `example` must exercise the path: its reference overlay ships at least one
 * override file, or this file would pass by finding nothing.
 */

const deployment = selectedDeployment();

interface Finding {
  readonly code: string;
}

describe.skipIf(deployment === null)(`overlay override files of deployment "${deployment ?? '-'}"`, () => {
  it('pass validateOverride against the reference of the key they override', async () => {
    const entries = await resolvedManifestEntries(process.env);
    const bundlesOf = new Map<string, Map<string, Record<string, string>>>();
    for (const entry of entries) {
      if (!entry.manifest.i18n) continue;
      const loaded = loadModuleBundles(entry.manifest.id, dirname(entry.filePath), entry.manifest.i18n.bundlesDir);
      bundlesOf.set(entry.manifest.id, new Map([...loaded.byLanguage].map(([lang, e]) => [lang, { ...e }])));
    }

    const overlays = entries.filter(
      (entry) => entry.origin === 'overlay' && typeof entry.manifest.i18n?.overridesDir === 'string',
    );
    if (deployment === 'example') expect(overlays.length, 'the example deployment ships no overlay override file').toBeGreaterThan(0);

    const failures: string[] = [];
    for (const overlay of overlays) {
      const overridesDir = overlay.manifest.i18n!.overridesDir!;
      const loaded = loadOverlayOverrides(overlay.manifest.id, dirname(overlay.filePath), overridesDir);
      for (const [namespace, byLanguage] of loaded.files) {
        const shipped = bundlesOf.get(namespace);
        for (const [language, file] of byLanguage) {
          // Group suffixed keys back into plural groups, exactly as the editor
          // stores them — a group only where the English bundle has one (the
          // ruling on #2432: a lone `.other` is a message).
          const english = shipped?.get('en');
          const groups = new Map<string, Record<string, string>>();
          const messages = new Map<string, string>();
          for (const [key, text] of Object.entries(file)) {
            const split = splitPluralKey(key);
            if (split !== null && english !== undefined && isSourcePluralGroup(english, split.base)) {
              groups.set(split.base, { ...groups.get(split.base), [split.category]: text });
            } else {
              messages.set(key, text);
            }
          }
          const where = `${overlay.manifest.id}: ${namespace}.${language}.json`;
          if (!shipped) {
            failures.push(`${where} — namespace "${namespace}" is no module of this deployment`);
            continue;
          }
          // The validator's reference: English first, then every other shipped language.
          const reference = (key: string, shape: 'message' | 'plural'): TranslationReference[] => {
            const out: TranslationReference[] = [];
            const languages = [...shipped.keys()].sort((a, b) => Number(b === 'en') - Number(a === 'en'));
            for (const lang of languages) {
              const bundle = shipped.get(lang)!;
              if (shape === 'message') {
                if (bundle[key] !== undefined) out.push({ language: lang, forms: { other: bundle[key] } });
              } else {
                const forms: Record<string, string> = {};
                for (const [k, v] of Object.entries(bundle)) {
                  const split = splitPluralKey(k);
                  if (split !== null && split.base === key) forms[split.category] = v;
                }
                if (Object.keys(forms).length > 0) out.push({ language: lang, forms: forms as PluralForms });
              }
            }
            return out;
          };
          for (const [key, text] of messages) {
            const ref = reference(key, 'message');
            if (ref.length === 0) {
              failures.push(`${where} — "${key}" is not a key of "${namespace}"`);
              continue;
            }
            const result = validateOverride({ language, shape: 'message', forms: { other: text }, reference: ref });
            for (const error of result.errors as readonly Finding[]) failures.push(`${where} — "${key}": ${error.code}`);
          }
          for (const [key, forms] of groups) {
            const result = validateOverride({ language, shape: 'plural', forms, reference: reference(key, 'plural') });
            for (const error of result.errors as readonly Finding[]) failures.push(`${where} — "${key}": ${error.code}`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });
});
