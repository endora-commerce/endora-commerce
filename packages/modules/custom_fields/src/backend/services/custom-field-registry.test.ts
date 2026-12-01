import { describe, expect, it } from 'vitest';
import {
  customerInputSurfacesOf,
  SUPPORTED_ENTITIES,
  SUPPORTED_ENTITY_TYPES,
} from './custom-field-registry.js';

/**
 * The registry markers of `specs/157-custom-fields-list-filters/` (data-model
 * §2): which entity types offer the list-filter option, and which follow an
 * owner module.
 */
describe('custom-field registry', () => {
  // Issue #1903 — the Organizations and Customers lists take them too.
  it('offers the list-filter option on exactly order, organization, customer, quote_request, opportunity, project and task', () => {
    const offering = SUPPORTED_ENTITY_TYPES.filter((type) => SUPPORTED_ENTITIES[type].listFilter === true);
    expect([...offering].sort()).toEqual([
      'customer',
      'opportunity',
      'order',
      'organization',
      'project',
      'quote_request',
      'task',
    ]);
  });

  it('names the owner of quote_request, opportunity, project and task, and of no other type', () => {
    expect(SUPPORTED_ENTITIES.quote_request.ownerModuleId).toBe('quote_requests');
    expect(SUPPORTED_ENTITIES.opportunity.ownerModuleId).toBe('crm');
    // `specs/163-projects-and-tasks/` research R-18.
    expect(SUPPORTED_ENTITIES.project.ownerModuleId).toBe('projects');
    expect(SUPPORTED_ENTITIES.project.orgOwned).toBe(true);
    const owned = SUPPORTED_ENTITY_TYPES.filter((type) => SUPPORTED_ENTITIES[type].ownerModuleId !== undefined);
    // `specs/165-task-management/` research R-8.
    expect(SUPPORTED_ENTITIES.task.ownerModuleId).toBe('tasks');
    expect(SUPPORTED_ENTITIES.task.orgOwned).toBe(false);
    // Issue #2005 — a note follows the module its parent belongs to.
    expect(SUPPORTED_ENTITIES.opportunity_note.ownerModuleId).toBe('crm');
    expect(SUPPORTED_ENTITIES.project_note.ownerModuleId).toBe('projects');
    expect([...owned].sort()).toEqual(['opportunity', 'opportunity_note', 'project', 'project_note', 'quote_request', 'task']);
  });

  // Issue #2005 — a note is a plain host: no list of notes to filter, nothing
  // carried to or from it, no buyer form and no Page Builder document.
  it('offers no marker on the two note types', () => {
    for (const type of ['opportunity_note', 'project_note'] as const) {
      const meta = SUPPORTED_ENTITIES[type];
      expect(meta.orgOwned).toBe(true);
      expect(meta.listFilter).toBeUndefined();
      expect(meta.carryTargets).toBeUndefined();
      expect(meta.customerInputSurfaces).toBeUndefined();
      expect(meta.pageBuilderValues).toBeUndefined();
      expect(meta.managedBy).toBeUndefined();
    }
    expect(SUPPORTED_ENTITIES.opportunity_note.labelKey).toBe('customFields.entity.opportunityNote');
    expect(SUPPORTED_ENTITIES.project_note.labelKey).toBe('customFields.entity.projectNote');
  });

  // `specs/162-custom-fields-value-carry/` data-model §1.1 — the carry pairs.
  it('offers carry targets on exactly quote_request, order and opportunity', () => {
    expect(SUPPORTED_ENTITIES.quote_request.carryTargets).toEqual(['order', 'opportunity']);
    expect(SUPPORTED_ENTITIES.order.carryTargets).toEqual(['opportunity']);
    expect(SUPPORTED_ENTITIES.opportunity.carryTargets).toEqual(['quote_request', 'order']);
    const carrying = SUPPORTED_ENTITY_TYPES.filter((type) => SUPPORTED_ENTITIES[type].carryTargets !== undefined);
    expect([...carrying].sort()).toEqual(['opportunity', 'order', 'quote_request']);
  });

  it('never offers a type as its own carry target', () => {
    for (const type of SUPPORTED_ENTITY_TYPES) {
      expect(SUPPORTED_ENTITIES[type].carryTargets ?? []).not.toContain(type);
    }
  });

  it('keeps product host-managed', () => {
    expect(SUPPORTED_ENTITIES.product.managedBy?.moduleId).toBe('catalog');
  });
  // `specs/175-buyer-input-custom-fields/` research R-2, FR-002.
  // `organization.account` — the buyer's company page edits the Organization's values only.
  it('offers registration on organization and customer, and the account page on organization only', () => {
    expect(customerInputSurfacesOf('organization')).toEqual(['organization.register', 'organization.account']);
    expect(customerInputSurfacesOf('customer')).toEqual(['organization.register']);
    for (const type of SUPPORTED_ENTITY_TYPES) {
      if (type === 'organization' || type === 'customer') continue;
      expect(customerInputSurfacesOf(type)).toEqual([]);
    }
  });

  it('answers no input surface for a type the registry does not hold', () => {
    expect(customerInputSurfacesOf('invoice')).toEqual([]);
  });
});
