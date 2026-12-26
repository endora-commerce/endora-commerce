import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  CategoryTreePicker,
  useDeclaredForm,
  type DeclaredFieldInputProps,
  type DeclaredFieldRenderer,
  DeclaredFormNotices,
  DeclaredFormProvider,
  DeclaredFormSection,
  OrganizationPickerMulti,
  ScopedFieldGrid,
  type ScopedFieldControlProps,
} from '@endora-commerce/admin-kit/components';
import { Alert, AlertDescription, Button, EditorSection, Input } from '@endora-commerce/admin-kit/ui';
import { createContext, useContext } from 'react';
import { AppLanguageContext, useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { ApiError, apiClient, declaredFamilyMembers, effectiveTextOf, useEffectiveForm } from '@endora-commerce/admin-kit/lib';
import { AdminZone, useAdminFormContributions } from '@endora-commerce/admin-kit/zones';
import {
  PRODUCT_FIELD_SET,
  PRODUCT_FORMS,
  PRODUCT_NAME_MAX,
  type EditorSaveSessionHandle,
  type ExtensionAttributes,
  type ScopeRef,
} from '@endora-commerce/contracts';
import { useProductContentForm, type ProductDeclaredForm } from './content-form.js';
import { EditorField, globalOnlyView, useProductEditor } from './editor-context.js';
import { SelectControl, TextControl, TextareaControl, WindowControl, type WindowValue } from './scoped-controls.js';
import { ProductAttributesTab } from '../ProductAttributesTab.js';
import { ProductUrlRedirects } from '../ProductUrlRedirects.js';
import {
  ATTRIBUTE_FAMILY,
  attributeCodeOf,
  attributeMemberKey,
  attributeMemberNotice,
  type AttributeLookup,
} from '../../lib/product-form-members.js';
import { PRODUCT_FORM_SECTION_TABS, keepWithinTabs, type ProductEditorFormTab } from '../../lib/product-form-tabs.js';
import { pickAttributeLabel } from '../../lib/variant-axes.js';

/**
 * Feature 174 (T095, T100, T102; `contracts/editor-ui.md` §4, §6, §11) — the Details tab at the
 * editor scope: Identity (global only), Content (name, URL key, description), Availability
 * (status, audience, publication window) and Categories (global only). Every field is a
 * `ScopedField`; nothing here saves on its own.
 *
 * `specs/193-admin-form-extensions/` WP-P2 to WP-P5 — Identity ({@link IdentitySection}), Content
 * ({@link ContentSection}), Availability ({@link AvailabilitySection}) and Categories
 * ({@link CategoriesSection}) are laid out by the declared form `product.edit`, as the Media tab's
 * section is from WP-P6 (`ProductEditor.tsx`); a position moves a field within its tab only
 * (D-300.82, {@link FormLayoutTabNotice}).
 *
 * The URL key renders here, outside the `product.editor.seo` zone, so it stays when `seo` is
 * off (§11).
 */

export interface DetailsTabProps {
  attributeSets: ReadonlyArray<{ id: string; code: string; isSystem: boolean }>;
  categories: ReadonlyArray<{ id: string; parentCategoryId: string | null; name: Record<string, string>; slug: string; sortOrder: number }>;
  categoriesLoading: boolean;
  /** The category or attribute-set list could not be read: shown as an error with a retry. */
  referenceError?: boolean;
  onRetryReference?: () => void;
}

type Audience = { visibility: 'public' | 'logged_in_only' | 'organization_restricted'; allowedOrganizationIds: string[] };
const VISIBILITIES = ['public', 'logged_in_only', 'organization_restricted'] as const;

export function DetailsTab({
  attributeSets,
  categories,
  categoriesLoading,
  referenceError = false,
  onRetryReference,
}: DetailsTabProps): ReactNode {
  const t = useTranslation('catalog');
  const ctx = useProductEditor();
  if (!ctx.state.data) return null;

  return (
    <div className="space-y-(--section-gap)">
      <AdminZone name="product.editor.details.before" props={{ productId: ctx.productId, saveSession: ctx.saveSession }} />

      {referenceError ? (
        <Alert variant="destructive" data-testid="product-reference-error">
          <AlertDescription>
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex-1">{t('productEditor.reference.error')}</span>
              {onRetryReference ? (
                <Button type="button" variant="outline" size="sm" className="max-lg:min-h-11" onClick={onRetryReference}>
                  {t('productEditor.reference.retry')}
                </Button>
              ) : null}
            </div>
          </AlertDescription>
        </Alert>
      ) : null}

      <FormLayoutTabNotice tab="details" />

      <IdentitySection attributeSets={attributeSets} referenceError={referenceError} />

      <ContentSection />

      <AvailabilitySection />

      <CategoriesSection categories={categories} categoriesLoading={categoriesLoading} referenceError={referenceError} />
    </div>
  );
}

/**
 * The section's items take part in the editor's field grid as if they were its own children:
 * `DeclaredFormSection`'s wrapper is `display: contents`, so each `EditorField` stays one subgrid
 * item of `ScopedFieldGrid` with the grid's spacing, and the URL redirects keep their place after
 * the description.
 */
const IN_FIELD_GRID = 'contents space-y-0 [&>*]:pb-3';

/** What the Identity section's attribute-set renderer reads of the tab: the set list, and whether it failed. */
interface IdentityReference {
  readonly attributeSets: DetailsTabProps['attributeSets'];
  readonly referenceError: boolean;
}

const IdentityReferenceContext = createContext<IdentityReference>({ attributeSets: [], referenceError: false });

/**
 * `specs/193-admin-form-extensions/` WP-P4, T063 (FR-121, FR-122; `product-editor-adoption.md`
 * §3) — the *Identity* section is the section `identity` of the declared form `product.edit`
 * (`type`, `attributeSetId`), laid out as {@link ContentSection} is: each renderer is the field's
 * existing global-only `EditorField`, with its view and notes exactly as before, handed the
 * effective label, help and read-only state, and a module's slot field sits at its anchor.
 *
 * The SKU is no key of the product field set (contract §1): it renders first, outside the form,
 * as the URL redirects do in Content, accepts no override, and keeps the section shown whatever
 * the form hides. The section mounts no zone, and never did. With no override and no slot it is
 * unchanged (P-1).
 */
function IdentitySection({ attributeSets, referenceError }: IdentityReference): ReactNode {
  const t = useTranslation('catalog');
  const ctx = useProductEditor();
  const { declared } = useProductContentForm();
  const product = ctx.state.data?.product;
  if (!product) return null;

  return (
    <IdentityReferenceContext.Provider value={{ attributeSets, referenceError }}>
      <DeclaredFormProvider form={PRODUCT_FORMS.edit} declared={declared}>
        <EditorSection title={t('productEditor.section.identity')}>
          <SectionSlotStatus section="identity" />
          <ScopedFieldGrid>
            <EditorField<string>
              fieldPath="product:sku"
              label={t('productEditor.field.sku')}
              view={globalOnlyView(product.sku, true)}
              globalOnly
              required
              render={(p): ReactNode => <TextControl {...p} mono maxLength={255} />}
            />
            <DeclaredFormSection section="identity" className={IN_FIELD_GRID} />
          </ScopedFieldGrid>
        </EditorSection>
      </DeclaredFormProvider>
    </IdentityReferenceContext.Provider>
  );
}

/** `type` — fixed at create, so always shown read-only, with its note at Global, as before. */
function TypeField({ declared }: { declared: DeclaredFieldInputProps }): ReactNode {
  const t = useTranslation('catalog');
  const ctx = useProductEditor();
  const type = ctx.state.data?.product.type;
  if (type === undefined) return null;
  return (
    <EditorField<string>
      fieldPath="product:type"
      label={t('productEditor.field.type')}
      {...presentation(declared)}
      view={globalOnlyView(t(`productEditor.type.${type}`))}
      globalOnly
      note={ctx.state.scope.level === 'global' ? t('productEditor.field.type.fixed') : undefined}
      render={(p): ReactNode => <Input {...p.inputProps} readOnly value={p.value ?? ''} />}
    />
  );
}

/** `attributeSetId` — the set select, named from the tab's list; the current set stays selectable when the list failed. */
function AttributeSetField({ declared }: { declared: DeclaredFieldInputProps }): ReactNode {
  const t = useTranslation('catalog');
  const { attributeSets, referenceError } = useContext(IdentityReferenceContext);
  const product = useProductEditor().state.data?.product;
  if (!product) return null;
  return (
    <EditorField<string>
      fieldPath="product:attributeSetId"
      label={t('productEditor.field.attributeSet')}
      {...presentation(declared)}
      view={globalOnlyView(product.attributeSetId, true)}
      globalOnly
      required
      render={(p): ReactNode => (
        <SelectControl
          {...p}
          options={[
            ...attributeSets.map((s) => ({
              value: s.id,
              label: `${s.code}${s.isSystem ? t('productEditor.attributeSet.systemSuffix') : ''}`,
            })),
            // The list could not be read: keep the current set selectable rather than blank.
            ...(referenceError && p.value && !attributeSets.some((s) => s.id === p.value)
              ? [{ value: p.value, label: t('productEditor.attributeSet.unlisted') }]
              : []),
          ]}
        />
      )}
    />
  );
}

/** What the Categories section's renderer reads of the tab: the category tree, whether it is loading, and whether it failed. */
interface CategoriesReference {
  readonly categories: DetailsTabProps['categories'];
  readonly categoriesLoading: boolean;
  readonly referenceError: boolean;
}

const CategoriesReferenceContext = createContext<CategoriesReference>({ categories: [], categoriesLoading: false, referenceError: false });

/**
 * `specs/193-admin-form-extensions/` WP-P5, T063 (FR-121, FR-122; `product-editor-adoption.md`
 * §3) — the *Categories* section is the section `categories` of the declared form `product.edit`
 * (`categories`), laid out as {@link AvailabilitySection} is: its renderer is the field's existing
 * global-only `EditorField` — the category tree picker at Global, the Global categories named
 * read-only below it — with its view and its `product.editor.field.after` note exactly as before,
 * handed the effective label, help and read-only state, and a module's slot field sits at its
 * anchor. The tree reaches the renderer through a module-local context, as the attribute sets
 * reach Identity's. A section left with no visible field and no slot is not shown, its heading
 * included. With no override and no slot it is unchanged (P-1).
 */
function CategoriesSection(reference: CategoriesReference): ReactNode {
  const t = useTranslation('catalog');
  const { declared } = useProductContentForm();

  return (
    <CategoriesReferenceContext.Provider value={reference}>
      <DeclaredFormProvider form={PRODUCT_FORMS.edit} declared={declared}>
        <DeclaredFormSection
          section="categories"
          className={IN_FIELD_GRID}
          frame={(content): ReactNode => (
            <EditorSection title={t('productEditor.section.categories')}>
              <SectionSlotStatus section="categories" />
              <ScopedFieldGrid>{content}</ScopedFieldGrid>
            </EditorSection>
          )}
        />
      </DeclaredFormProvider>
    </CategoriesReferenceContext.Provider>
  );
}

/** `categories` — the tree picker, global only; each category named in the admin's language when read-only. */
function CategoriesField({ declared }: { declared: DeclaredFieldInputProps }): ReactNode {
  const t = useTranslation('catalog');
  const adminLanguage = useContext(AppLanguageContext)?.language ?? 'en';
  const { categories, categoriesLoading, referenceError } = useContext(CategoriesReferenceContext);
  const ctx = useProductEditor();
  const product = ctx.state.data?.product;
  if (!product) return null;
  // Feature 180 — the editor's save session rides on every product-editor zone but SEO.
  const zoneProps = { productId: ctx.productId, fieldPath: 'categories', scope: ctx.state.scope, languageCodes: null, saveSession: ctx.saveSession };
  const categoryName = (id: string): string => {
    const category = categories.find((c) => c.id === id);
    if (!category) return id.slice(0, 8);
    // The admin's language first ("pl" reads "pl-PL"), then any name, then the slug.
    const own = Object.entries(category.name).find(([code]) => code === adminLanguage || code.split('-')[0] === adminLanguage);
    return own?.[1] ?? Object.values(category.name)[0] ?? category.slug;
  };
  return (
    <EditorField<string[]>
      fieldPath="product:categoryIds"
      label={t('productEditor.section.categories')}
      {...presentation(declared)}
      view={globalOnlyView(product.categoryIds)}
      globalOnly
      wide
      note={<AdminZone name="product.editor.field.after" props={zoneProps} />}
      render={(p): ReactNode =>
        p.readOnly ? (
          <Input {...p.inputProps} readOnly value={(p.value ?? []).map(categoryName).join('; ')} />
        ) : (
          <div
            id={p.inputProps.id}
            role="group"
            aria-labelledby={`${p.inputProps.id}-label`}
            tabIndex={-1}
            aria-describedby={p.inputProps['aria-describedby']}
          >
            <CategoryTreePicker
              categories={[...categories]}
              selectedIds={p.value ?? []}
              onChange={(ids: string[]): void => p.onChange(ids)}
              loading={categoriesLoading}
              error={referenceError ? t('productEditor.reference.categoriesUnavailable') : null}
            />
          </div>
        )
      }
    />
  );
}

/**
 * `specs/193-admin-form-extensions/` WP-P2, T063 (FR-121, FR-122; `product-editor-adoption.md`
 * §3) — the *Content* section (`name`, `urlKey`, `description`) is the section `content` of the
 * declared form `product.edit`. The form lays the fields out with the effective overrides — a
 * relabelled, explained, moved, hidden or locked field — and the slot fields of present modules at
 * their anchors; each renderer is the field's existing `EditorField`, with its scope, inheritance,
 * view and `product.editor.field.after` note exactly as before, handed the effective label, help
 * and read-only state. With no override and no slot the section is unchanged (P-1).
 *
 * The form is the editor's (`content-form.tsx`): a slot field's value is the product's, written
 * by `product.update` at Global with the editor's one Save (FR-127). Below Global the slot fields
 * show it read-only, and a failed read of them is said with a retry, in each section that holds
 * one ({@link SectionSlotStatus}). A discarded slot change is said here, once for the form.
 */
function ContentSection(): ReactNode {
  const t = useTranslation('catalog');
  const ctx = useProductEditor();
  const { declared } = useProductContentForm();

  return (
    <DeclaredFormProvider form={PRODUCT_FORMS.edit} declared={declared}>
      <EditorSection title={t('productEditor.section.content')}>
        {/* A slot change discarded with its module, said outside the slot that left. */}
        <DeclaredFormNotices />
        <SectionSlotStatus section="content" />
        <ScopedFieldGrid>
          <DeclaredFormSection section="content" className={IN_FIELD_GRID} />
          <ProductUrlRedirects productId={ctx.productId} version={ctx.state.version} canWrite={!ctx.readOnly} />
        </ScopedFieldGrid>
      </EditorSection>
    </DeclaredFormProvider>
  );
}

/**
 * `specs/193-admin-form-extensions/` WP-P3, T063 (FR-121, FR-122; `product-editor-adoption.md`
 * §3) — the *Availability* section (`status`, `audience`, `window`) is the section `availability`
 * of the declared form `product.edit`, laid out as {@link ContentSection} is: each renderer is the
 * field's existing `EditorField`, with its scope, inheritance, view and notes exactly as before,
 * handed the effective label, help and read-only state, and a module's slot field sits at its
 * anchor. The section mounts no zone, and never did. A section left with no visible field and no
 * slot is not shown, its heading included. With no override and no slot it is unchanged (P-1).
 */
function AvailabilitySection(): ReactNode {
  const t = useTranslation('catalog');
  const { declared } = useProductContentForm();

  return (
    <DeclaredFormProvider form={PRODUCT_FORMS.edit} declared={declared}>
      <DeclaredFormSection
        section="availability"
        className={IN_FIELD_GRID}
        frame={(content): ReactNode => (
          <EditorSection title={t('productEditor.section.availability')}>
            <SectionSlotStatus section="availability" />
            <ScopedFieldGrid>{content}</ScopedFieldGrid>
          </EditorSection>
        )}
      />
    </DeclaredFormProvider>
  );
}

/**
 * What an adopted section says about the slot fields it holds (FR-127): that their read failed,
 * with a retry, and, below Global, that they have one value for every scope. Nothing when the
 * section holds no slot field: a slot anchored in another section is spoken of there.
 */
function SectionSlotStatus({ section }: { section: string }): ReactNode {
  const t = useTranslation('catalog');
  const ctx = useProductEditor();
  const { declared, slotRead, retrySlotRead } = useProductContentForm();
  const holdsSlot = declared.sections.some((laid) => laid.key === section && laid.items.some((item) => item.kind === 'slot'));
  if (slotRead === 'none' || !holdsSlot) return null;
  return (
    <>
      {slotRead === 'failed' ? (
        <Alert variant="destructive" data-testid="product-slot-read-error">
          <AlertDescription>
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex-1">{t('productEditor.slots.readFailed')}</span>
              <Button type="button" variant="outline" size="sm" className="max-lg:min-h-11" onClick={retrySlotRead}>
                {t('productEditor.reference.retry')}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}
      {ctx.state.scope.level !== 'global' ? (
        <p className="m-0 text-sm text-muted-foreground" data-testid="product-slot-global-note">
          {t('productEditor.slots.globalOnly')}
        </p>
      ) : null}
    </>
  );
}

/** The renderer seam (`product-editor-adoption.md` §3): the effective label, help and read-only state, for `EditorField`. */
function presentation(p: DeclaredFieldInputProps): { labelOverride: string | undefined; helpOverride: string | undefined; presentationReadOnly: boolean } {
  return { labelOverride: p.labelOverride, helpOverride: p.helpOverride, presentationReadOnly: p.readOnly };
}

/** The statuses the editor sets, each with its label key. */
const STATUSES = [
  ['active', 'productEditor.statusValue.active'],
  ['inactive', 'productEditor.statusValue.inactive'],
] as const;

/**
 * `status` — the editor's own field, with its notes (the archived note included) as before.
 *
 * Issue #2114 (`field-rules.md` §1, §6): a deployment's tightened status (`validation.options`,
 * served on the effective form) is what the select offers, so a value the rule refuses is not a
 * choice. The value the field holds stays in the list while it is selected — the select must not
 * misstate a value stored before the rule — and saving it unchanged is no change the rule holds.
 */
function StatusField({ declared }: { declared: DeclaredFieldInputProps }): ReactNode {
  const t = useTranslation('catalog');
  const archived = useProductEditor().state.data?.product.archivedAt;
  const { form } = useEffectiveForm(PRODUCT_FORMS.edit.id);
  const allowed = form?.fields.find((field) => field.key === 'status')?.validation?.options;
  return (
    <EditorField<string>
      fieldPath="status"
      label={t('productEditor.field.status')}
      {...presentation(declared)}
      note={
        <>
          {t('productEditor.field.status.help')}
          {archived ? <> {t('productEditor.field.status.archivedNote')}</> : null}
        </>
      }
      help={t('productEditor.field.status.helpTip')}
      render={(p): ReactNode => (
        <SelectControl
          {...p}
          options={STATUSES.filter(([value]) => allowed === undefined || allowed.includes(value) || value === p.value).map(([value, label]) => ({
            value,
            label: t(label),
          }))}
        />
      )}
    />
  );
}

/** `audience` — the visibility and, for a restricted audience, the organizations, named from the read. */
function AudienceField({ declared }: { declared: DeclaredFieldInputProps }): ReactNode {
  const t = useTranslation('catalog');
  const organizations = useProductEditor().state.data?.organizations ?? [];
  const orgName = new Map(organizations.map((o) => [o.id, o.name]));
  return (
    <EditorField<Audience>
      fieldPath="audience"
      label={t('productEditor.field.visibility')}
      {...presentation(declared)}
      render={(p): ReactNode => <AudienceControl {...p} orgName={orgName} />}
    />
  );
}

/** `window` — the publication window. */
function WindowField({ declared }: { declared: DeclaredFieldInputProps }): ReactNode {
  const t = useTranslation('catalog');
  return (
    <EditorField<WindowValue>
      fieldPath="window"
      label={t('productEditor.field.publishWindow')}
      {...presentation(declared)}
      wide
      emptyMeaning={t('productEditor.emptyMeaning.noLimit')}
      note={t('productEditor.field.publishWindow.help')}
      help={t('productEditor.field.publishWindow.helpTip')}
      render={(p): ReactNode => (
        <WindowControl {...p} fromLabel={t('productEditor.field.publishFrom')} untilLabel={t('productEditor.field.publishUntil')} />
      )}
    />
  );
}

const NO_VALUES: Readonly<Record<string, unknown>> = {};
const IGNORE_CHANGE = (): void => undefined;

/**
 * WP-P7a (D-300.86) — whether each attribute code a served member entry names, and the product
 * does not carry, still exists: `GET …/attributes/:code`, once per code for the editor's life,
 * whatever tab is shown and however often the effective forms answer. A `404` is `missing`; any
 * other failure is `unknown`, which the notice never reports. No request while every named member
 * is live, which is the case with no member override.
 */
function useAttributeLookups(keys: readonly string[]): ReadonlyMap<string, AttributeLookup> {
  const [lookups, setLookups] = useState<ReadonlyMap<string, AttributeLookup>>(() => new Map());
  // A ref, not state: StrictMode's second effect run must not ask again, and an answer that
  // arrives after a re-render is still this session's.
  const asked = useRef(new Set<string>());
  const joined = keys.join('\n');
  useEffect(() => {
    for (const key of keys) {
      if (asked.current.has(key)) continue;
      asked.current.add(key);
      const answer = (lookup: AttributeLookup): void => setLookups((current) => new Map(current).set(key, lookup));
      apiClient.get(`/api/v1/admin/catalog/attributes/${encodeURIComponent(attributeCodeOf(key))}`).then(
        () => answer('present'),
        (error: unknown) => answer(error instanceof ApiError && error.status === 404 ? 'missing' : 'unknown'),
      );
    }
    // `joined` stands for `keys`, whose identity changes on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joined]);
  return lookups;
}

export interface ProductContentFormOptions {
  readonly productId: string;
  readonly scope: ScopeRef;
  readonly saveSession: EditorSaveSessionHandle;
  /** The operator may not write the product. */
  readonly readOnly: boolean;
  /** The slot values the editor read (`?extensions=`), or `null` while none is in. */
  readonly extensions: ExtensionAttributes | null;
  readonly extensionsFailed: boolean;
  /**
   * WP-P6 (D-300.81) — the Media section's renderers. Each returns its key's
   * `product.editor.field.after` mount, then the whole section's component; they are the editor
   * page's, where those two mounts have always been (P-2).
   */
  readonly media: { readonly gallery: DeclaredFieldRenderer; readonly attachments: DeclaredFieldRenderer };
  /**
   * WP-P7a (D-300.86) — the codes of the attributes the product carries (the read's
   * `data.attributes`, in set order), or `null` until it is read: the attribute family's live
   * members. Nothing is looked up while it is `null`.
   */
  readonly attributeCodes: readonly string[] | null;
}

/**
 * The form's controller. Slot fields are written at Global only (FR-127), so below Global they
 * show the product's values read-only; so do they while their read has not answered, never an
 * empty value a Save could overwrite a stored one with.
 */
export function useProductContentFormController(options: ProductContentFormOptions): ProductDeclaredForm {
  const t = useTranslation('catalog');
  const { scope } = options;
  // Feature 180 — the editor's save session rides on every product-editor zone but SEO.
  const zoneProps = (fieldPath: string) => ({
    productId: options.productId,
    fieldPath,
    scope,
    languageCodes: null,
    saveSession: options.saveSession,
  });
  const laidOut = useDeclaredForm({
    form: PRODUCT_FORMS.edit,
    fieldSet: PRODUCT_FIELD_SET,
    recordId: options.productId,
    values: NO_VALUES,
    initialValues: NO_VALUES,
    onChange: IGNORE_CHANGE,
    readOnly: options.readOnly,
    slotsReadOnly: scope.level !== 'global' || options.extensions === null,
    extensions: options.extensions,
    extensionsFailed: options.extensionsFailed,
    render: {
      name: {
        field: (p): ReactNode => (
          <EditorField<string>
            fieldPath="name"
            label={t('productEditor.field.name')}
            labelOverride={p.labelOverride}
            helpOverride={p.helpOverride}
            presentationReadOnly={p.readOnly}
            textField
            note={<AdminZone name="product.editor.field.after" props={zoneProps('name')} />}
            render={(control): ReactNode => <TextControl {...control} maxLength={PRODUCT_NAME_MAX} />}
          />
        ),
      },
      urlKey: {
        field: (p): ReactNode => (
          <EditorField<string>
            fieldPath="urlKey"
            label={t('productEditor.field.urlKey')}
            labelOverride={p.labelOverride}
            helpOverride={p.helpOverride}
            presentationReadOnly={p.readOnly}
            note={scope.level === 'global' ? t('productEditor.field.urlKey.help') : undefined}
            render={(control): ReactNode => <TextControl {...control} mono />}
          />
        ),
      },
      description: {
        field: (p): ReactNode => (
          <EditorField<string>
            fieldPath="description"
            label={t('productEditor.field.description')}
            labelOverride={p.labelOverride}
            helpOverride={p.helpOverride}
            presentationReadOnly={p.readOnly}
            textField
            wide
            emptyMeaning={t('productEditor.emptyMeaning.nothingShown')}
            note={<AdminZone name="product.editor.field.after" props={zoneProps('description')} />}
            render={(control): ReactNode => <TextareaControl {...control} rows={4} />}
          />
        ),
      },
      // WP-P3 (T063): the Availability section.
      status: { field: (p): ReactNode => <StatusField declared={p} /> },
      audience: { field: (p): ReactNode => <AudienceField declared={p} /> },
      window: { field: (p): ReactNode => <WindowField declared={p} /> },
      // WP-P4 (T063): the Identity section.
      type: { field: (p): ReactNode => <TypeField declared={p} /> },
      attributeSetId: { field: (p): ReactNode => <AttributeSetField declared={p} /> },
      // WP-P5 (T063): the Categories section.
      categories: { field: (p): ReactNode => <CategoriesField declared={p} /> },
      // WP-P6 (T063): the Media section.
      gallery: options.media.gallery,
      attachments: options.media.attachments,
      // WP-P7a (T066): the Attributes tab. The grid and its member mounts stay in
      // `ProductAttributesTab.tsx` (P-2); the family's label and help are its heading (D-300.89).
      'attributeValues.*': {
        field: (p): ReactNode => <ProductAttributesTab labelOverride={p.labelOverride} helpOverride={p.helpOverride} />,
      },
    },
  });
  // D-300.82: a position moves a field within its tab only.
  const { sections, kept } = keepWithinTabs(PRODUCT_FORMS.edit, laidOut.sections);

  // WP-P7a (D-300.85 to D-300.87): the attribute family's members.
  const { form: effective } = useEffectiveForm(PRODUCT_FORMS.edit.id);
  const codes = options.attributeCodes;
  const live = useMemo(() => (codes === null ? null : codes.map(attributeMemberKey)), [codes === null ? null : codes.join('\n')]); // eslint-disable-line react-hooks/exhaustive-deps
  const family = declaredFamilyMembers({ effective, family: ATTRIBUTE_FAMILY, live: live ?? [] });
  const lookups = useAttributeLookups(live === null ? [] : family.unresolved);
  const notice = attributeMemberNotice({ members: effective?.members, live: live ?? [], lookups });
  return { ...laidOut, sections, keptOnTab: kept, attributeMembers: { keys: family.keys, entries: family.entries, notice } };
}

/** The editor's own name of each key, for the notice of a move it did not follow. */
const KEY_LABELS: Readonly<Record<string, string>> = {
  type: 'productEditor.field.type',
  attributeSetId: 'productEditor.field.attributeSet',
  name: 'productEditor.field.name',
  urlKey: 'productEditor.field.urlKey',
  description: 'productEditor.field.description',
  status: 'productEditor.field.status',
  audience: 'productEditor.field.visibility',
  window: 'productEditor.field.publishWindow',
  categories: 'productEditor.section.categories',
  gallery: 'productEditor.gallery.title',
  attachments: 'productEditor.attachments.title',
  // WP-P7a: the attribute family is the Attributes tab, so a move of it is said by that name.
  'attributeValues.*': 'productEditor.tab.attributes',
};

const DECLARED_TAB = new Map<string, ProductEditorFormTab>(
  PRODUCT_FORMS.edit.sections.flatMap((section) => section.keys.map((key): [string, ProductEditorFormTab] => [key, PRODUCT_FORM_SECTION_TABS[section.key] ?? 'details'])),
);

/** The name an operator knows each section of `product.edit` by: its heading, or its tab where it has none. */
const SECTION_LABELS: Readonly<Record<string, string>> = {
  identity: 'productEditor.section.identity',
  content: 'productEditor.section.content',
  availability: 'productEditor.section.availability',
  categories: 'productEditor.section.categories',
  media: 'productEditor.tab.media',
  attributes: 'productEditor.tab.attributes',
};

/**
 * A slot field's label as the declared form renders it (D-300.17): the operator row's, in the
 * reader's language, else the contribution's own from its module's bundle.
 */
function useSlotLabel(): (wire: string) => string {
  const { t, language } = useTranslationContext();
  const contributions = useAdminFormContributions();
  const { form } = useEffectiveForm(PRODUCT_FORMS.edit.id);
  return (wire) => {
    const row = form?.slots?.find((slot) => slot.key === wire)?.label;
    if (row !== undefined) {
      const text = row.source === 'code' ? t(row.module, row.key) : row.text[language];
      if (text !== undefined) return text;
    }
    const slot = contributions.fields.find((field) => `${field.module}.${field.key}` === wire);
    return slot === undefined ? wire : t(slot.module, slot.labelKey);
  };
}

/**
 * `specs/193-admin-form-extensions/` D-300.82 (FR-128) — the one notice a tab gives of the
 * form-layout moves the editor did not follow, naming each field or slot it kept and the section
 * the layout placed it in: a field of this tab placed on another stays in its own section, and,
 * on Details, a module's field laid out on Media or Attributes is shown after the last Details
 * field. It is there when the tab loads, so it is a static banner, with no live role. Nothing
 * when there is no such move.
 */
export function FormLayoutTabNotice({ tab }: { tab: ProductEditorFormTab }): ReactNode {
  const t = useTranslation('catalog');
  const slotLabel = useSlotLabel();
  const memberLabel = useMemberLabel();
  const { keptOnTab, attributeMembers } = useProductContentForm().declared;
  const section = (key: string): string => (SECTION_LABELS[key] === undefined ? key : t(SECTION_LABELS[key]));
  const fields = keptOnTab.fields.filter((kept) => DECLARED_TAB.get(kept.key) === tab && KEY_LABELS[kept.key] !== undefined);
  const slots = tab === 'details' ? keptOnTab.slots : [];
  // D-300.87: on Attributes, the member overrides and anchors whose attribute no longer exists.
  const missing = tab === 'attributes' ? attributeMembers.notice.missing : [];
  const anchorsMissing = tab === 'attributes' ? attributeMembers.notice.anchorsMissing : [];
  const moved = fields.length > 0 || slots.length > 0;
  const ignored = missing.length > 0 || anchorsMissing.length > 0;
  if (!moved && !ignored) return null;
  return (
    <Alert variant="warning" live="off" data-testid="product-form-layout-notice">
      <AlertDescription>
        {moved ? (
          <>
            <p className="m-0">{t('productEditor.formLayout.withinTab')}</p>
            <ul className="list-disc pl-5">
              {fields.map((kept) => (
                <li key={kept.key}>{t('productEditor.formLayout.keptOnTab', { field: t(KEY_LABELS[kept.key]!), section: section(kept.placedIn) })}</li>
              ))}
              {slots.map((kept) => (
                <li key={kept.key}>{t('productEditor.formLayout.slotOnDetails', { field: slotLabel(kept.key), section: section(kept.placedIn) })}</li>
              ))}
            </ul>
          </>
        ) : null}
        {ignored ? (
          <>
            <p className="m-0">{t('productEditor.formLayout.membersIgnored')}</p>
            <ul className="list-disc pl-5">
              {missing.map((key) => (
                <li key={key}>{t('productEditor.formLayout.memberMissing', { key: attributeCodeOf(key) })}</li>
              ))}
              {anchorsMissing.map(({ member, anchor }) => (
                <li key={`${member}\n${anchor}`}>
                  {t('productEditor.formLayout.memberAnchorMissing', { field: memberLabel(member), key: attributeCodeOf(anchor) })}
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

/**
 * A live attribute member's label as the Attributes tab renders it: the served entry's, in the
 * reader's language, else the attribute definition's.
 */
function useMemberLabel(): (key: string) => string {
  const { t, language } = useTranslationContext();
  const adminLanguage = useContext(AppLanguageContext)?.language ?? 'en';
  const ctx = useProductEditor();
  const { attributeMembers } = useProductContentForm().declared;
  return (key) => {
    const served = effectiveTextOf(attributeMembers.entries.get(key)?.label, t, language);
    if (served !== undefined) return served;
    const code = attributeCodeOf(key);
    const attribute = ctx.state.data?.attributes.find((candidate) => candidate.key === code);
    return attribute === undefined ? code : pickAttributeLabel(attribute.label, code, adminLanguage);
  };
}

/** Audience: the visibility select and, for a restricted audience, the organizations. */
function AudienceControl(props: ScopedFieldControlProps<Audience> & { orgName: Map<string, string> }): ReactNode {
  const t = useTranslation('catalog');
  const value = props.value ?? { visibility: 'public', allowedOrganizationIds: [] };
  const visibilityLabel = (v: string): string => t(`productEditor.visibility.${v}`);
  if (props.readOnly) {
    const orgs = value.allowedOrganizationIds.map((id) => props.orgName.get(id) ?? id.slice(0, 8)).join(', ');
    return (
      <Input
        {...props.inputProps}
        readOnly
        value={value.visibility === 'organization_restricted' && orgs ? `${visibilityLabel(value.visibility)}: ${orgs}` : visibilityLabel(value.visibility)}
      />
    );
  }
  return (
    <div className="space-y-2">
      <SelectControl
        value={value.visibility}
        readOnly={false}
        inputProps={props.inputProps}
        options={VISIBILITIES.map((v) => ({ value: v, label: visibilityLabel(v) }))}
        onChange={(next): void =>
          props.onChange({ ...value, visibility: (next ?? 'public') as Audience['visibility'] })
        }
      />
      {value.visibility === 'organization_restricted' ? (
        <OrganizationPickerMulti
          id={`${props.inputProps.id}-orgs`}
          value={value.allowedOrganizationIds}
          selectedLabels={Object.fromEntries([...props.orgName].map(([id, name]) => [id, { name }]))}
          onChange={(ids: string[]): void => props.onChange({ ...value, allowedOrganizationIds: ids })}
          placeholder={t('productEditor.scopeControls.audience.organizationsPlaceholder')}
          emptyMessage={t('productEditor.scopeControls.audience.organizationsEmpty')}
          ariaLabel={t('productEditor.scopeControls.audience.organizationsAria')}
        />
      ) : null}
    </div>
  );
}
