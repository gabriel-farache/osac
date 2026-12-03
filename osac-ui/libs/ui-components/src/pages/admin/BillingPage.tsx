import { Alert, EmptyState, EmptyStateBody, Stack, StackItem } from '@patternfly/react-core';

import {
  BillingAccountState,
  BillingProviderState,
  BillingProviderStatuses,
  Tenants,
} from '@osac/types/private';

import { useListResource } from '../../api/use-resource';
import {
  useBillingAccounts,
  useBillingProviderStatus,
  useTenantBillingAssignments,
} from '../../api/v1/billing';
import { billingAccountNameLabel } from '../../api/v1/billing-account';
import { mapBillingConnectError } from '../../api/v1/billing-errors';
import { billingProviderDisplayName } from '../../api/v1/billing-provider';
import BillingAccountsSection from '../../components/Billing/BillingAccountsSection';
import {
  currentLinkedAccountIds,
  isCurrentAssignment,
} from '../../components/Billing/billingAssignment';
import BillingAssignmentDialog from '../../components/Billing/BillingAssignmentDialog';
import BillingAssignmentErrorAlert from '../../components/Billing/BillingAssignmentErrorAlert';
import BillingErrorState from '../../components/Billing/BillingErrorState';
import BillingLinkedTenantsSection from '../../components/Billing/BillingLinkedTenantsSection';
import BillingProviderConsoleLink from '../../components/Billing/BillingProviderConsoleLink';
import BillingProviderUnavailableAlert from '../../components/Billing/BillingProviderUnavailableAlert';
import BillingSummaryCards from '../../components/Billing/BillingSummaryCards';
import { useBillingAssignmentActions } from '../../components/Billing/useBillingAssignmentActions';
import ListPage from '../../components/Page/ListPage';
import ListPageBody from '../../components/Page/ListPageBody';
import UnauthorizedErrorState from '../../components/Resource/UnauthorizedErrorState';
import { usePermissions } from '../../hooks/use-permissions';
import { useTranslation } from '../../hooks/useTranslation';

const isPermissionDenied = (error: unknown) =>
  mapBillingConnectError(error).kind === 'permission_denied';

