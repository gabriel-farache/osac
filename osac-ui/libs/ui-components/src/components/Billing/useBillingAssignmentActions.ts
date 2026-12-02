import { useState } from 'react';

import type { TenantBillingAssignment } from '@osac/types/private';

import {
  assignmentNameForTenant,
  assignmentSelectionError,
  assignmentUpdateObject,
  isCurrentAssignment,
} from './billingAssignment';
import {
  useBillingAccounts,
  useCreateTenantBillingAssignment,
  useTenantBillingAssignments,
  useUpdateTenantBillingAssignment,
} from '../../api/v1/billing';
import { tenantBillingAssignmentStateLabel } from '../../api/v1/billing-account';
import { type SafeBillingError, mapBillingConnectError } from '../../api/v1/billing-errors';
import { useTranslation } from '../../hooks/useTranslation';

type BillingDialogState =
  | { mode: 'assign' }
  | { mode: 'reassign'; assignment: TenantBillingAssignment };

interface BillingAssignmentActionsOptions {
  refetchAccounts: ReturnType<typeof useBillingAccounts>['refetch'];
  refetchAssignments: ReturnType<typeof useTenantBillingAssignments>['refetch'];
}

export const useBillingAssignmentActions = ({
  refetchAccounts,
  refetchAssignments,
}: BillingAssignmentActionsOptions) => {
  const { t } = useTranslation();
  const createAssignment = useCreateTenantBillingAssignment();
  const updateAssignment = useUpdateTenantBillingAssignment();
  const [dialog, setDialog] = useState<BillingDialogState | null>(null);
  const [operationError, setOperationError] = useState<SafeBillingError>();
  const [operationResult, setOperationResult] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [resubmittingAssignmentId, setResubmittingAssignmentId] = useState('');

  const refreshBillingLists = async () => Promise.all([refetchAccounts(), refetchAssignments()]);

  const loadFreshBillingLists = async () => {
    const [accountResult, assignmentResult] = await refreshBillingLists();
    if (accountResult.isError || assignmentResult.isError) {
      setOperationError(mapBillingConnectError(accountResult.error ?? assignmentResult.error));
      return undefined;
    }
    return {
      accounts: accountResult.data?.items ?? [],
      assignments: assignmentResult.data?.items ?? [],
    };
  };

  const beginOperation = () => {
    setOperationError(undefined);
    setOperationResult('');
    setIsSubmitting(true);
  };

  const failOperation = async (error: unknown) => {
    setOperationError(mapBillingConnectError(error));
    await refreshBillingLists();
  };

  const openDialog = (next: BillingDialogState) => {
    setOperationError(undefined);
    setOperationResult('');
    setDialog(next);
  };

  const assignTenant = async (tenantId: string, accountId: string) => {
    beginOperation();
    try {
      const fresh = await loadFreshBillingLists();
      if (!fresh) {
        return;
      }
      const invalidSelection = assignmentSelectionError(
        fresh.accounts,
        fresh.assignments,
        tenantId,
        accountId,
      );
      if (invalidSelection) {
        setOperationError(invalidSelection);
        return;
      }
      const response = await createAssignment.mutateAsync({
        metadata: { name: assignmentNameForTenant(tenantId), tenant: tenantId },
        spec: { billingAccount: { id: accountId } },
      });
      setOperationResult(
        t('Assignment saved: {{state}}', {
          state: tenantBillingAssignmentStateLabel(response.object?.status?.connectionState, t),
        }),
      );
      setDialog(null);
    } catch (error) {
      await failOperation(error);
    } finally {
      setIsSubmitting(false);
    }
  };

  const reassignTenant = async (assignment: TenantBillingAssignment, accountId: string) => {
    beginOperation();
    try {
      const fresh = await loadFreshBillingLists();
      if (!fresh) {
        return;
      }
      const current = fresh.assignments.find(
        (candidate) => candidate.id === assignment.id && isCurrentAssignment(candidate),
      );
      const tenantId = current?.metadata?.tenant ?? assignment.metadata?.tenant ?? '';
      const invalidSelection = assignmentSelectionError(
        fresh.accounts,
        fresh.assignments,
        tenantId,
        accountId,
        assignment.id,
      );
      if (invalidSelection || !current) {
        setOperationError(
          invalidSelection ?? { kind: 'conflict', reasonCode: 'BILLING_OPERATION_RETRY' },
        );
        return;
      }
      const response = await updateAssignment.mutateAsync(
        assignmentUpdateObject(current, accountId),
      );
      setOperationResult(
        t('Assignment reassigned: {{state}}', {
          state: tenantBillingAssignmentStateLabel(response.object?.status?.connectionState, t),
        }),
      );
      setDialog(null);
    } catch (error) {
      await failOperation(error);
    } finally {
      setIsSubmitting(false);
    }
  };

  const resubmitAssignment = async (assignment: TenantBillingAssignment) => {
    beginOperation();
    setResubmittingAssignmentId(assignment.id);
    try {
      const accountId = assignment.spec?.billingAccount?.id;
      if (!assignment.id || !accountId || !isCurrentAssignment(assignment)) {
        setOperationError({ kind: 'conflict', reasonCode: 'BILLING_OPERATION_RETRY' });
        return;
      }
      const response = await updateAssignment.mutateAsync(
        assignmentUpdateObject(assignment, accountId),
      );
      setOperationResult(
        t('Assignment re-submitted: {{state}}', {
          state: tenantBillingAssignmentStateLabel(response.object?.status?.connectionState, t),
        }),
      );
    } catch (error) {
      await failOperation(error);
    } finally {
      setIsSubmitting(false);
      setResubmittingAssignmentId('');
    }
  };

  return {
    dialog,
    operationError,
    operationResult,
    isSubmitting,
    resubmittingAssignmentId,
    openAssignDialog: () => openDialog({ mode: 'assign' }),
    openReassignDialog: (assignment: TenantBillingAssignment) =>
      openDialog({ mode: 'reassign', assignment }),
    closeDialog: () => setDialog(null),
    assignTenant,
    reassignTenant,
    resubmitAssignment,
  };
};
