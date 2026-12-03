import { Table, Tbody, Td, Th, Thead, Tr } from '@patternfly/react-table';

import type { BillingAccount } from '@osac/types/private';

import { billingAccountStatusLabel } from './billingStatusLabel';
import { useTranslation } from '../../hooks/useTranslation';
import { Timestamp } from '../Primitives/Timestamp';
import { ResourceStatusLabel } from '../Resource/ResourceStatusLabel';

interface BillingAccountsTableProps {
  accounts: BillingAccount[];
  linkedAccountIds: ReadonlySet<string>;
}

const BillingAccountsTable = ({ accounts, linkedAccountIds }: BillingAccountsTableProps) => {
  const { t } = useTranslation();
  const columns = {
    account: t('Billing account'),
    externalId: t('External ID'),
    accountNumber: t('Account number'),
    status: t('Status'),
    currency: t('Base currency'),
    observed: t('Status observed at'),
  };

  return (
    <Table aria-label={t('Billing accounts')} variant="compact">
      <Thead>
        <Tr>
          <Th>{columns.account}</Th>
          <Th>{columns.externalId}</Th>
          <Th>{columns.accountNumber}</Th>
          <Th>{columns.status}</Th>
          <Th>{columns.currency}</Th>
          <Th>{columns.observed}</Th>
        </Tr>
      </Thead>
      <Tbody>
        {accounts.map((account) => (
          <Tr key={account.id}>
            <Td dataLabel={columns.account}>
              {account.status?.displayName || (
                <span className="pf-v6-u-text-color-subtle">
                  {t('Name not provided by provider')}
                </span>
              )}
            </Td>
            <Td dataLabel={columns.externalId}>
              {account.status?.externalBillingAccountId || '—'}
            </Td>
            <Td dataLabel={columns.accountNumber}>{account.status?.accountNumber || '—'}</Td>
            <Td dataLabel={columns.status}>
              <ResourceStatusLabel
                {...billingAccountStatusLabel(
                  account.status?.state,
                  linkedAccountIds.has(account.id),
                  t,
                )}
              />
            </Td>
            <Td dataLabel={columns.currency}>
              {account.status?.baseCurrency || t('Not provided')}
            </Td>
            <Td dataLabel={columns.observed}>
              <Timestamp value={account.status?.stateObservationTimestamp} />
            </Td>
          </Tr>
        ))}
      </Tbody>
    </Table>
  );
};

export default BillingAccountsTable;
