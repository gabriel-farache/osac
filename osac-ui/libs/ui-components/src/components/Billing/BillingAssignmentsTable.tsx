import { Table, Tbody, Td, Th, Thead, Tr } from '@patternfly/react-table';

import type { TenantBillingAssignment } from '@osac/types/private';

import { tenantBillingAssignmentStateLabel } from '../../api/v1/billing-account';
import { useTranslation } from '../../hooks/useTranslation';
import { Timestamp } from '../Primitives/Timestamp';

interface BillingAssignmentsTableProps {
  assignments: TenantBillingAssignment[];
  accountNames: ReadonlyMap<string, string>;
}

const BillingAssignmentsTable = ({ assignments, accountNames }: BillingAssignmentsTableProps) => {
  const { t } = useTranslation();
  const columns = {
    tenant: t('Linked tenant'),
    account: t('Billing account'),
    state: t('Assignment state'),
    from: t('Effective from'),
    to: t('Effective to'),
  };

  return (
    <Table aria-label={t('Linked OSAC tenants')} variant="compact">
      <Thead>
        <Tr>
          <Th>{columns.tenant}</Th>
          <Th>{columns.account}</Th>
          <Th>{columns.state}</Th>
          <Th>{columns.from}</Th>
          <Th>{columns.to}</Th>
        </Tr>
      </Thead>
      <Tbody>
        {assignments.map((assignment) => {
          const status = assignment.status;
          return (
            <Tr key={assignment.id}>
              <Td dataLabel={columns.tenant}>{assignment.metadata?.tenant || '—'}</Td>
              <Td dataLabel={columns.account}>
                {accountNames.get(assignment.spec?.billingAccount?.id ?? '') || '—'}
              </Td>
              <Td dataLabel={columns.state}>
                {tenantBillingAssignmentStateLabel(status?.connectionState, t)}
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
            </Tr>
          );
        })}
      </Tbody>
    </Table>
  );
};

export default BillingAssignmentsTable;
