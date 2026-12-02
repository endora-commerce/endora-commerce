import { describe, expect, it } from 'vitest';
import { MetadataStorage, type EntityMetadata, type EntityProperty } from '@mikro-orm/core';
import { OrganizationJoinRequest } from './organization-join-request.entity.js';

/**
 * `specs/191-membership-join-requests/` T013 (data-model §1, research R-13,
 * R-31) — what the join-request entity maps. The request is the **target's**
 * record: `@OrgScoped` on `organizationId`, never on the placement. The
 * database half — the partial unique index refused as
 * `ORGANIZATION_JOIN_REQUEST_OPEN`, and the placement and granted role set
 * iff approved — is `backend/test/integration/organizations/join-request-storage.test.ts`.
 */
function decoratedMetadataOf(cls: object): EntityMetadata {
  return (cls as Record<symbol, EntityMetadata>)[MetadataStorage.META_SYMBOL]!;
}

const meta = decoratedMetadataOf(OrganizationJoinRequest);
const properties = meta.properties as unknown as Record<string, EntityProperty | undefined>;

describe('OrganizationJoinRequest [unit]', () => {
  it('maps organization_join_requests with the columns of data-model §1', () => {
    expect(meta.tableName ?? meta.collection).toBe('organization_join_requests');
    expect(Object.keys(properties).sort()).toEqual(
      [
        'id',
        'organizationId',
        'customerAccountId',
        'state',
        'origin',
        'routing',
        'operatorReason',
        'requestedTaxId',
        'requestedName',
        'note',
        'salesChannelId',
        'language',
        'decidedAt',
        'decidedByKind',
        'decidedById',
        'rejectionReason',
        'placementOrganizationId',
        'grantedOrganizationRoleId',
        'submittedAt',
        'expiresAt',
        'version',
        'createdAt',
        'updatedAt',
      ].sort(),
    );
  });

  it('is org-scoped on the target, and the placement is no tenant anchor', () => {
    const filters = Object.keys(meta.filters ?? {});
    expect(filters).toContain('org');
    expect(filters).not.toContain('customerAccount');
    expect(properties.organizationId).toMatchObject({ type: 'uuid' });
    expect(properties.organizationId?.nullable).toBeFalsy();
    expect(properties.placementOrganizationId).toMatchObject({ type: 'uuid', nullable: true });
  });

  it('bounds the free texts as data-model §1 does', () => {
    expect(properties.requestedName).toMatchObject({ length: 255, nullable: true });
    expect(properties.note).toMatchObject({ length: 500, nullable: true });
    expect(properties.rejectionReason).toMatchObject({ length: 500, nullable: true });
    expect(properties.requestedTaxId).toMatchObject({ length: 32 });
  });

  it('a new request awaits confirmation at version 1, undecided and unplaced', () => {
    const request = new OrganizationJoinRequest();
    expect(request.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(request.state).toBe('awaiting_email_confirmation');
    expect(request.version).toBe(1);
    expect(request.routing ?? null).toBeNull();
    expect(request.decidedAt ?? null).toBeNull();
    expect(request.placementOrganizationId ?? null).toBeNull();
    expect(request.grantedOrganizationRoleId ?? null).toBeNull();
  });
});