export const BillingPage = () => {
  const { t } = useTranslation();
  const { allowed } = usePermissions(BillingProviderStatuses, 'get');
  const status = useBillingProviderStatus({ enabled: allowed });
  const providerStatus = status.data;
  const billingConfigured =
    providerStatus !== undefined && providerStatus.state !== BillingProviderState.NOT_CONFIGURED;
  const accounts = useBillingAccounts({}, { enabled: billingConfigured });
  const assignments = useTenantBillingAssignments({}, { enabled: billingConfigured });
  const tenants = useListResource(
    Tenants,
    {},
    { enabled: billingConfigured, refetchInterval: false },
  );
  const actions = useBillingAssignmentActions({
    refetchAccounts: accounts.refetch,
    refetchAssignments: assignments.refetch,
  });
  const { dialog, operationError, operationResult, isSubmitting, resubmittingAssignmentId } =
    actions;

  if (
    !allowed ||
    [status.error, accounts.error, assignments.error, tenants.error].some(isPermissionDenied)
  ) {
    return <UnauthorizedErrorState headingLevel="h1" />;
  }

  const providerName = providerStatus?.providerKey
    ? billingProviderDisplayName(providerStatus.providerKey)
    : t('billing provider');
  const accountList = accounts.data ?? [];
  const assignmentList = assignments.data ?? [];
  const tenantList = tenants.data?.items ?? [];
  const linkedAccountIds = currentLinkedAccountIds(assignmentList);
  const accountNames = new Map(
    accountList.map((account) => [
      account.id,
      billingAccountNameLabel(account.status?.displayName, t),
    ]),
  );
  const accountsById = new Map(accountList.map((account) => [account.id, account]));
  const tenantNames = new Map(
    tenantList.map((tenant) => [tenant.id, tenant.metadata?.name || tenant.id]),
  );
  const activeAccountCount = accounts.data
    ? accountList.filter((account) => account.status?.state === BillingAccountState.ACTIVE).length
    : undefined;
  const linkedTenantCount = assignments.data
    ? assignmentList.filter(isCurrentAssignment).length
    : undefined;

  const refresh = () => {
    void accounts.refetch();
    void assignments.refetch();
    void tenants.refetch();
  };

  const operationErrorAlert = operationError ? (
    <BillingAssignmentErrorAlert error={operationError} />
  ) : undefined;
  const hasPageError = Boolean(
    status.error || accounts.error || assignments.error || tenants.error || operationError,
  );
  const providerConsoleLink =
    billingConfigured &&
    providerStatus?.state !== BillingProviderState.UNAVAILABLE &&
    !hasPageError &&
    providerStatus?.providerKey ? (
      <BillingProviderConsoleLink
        providerKey={providerStatus.providerKey}
        consoleUrl={providerStatus.consoleUrl}
        variant="primary"
      />
    ) : undefined;

  const renderBody = () => {
    if (status.isLoading) {
      return <ListPageBody isLoading />;
    }
    if (status.error) {
      return <BillingErrorState title={t('Could not check billing status')} error={status.error} />;
    }
    if (!billingConfigured) {
      return (
        <EmptyState titleText={t('Billing is not configured')} headingLevel="h2">
          <EmptyStateBody>
            {t(
              'Billing is off for this deployment, so OSAC does not show billing accounts or tenant assignments.',
            )}
          </EmptyStateBody>
        </EmptyState>
      );
    }
    return (
      <Stack hasGutter>
        {providerStatus?.state === BillingProviderState.UNAVAILABLE && (
          <StackItem>
            <BillingProviderUnavailableAlert />
          </StackItem>
        )}
        <StackItem>
          <Alert variant="info" isInline title={t('Account balances are not shown in OSAC')}>
            {t('OSAC uses {{provider}} for account status and tenant linking only.', {
              provider: providerName,
            })}
          </Alert>
        </StackItem>
        {!dialog && operationErrorAlert && <StackItem>{operationErrorAlert}</StackItem>}
        {!dialog && operationResult && (
          <StackItem>
            <Alert variant="success" title={operationResult} isInline />
          </StackItem>
        )}
        <StackItem>
          <BillingSummaryCards
            providerName={providerName}
            activeAccountCount={activeAccountCount}
            linkedTenantCount={linkedTenantCount}
          />
        </StackItem>
        <StackItem>
          <BillingLinkedTenantsSection
            assignments={assignmentList}
            assignmentsError={assignments.error}
            assignmentsLoading={assignments.isLoading}
            accountNames={accountNames}
            accountsById={accountsById}
            tenantNames={tenantNames}
            isSubmitting={isSubmitting}
            resubmittingAssignmentId={resubmittingAssignmentId}
            onAssign={actions.openAssignDialog}
            onRefresh={refresh}
            onReassign={actions.openReassignDialog}
            onResubmit={(assignment) => void actions.resubmitAssignment(assignment)}
          />
        </StackItem>
        <StackItem>
          <BillingAccountsSection
            accounts={accountList}
            accountsError={accounts.error}
            accountsLoading={accounts.isLoading}
            linkedAccountIds={linkedAccountIds}
            providerName={providerName}
          />
        </StackItem>
      </Stack>
    );
  };

  return (
    <>
      <ListPage
        title={t('Billing')}
        description={
          billingConfigured
            ? t(
                'Account status comes from {{provider}}. Linked tenants are {{provider}} accounts with an External ID set for OSAC.',
                { provider: providerName },
              )
            : undefined
        }
        actions={providerConsoleLink}
      >
        {renderBody()}
      </ListPage>
      {dialog && billingConfigured && (
        <BillingAssignmentDialog
          mode={dialog.mode}
          assignment={dialog.mode === 'reassign' ? dialog.assignment : undefined}
          accounts={accountList}
          tenants={tenantList}
          assignments={assignmentList}
          accountsLoading={accounts.isLoading}
          tenantsLoading={tenants.isLoading}
          accountsError={Boolean(accounts.error)}
          tenantsError={Boolean(tenants.error)}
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
