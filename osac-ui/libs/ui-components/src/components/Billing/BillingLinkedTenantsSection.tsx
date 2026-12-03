import {
  Button,
  EmptyState,
  EmptyStateBody,
  Flex,
  FlexItem,
  Stack,
  StackItem,
  Title,
} from '@patternfly/react-core';

import type { BillingAccount, TenantBillingAssignment } from '@osac/types/private';

import { hasPendingRemediation, isCurrentAssignment } from './billingAssignment';
import BillingAssignmentsTable from './BillingAssignmentsTable';
import BillingErrorState from './BillingErrorState';
import PendingBillingAssignmentPanel from './PendingBillingAssignmentPanel';
import { useTranslation } from '../../hooks/useTranslation';
import ListPageBody from '../Page/ListPageBody';

interface BillingLinkedTenantsSectionProps {
  assignments: TenantBillingAssignment[];
  assignmentsError: unknown;
  assignmentsLoading: boolean;
  accountNames: ReadonlyMap<string, string>;
  accountsById: ReadonlyMap<string, BillingAccount>;
  tenantNames: ReadonlyMap<string, string>;
  isSubmitting: boolean;
  resubmittingAssignmentId: string;
  onAssign: () => void;
  onRefresh: () => void;
  onReassign: (assignment: TenantBillingAssignment) => void;
  onResubmit: (assignment: TenantBillingAssignment) => void;
}

const BillingLinkedTenantsSection = ({
  assignments,
  assignmentsError,
  assignmentsLoading,
  accountNames,
  accountsById,
  tenantNames,
  isSubmitting,
  resubmittingAssignmentId,
  onAssign,
  onRefresh,
  onReassign,
  onResubmit,
}: BillingLinkedTenantsSectionProps) => {
  const { t } = useTranslation();

  const renderContent = () => {
    if (assignmentsError) {
      return (
        <BillingErrorState
          title={t('Could not load linked OSAC tenants')}
          error={assignmentsError}
        />
      );
    }
    if (assignmentsLoading) {
      return <ListPageBody isLoading />;
    }
    if (assignments.length === 0) {
      return (
        <EmptyState titleText={t('No OSAC tenants are linked')} headingLevel="h3">
          <EmptyStateBody>{t('No tenant has a billing account assigned yet.')}</EmptyStateBody>
        </EmptyState>
      );
    }
    return (
      <Stack hasGutter>
        <StackItem>
          <BillingAssignmentsTable
            assignments={assignments}
            accountNames={accountNames}
            accountsById={accountsById}
            tenantNames={tenantNames}
            onReassign={onReassign}
          />
        </StackItem>
        {assignments
          .filter(
            (assignment) => isCurrentAssignment(assignment) && hasPendingRemediation(assignment),
          )
          .map((assignment) => (
            <StackItem key={`remediation-${assignment.id}`}>
              <PendingBillingAssignmentPanel
                assignment={assignment}
                account={accountsById.get(assignment.spec?.billingAccount?.id ?? '')}
                isSubmitting={isSubmitting && resubmittingAssignmentId === assignment.id}
                onResubmit={onResubmit}
              />
            </StackItem>
          ))}
      </Stack>
    );
  };

  return (
    <>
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
          <Flex>
            <FlexItem>
              <Button variant="primary" onClick={onAssign} isDisabled={isSubmitting}>
                {t('Assign tenant')}
              </Button>
            </FlexItem>
            <FlexItem>
              <Button variant="secondary" onClick={onRefresh} isDisabled={isSubmitting}>
                {t('Refresh')}
              </Button>
            </FlexItem>
          </Flex>
        </FlexItem>
      </Flex>
      {renderContent()}
    </>
  );
};

export default BillingLinkedTenantsSection;
