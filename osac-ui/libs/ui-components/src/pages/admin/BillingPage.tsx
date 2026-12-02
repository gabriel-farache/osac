import {
  Alert,
  Bullseye,
  Button,
  Card,
  CardBody,
  CardTitle,
  EmptyState,
  EmptyStateBody,
  Flex,
  FlexItem,
  Gallery,
  GalleryItem,
  Spinner,
  Stack,
  StackItem,
  Title,
} from '@patternfly/react-core';

import {
  BillingAccountState,
  BillingProviderState,
  BillingProviderStatuses,
  type TenantBillingAssignment,
} from '@osac/types/private';

import {
  useBillingAccounts,
  useBillingProviderStatus,
  useTenantBillingAssignments,
} from '../../api/v1/billing';
import { mapBillingConnectError } from '../../api/v1/billing-errors';
import { billingProviderDisplayName } from '../../api/v1/billing-provider';
import BillingAccountsTable from '../../components/Billing/BillingAccountsTable';
import BillingAssignmentsTable from '../../components/Billing/BillingAssignmentsTable';
import BillingErrorState from '../../components/Billing/BillingErrorState';
import ListPage from '../../components/Page/ListPage';
import UnauthorizedErrorState from '../../components/Resource/UnauthorizedErrorState';
import { usePermissions } from '../../hooks/use-permissions';
import { useTranslation } from '../../hooks/useTranslation';

const isPermissionDenied = (error: unknown) =>
  mapBillingConnectError(error).kind === 'permission_denied';

const isCurrentAssignment = (assignment: TenantBillingAssignment) =>
  !assignment.status?.effectiveToTimestamp;

export const BillingPage = () => {
  const { t } = useTranslation();
  const { allowed } = usePermissions(BillingProviderStatuses, 'get');
  const status = useBillingProviderStatus({ enabled: allowed });
  const providerStatus = status.data;
  const billingConfigured =
    providerStatus !== undefined && providerStatus.state !== BillingProviderState.NOT_CONFIGURED;
  const accounts = useBillingAccounts({}, { enabled: billingConfigured });
  const assignments = useTenantBillingAssignments({}, { enabled: billingConfigured });

  if (!allowed || [status.error, accounts.error, assignments.error].some(isPermissionDenied)) {
    return <UnauthorizedErrorState headingLevel="h1" />;
  }

  const providerKey = providerStatus?.providerKey ?? '';
  const providerName = providerKey
    ? billingProviderDisplayName(providerKey)
    : t('billing provider');
  const accountList = accounts.data ?? [];
  const assignmentList = assignments.data ?? [];
  const currentAssignments = assignmentList.filter(isCurrentAssignment);
  const linkedAccountIds = new Set(
    currentAssignments.map((assignment) => assignment.spec?.billingAccount?.id ?? ''),
  );
  const accountNames = new Map(
    accountList.map((account) => [account.id, account.status?.displayName ?? '']),
  );
  const activeAccountCount = accountList.filter(
    (account) => account.status?.state === BillingAccountState.ACTIVE,
  ).length;

  const loadingState = (
    <Bullseye>
      <Spinner />
    </Bullseye>
  );

  const refresh = () => {
    void accounts.refetch();
    void assignments.refetch();
  };

  const summaryCards = [
    {
      label: t('Active {{provider}} accounts', { provider: providerName }),
      value: accounts.data ? String(activeAccountCount) : '—',
    },
    {
      label: t('Linked OSAC tenants'),
      value: assignments.data ? String(currentAssignments.length) : '—',
    },
  ];

  const renderLinkedTenants = () => {
    if (assignments.error) {
      return (
        <BillingErrorState
          title={t('Could not load linked OSAC tenants')}
          error={assignments.error}
        />
      );
    }
    if (assignments.isLoading) {
      return loadingState;
    }
    if (assignmentList.length === 0) {
      return (
        <EmptyState titleText={t('No OSAC tenants are linked')} headingLevel="h3">
          <EmptyStateBody>{t('No tenant has a billing account assigned yet.')}</EmptyStateBody>
        </EmptyState>
      );
    }
    return <BillingAssignmentsTable assignments={assignmentList} accountNames={accountNames} />;
  };

  const renderAccounts = () => {
    if (accounts.error) {
      return (
        <BillingErrorState title={t('Could not load billing accounts')} error={accounts.error} />
      );
    }
    if (accounts.isLoading) {
      return loadingState;
    }
    if (accountList.length === 0) {
      return (
        <EmptyState titleText={t('No billing accounts found')} headingLevel="h3">
          <EmptyStateBody>
            {t('No accounts were discovered from {{provider}}. Refresh to check again.', {
              provider: providerName,
            })}
          </EmptyStateBody>
        </EmptyState>
      );
    }
    return <BillingAccountsTable accounts={accountList} linkedAccountIds={linkedAccountIds} />;
  };

  const renderBody = () => {
    if (status.isLoading) {
      return loadingState;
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
            <Alert variant="warning" isInline title={t('Billing provider unavailable')}>
              {t(
                'The billing provider did not answer the last check. Account status may be out of date.',
              )}
            </Alert>
          </StackItem>
        )}
        <StackItem>
          <Alert variant="info" isInline title={t('Account balances are not shown in OSAC')}>
            {t('OSAC uses {{provider}} for account status and tenant linking only.', {
              provider: providerName,
            })}
          </Alert>
        </StackItem>
        <StackItem>
          <Gallery hasGutter minWidths={{ default: '240px' }}>
            {summaryCards.map((card) => (
              <GalleryItem key={card.label}>
                <Card component="article" aria-label={card.label}>
                  <CardTitle>{card.label}</CardTitle>
                  <CardBody>{card.value}</CardBody>
                </Card>
              </GalleryItem>
            ))}
          </Gallery>
        </StackItem>
        <StackItem>
          <Flex
            justifyContent={{ default: 'justifyContentSpaceBetween' }}
            alignItems={{ default: 'alignItemsCenter' }}
          >
            <FlexItem>
              <Title headingLevel="h2" size="xl">
                {t('Linked OSAC tenants')}
              </Title>
            </FlexItem>
            <FlexItem>
              <Button variant="secondary" onClick={refresh}>
                {t('Refresh')}
              </Button>
            </FlexItem>
          </Flex>
          {renderLinkedTenants()}
        </StackItem>
        <StackItem>
          <Title headingLevel="h2" size="xl">
            {t('Billing accounts')}
          </Title>
          {renderAccounts()}
        </StackItem>
      </Stack>
    );
  };

  return (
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
    >
      {renderBody()}
    </ListPage>
  );
};
