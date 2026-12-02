import { Bullseye, EmptyState, EmptyStateBody, Spinner, Title } from '@patternfly/react-core';

import type { BillingAccount } from '@osac/types/private';

import BillingAccountsTable from './BillingAccountsTable';
import BillingErrorState from './BillingErrorState';
import { useTranslation } from '../../hooks/useTranslation';

interface BillingAccountsSectionProps {
  accounts: BillingAccount[];
  accountsError: unknown;
  accountsLoading: boolean;
  linkedAccountIds: ReadonlySet<string>;
  providerName: string;
}

const BillingAccountsSection = ({
  accounts,
  accountsError,
  accountsLoading,
  linkedAccountIds,
  providerName,
}: BillingAccountsSectionProps) => {
  const { t } = useTranslation();

  const renderContent = () => {
    if (accountsError) {
      return (
        <BillingErrorState title={t('Could not load billing accounts')} error={accountsError} />
      );
    }
    if (accountsLoading) {
      return (
        <Bullseye>
          <Spinner />
        </Bullseye>
      );
    }
    if (accounts.length === 0) {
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
    return <BillingAccountsTable accounts={accounts} linkedAccountIds={linkedAccountIds} />;
  };

  return (
    <>
      <Title headingLevel="h2" size="xl">
        {t('Billing accounts')}
      </Title>
      {renderContent()}
    </>
  );
};

export default BillingAccountsSection;
