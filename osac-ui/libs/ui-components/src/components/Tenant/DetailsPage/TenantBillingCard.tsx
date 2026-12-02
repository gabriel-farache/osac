import {
  Alert,
  Button,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  Content,
  DescriptionList,
  DescriptionListDescription,
  DescriptionListGroup,
  DescriptionListTerm,
  Stack,
  StackItem,
} from '@patternfly/react-core';

import type { Tenant } from '@osac/types/private';

import { useTranslation } from '../../../hooks/useTranslation';
import { hasPendingRemediation } from '../../Billing/billingAssignment';
import BillingAssignmentDialog from '../../Billing/BillingAssignmentDialog';
import BillingAssignmentErrorAlert from '../../Billing/BillingAssignmentErrorAlert';
import BillingProviderUnavailableAlert from '../../Billing/BillingProviderUnavailableAlert';
import PendingBillingAssignmentPanel from '../../Billing/PendingBillingAssignmentPanel';
import { useBillingAssignmentActions } from '../../Billing/useBillingAssignmentActions';
import { Timestamp } from '../../Primitives/Timestamp';
import { currentTenantAssignment } from '../tenantBilling';
import TenantBillingStatus from '../TenantBillingStatus';
import type { TenantBilling } from '../useTenantBilling';

interface TenantBillingCardProps {
  tenant: Tenant;
  billing: TenantBilling;
}

const TenantBillingCard = ({ tenant, billing }: TenantBillingCardProps) => {
  const { t } = useTranslation();
  const actions = useBillingAssignmentActions({
    refetchAccounts: billing.refetchAccounts,
    refetchAssignments: billing.refetchAssignments,
  });
  const { dialog, operationError, operationResult, isSubmitting, resubmittingAssignmentId } =
    actions;
  const assignment = currentTenantAssignment(tenant.id, billing.assignments);
  const canChange = !billing.isLoading && !billing.listError;
  const accounts = billing.accounts ?? [];
  const pendingAccount = accounts.find(
    (account) => account.id === assignment?.spec?.billingAccount?.id,
  );
  const operationErrorAlert = operationError ? (
    <BillingAssignmentErrorAlert error={operationError} />
  ) : undefined;

  return (
    <>
      <Card isFullHeight>
        <CardHeader>
          <CardTitle>{t('Billing')}</CardTitle>
        </CardHeader>
        <CardBody>
          <Stack hasGutter>
            {billing.isProviderUnavailable && (
              <StackItem>
                <BillingProviderUnavailableAlert />
              </StackItem>
            )}
            {!dialog && operationErrorAlert && <StackItem>{operationErrorAlert}</StackItem>}
            {!dialog && operationResult && (
              <StackItem>
                <Alert variant="success" title={operationResult} isInline />
              </StackItem>
            )}
            <StackItem>
              <Content component="p">
                <TenantBillingStatus tenant={tenant} billing={billing} />
              </Content>
            </StackItem>
            {assignment && (
              <StackItem>
                <DescriptionList isCompact>
                  <DescriptionListGroup>
                    <DescriptionListTerm>{t('Effective interval')}</DescriptionListTerm>
                    <DescriptionListDescription>
                      <Timestamp value={assignment.status?.effectiveFromTimestamp} /> –{' '}
                      {t('Current')}
                    </DescriptionListDescription>
                  </DescriptionListGroup>
                </DescriptionList>
              </StackItem>
            )}
            {assignment && canChange && hasPendingRemediation(assignment) && (
              <StackItem>
                <PendingBillingAssignmentPanel
                  assignment={assignment}
                  account={pendingAccount}
                  isSubmitting={isSubmitting && resubmittingAssignmentId === assignment.id}
                  onResubmit={(current) => void actions.resubmitAssignment(current)}
                />
              </StackItem>
            )}
            {canChange && (
              <StackItem>
                {assignment ? (
                  <Button
                    variant="secondary"
                    onClick={() => actions.openReassignDialog(assignment)}
                    isDisabled={isSubmitting}
                  >
                    {t('Reassign')}
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    onClick={actions.openAssignDialog}
                    isDisabled={isSubmitting}
                  >
                    {t('Link billing account')}
                  </Button>
                )}
              </StackItem>
            )}
          </Stack>
        </CardBody>
      </Card>
      {dialog && (
        <BillingAssignmentDialog
          mode={dialog.mode}
          assignment={dialog.mode === 'reassign' ? dialog.assignment : undefined}
          fixedTenantId={tenant.id}
          accounts={accounts}
          tenants={[tenant]}
          assignments={billing.assignments ?? []}
          accountsLoading={false}
          tenantsLoading={false}
          accountsError={false}
          tenantsError={false}
          isSubmitting={isSubmitting}
          errorAlert={operationErrorAlert}
          onClose={actions.closeDialog}
          onAssign={actions.assignTenant}
          onReassign={actions.reassignTenant}
        />
      )}
    </>
  );
};

export default TenantBillingCard;
