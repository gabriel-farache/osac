import { Button } from '@patternfly/react-core';
import { Table, Tbody, Td, Th, Thead, Tr } from '@patternfly/react-table';

import type { BillingAccount, TenantBillingAssignment } from '@osac/types/private';

import { isCurrentAssignment } from './billingAssignment';
import { billingAssignmentStatusLabel } from './billingStatusLabel';
import { useTranslation } from '../../hooks/useTranslation';
import { Timestamp } from '../Primitives/Timestamp';
import ResourceLink from '../Resource/ResourceLink';
import { ResourceStatusLabel } from '../Resource/ResourceStatusLabel';
import { TENANTS_LIST_PATH } from '../Tenant/routes';

interface BillingAssignmentsTableProps {
  assignments: TenantBillingAssignment[];
  accountNames: ReadonlyMap<string, string>;
  accountsById: ReadonlyMap<string, BillingAccount>;
  tenantNames: ReadonlyMap<string, string>;
  onReassign: (assignment: TenantBillingAssignment) => void;
}

const BillingAssignmentsTable = ({
  assignments,
  accountNames,
  accountsById,
  tenantNames,
  onReassign,
}: BillingAssignmentsTableProps) => {
  const { t } = useTranslation();
  const columns = {
    tenant: t('Linked tenant'),
    account: t('Billing account'),
    accountNumber: t('Account number'),
    state: t('Assignment state'),
    from: t('Effective from'),
    to: t('Effective to'),
    actions: t('Actions'),
  };

  return (
    <Table aria-label={t('Linked OSAC tenants')} variant="compact">
      <Thead>
        <Tr>
          <Th>{columns.tenant}</Th>
          <Th>{columns.account}</Th>
          <Th>{columns.accountNumber}</Th>
          <Th>{columns.state}</Th>
          <Th>{columns.from}</Th>
          <Th>{columns.to}</Th>
          <Th>{columns.actions}</Th>
        </Tr>
      </Thead>
      <Tbody>
        {assignments.map((assignment) => {
          const status = assignment.status;
          const tenantId = assignment.metadata?.tenant ?? '';
          const accountId = assignment.spec?.billingAccount?.id ?? '';
          const isCurrent = isCurrentAssignment(assignment);
          return (
            <Tr key={assignment.id}>
              <Td dataLabel={columns.tenant}>
                {tenantId ? (
                  <ResourceLink
                    basePath={TENANTS_LIST_PATH}
                    id={tenantId}
                    name={tenantNames.get(tenantId) || tenantId}
                  />
                ) : (
                  '—'
                )}
              </Td>
              <Td dataLabel={columns.account}>{accountNames.get(accountId) || '—'}</Td>
              <Td dataLabel={columns.accountNumber}>
                {accountsById.get(accountId)?.status?.accountNumber || '—'}
              </Td>
              <Td dataLabel={columns.state}>
                <ResourceStatusLabel
                  {...billingAssignmentStatusLabel(status?.connectionState, t)}
                />
              </Td>
              <Td dataLabel={columns.from}>
                <Timestamp value={status?.effectiveFromTimestamp} />
              </Td>
              <Td dataLabel={columns.to}>
                {status?.effectiveToTimestamp ? (
                  <Timestamp value={status.effectiveToTimestamp} />
                ) : (
                  t('Current')
                )}
              </Td>
              <Td dataLabel={columns.actions}>
                {isCurrent && (
                  <Button variant="link" onClick={() => onReassign(assignment)}>
                    {t('Reassign')}
                  </Button>
                )}
              </Td>
            </Tr>
          );
        })}
      </Tbody>
    </Table>
  );
};

export default BillingAssignmentsTable;
