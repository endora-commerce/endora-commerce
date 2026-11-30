/**
 * `specs/193-admin-form-extensions/` D-300.60 (T131) — when a deployment's
 * field rule refuses the Opportunity a placed document is owed, the
 * Organization's default Sales Rep is told through the assignment notice's
 * channel: a bell entry about the document, by its kind and number, leading to
 * *New opportunity* for it.
 */
import { describe, expect, it } from 'vitest';
import type { CrmNotification } from './crm-notifier.js';
import { OpportunityAssignmentService, type OpportunityAssignmentServiceDeps } from './opportunity-assignment-service.js';

const ORG = '00000000-0000-4000-8000-0000001931a1';
const REP = '00000000-0000-4000-8000-0000001931a2';
const ORDER = '00000000-0000-4000-8000-0000001931a3';

function service(reach = true) {
  const sent: CrmNotification[] = [];
  const assignment = new OpportunityAssignmentService({
    notifier: {
      notify: async (notification: CrmNotification) => {
        sent.push(notification);
        return 'recorded';
      },
    },
    canReach: async () => reach,
  } as unknown as OpportunityAssignmentServiceDeps);
  return { assignment, sent };
}

describe('the refusal notice of an automatic creation (D-300.60)', () => {
  it('tells the default Sales Rep about the document, and links New opportunity for it', async () => {
    const { assignment, sent } = service();
    await assignment.notifyAutomaticCreationRefused({
      organizationId: ORG,
      assignedAdminUserId: REP,
      document: { kind: 'order', id: ORDER, number: 'ZAM/2026/000193' },
    });
    expect(sent).toEqual([
      expect.objectContaining({
        kind: 'opportunity_auto_create_refused',
        targetAdminUserId: REP,
        documentKind: 'order',
        documentId: ORDER,
        documentNumber: 'ZAM/2026/000193',
        organizationId: ORG,
        title: 'No opportunity was created for ZAM/2026/000193',
      }),
    ]);
    expect(sent[0]).not.toHaveProperty('opportunityId');
  });

  it('tells nobody when there is no Sales Rep, or one who cannot reach the Organization', async () => {
    const none = service();
    await none.assignment.notifyAutomaticCreationRefused({ organizationId: ORG, assignedAdminUserId: null, document: { kind: 'order', id: ORDER } });
    expect(none.sent).toEqual([]);
    const unreachable = service(false);
    await unreachable.assignment.notifyAutomaticCreationRefused({ organizationId: ORG, assignedAdminUserId: REP, document: { kind: 'quote_request', id: ORDER } });
    expect(unreachable.sent).toEqual([]);
  });
});
