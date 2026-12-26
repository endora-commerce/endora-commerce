import type { ReactNode, RefObject } from 'react';
import { ConfirmWithChoicesDialog } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import { AdminZone } from '@endora-commerce/admin-kit/zones';

export interface RemoveMemberDialogProps {
  readonly organizationId: string;
  readonly organizationName: string;
  readonly member: { readonly id: string; readonly email: string };
  /** Closed with nobody removed. */
  readonly onCancel: () => void;
  /** Closed with the member removed. */
  readonly onRemoved: () => void;
  /** Focused when the dialog closes; the button that opened it goes with the member's row. */
  readonly finalFocusRef: RefObject<HTMLElement | null>;
}

/**
 * The question before a member is removed, and beside it what other modules ask to end with the
 * member's account (`organization.member.remove.choices`, issue #3115).
 */
export function RemoveMemberDialog({
  organizationId,
  organizationName,
  member,
  onCancel,
  onRemoved,
  finalFocusRef,
}: RemoveMemberDialogProps): ReactNode {
  const t = useTranslation('core');
  const own = useTranslation('organizations');
  const { email } = member;
  return (
    <ConfirmWithChoicesDialog
      recordId={member.id}
      hostModule="organizations"
      question={{
        title: own('members.remove.title'),
        message: own('members.remove.message', { email, organization: organizationName }),
        confirmLabel: own('members.remove.confirm'),
        confirmAnywayLabel: own('members.remove.anyway'),
      }}
      partial={{
        title: own('members.remove.partial.title', { email }),
        message: own('members.remove.partial.message'),
        failed: (label, reason) => own('members.remove.partial.failed', { label, reason }),
      }}
      questionsMissing={(modules) =>
        modules === null
          ? own('members.remove.questionsLate')
          : own('members.remove.questionsMissing', { modules: modules.join(', ') })
      }
      actionLabel={own('members.remove.part')}
      action={() =>
        apiClient.delete(`/api/v1/admin/organizations/${organizationId}/members/${member.id}`).then(() => undefined)
      }
      actionFailed={t('organizations.detail.error.remove')}
      choices={({ saveSession, onSettled }) => (
        <AdminZone
          name="organization.member.remove.choices"
          props={{ customerId: member.id, saveSession }}
          onSettled={onSettled}
        />
      )}
      onCancel={onCancel}
      onDone={onRemoved}
      finalFocusRef={finalFocusRef}
    />
  );
}
