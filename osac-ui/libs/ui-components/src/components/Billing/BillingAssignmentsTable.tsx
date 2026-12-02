import { Button } from '@patternfly/react-core';
import { Table, Tbody, Td, Th, Thead, Tr } from '@patternfly/react-table';

import type { TenantBillingAssignment } from '@osac/types/private';

import { isCurrentAssignment } from './billingAssignment';
import { tenantBillingAssignmentStateLabel } from '../../api/v1/billing-account';
import { useTranslation } from '../../hooks/useTranslation';
import { Timestamp } from '../Primitives/Timestamp';

interface BillingAssignmentsTableProps {
  assignments: TenantBillingAssignment[];
  accountNames: ReadonlyMap<string, string>;
  tenantNames: ReadonlyMap<string, string>;
  onReassign: (assignment: TenantBillingAssignment) => void;
}

const BillingAssignmentsTable = ({
  assignments,
  accountNames,
  tenantNames,
  onReassign,
}: BillingAssignmentsTableProps) => {
  const { t } = useTranslation();
  const columns = {
    tenant: t('Linked tenant'),
    account: t('Billing account'),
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
          const isCurrent = isCurrentAssignment(assignment);
          return (
            <Tr key={assignment.id}>
              <Td dataLabel={columns.tenant}>{tenantNames.get(tenantId) || tenantId || '—'}</Td>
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
