import { useState } from 'react';
import type { ReactNode } from 'react';
import {
  Alert,
  Button,
  Content,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  Stack,
  StackItem,
} from '@patternfly/react-core';
import { Formik } from 'formik';

import type { BillingAccount, Tenant, TenantBillingAssignment } from '@osac/types/private';

import BillingAssignmentFields, {
  type BillingAssignmentFormValues,
} from './BillingAssignmentFields';
import {
  billingAccountNameLabel,
  tenantBillingAssignmentStateLabel,
} from '../../api/v1/billing-account';
import { useTranslation } from '../../hooks/useTranslation';
import { Timestamp } from '../Primitives/Timestamp';

interface BillingAssignmentDialogProps {
  mode: 'assign' | 'reassign';
  assignment?: TenantBillingAssignment;
  fixedTenantId?: string;
  accounts: BillingAccount[];
  tenants: Tenant[];
  assignments: TenantBillingAssignment[];
  accountsLoading: boolean;
  tenantsLoading: boolean;
  accountsError: boolean;
  tenantsError: boolean;
  isSubmitting: boolean;
  errorAlert?: ReactNode;
  onClose: () => void;
  onAssign: (tenantId: string, accountId: string) => Promise<void>;
  onReassign: (assignment: TenantBillingAssignment, accountId: string) => Promise<void>;
}

const BillingAssignmentDialog = ({
  mode,
  assignment,
  fixedTenantId,
  accounts,
  tenants,
  assignments,
  accountsLoading,
  tenantsLoading,
  accountsError,
  tenantsError,
  isSubmitting,
  errorAlert,
  onClose,
  onAssign,
  onReassign,
}: BillingAssignmentDialogProps) => {
  const { t } = useTranslation();
  const [step, setStep] = useState<'select' | 'confirm'>('select');
  const isReassign = mode === 'reassign' && assignment !== undefined;
  const title = isReassign
    ? t('Reassign tenant')
    : fixedTenantId
      ? t('Link billing account')
      : t('Assign tenant');
  const currentTenantId = assignment?.metadata?.tenant ?? '';
  const tenant = tenants.find((candidate) => candidate.id === currentTenantId);
  const tenantName = tenant?.metadata?.name || currentTenantId;
  const assignedAccount = accounts.find(
    (account) => account.id === assignment?.spec?.billingAccount?.id,
  );
  const assignedAccountName = assignedAccount
    ? billingAccountNameLabel(assignedAccount.status?.displayName, t)
    : '—';
  const initialValues: BillingAssignmentFormValues = {
    tenantId: isReassign ? currentTenantId : (fixedTenantId ?? ''),
    tenantSearch: '',
    accountId: '',
  };

  return (
    <Formik<BillingAssignmentFormValues>
      initialValues={initialValues}
      enableReinitialize
      onSubmit={async (values) => {
        await onAssign(values.tenantId, values.accountId);
      }}
    >
      {({ values, submitForm, isSubmitting: isFormSubmitting }) => (
        <Modal
          variant="small"
          isOpen
          onClose={isSubmitting || isFormSubmitting ? undefined : onClose}
          aria-labelledby="billing-assignment-dialog-title"
        >
          <ModalHeader
            title={step === 'confirm' ? t('Confirm reassignment') : title}
            labelId="billing-assignment-dialog-title"
          />
          <ModalBody>
            <Stack hasGutter>
              {step === 'confirm' && assignment ? (
                <StackItem>
                  <Stack hasGutter>
                    <StackItem>
                      <Alert variant="warning" title={t('Confirm reassignment')} isInline>
                        {t('The current billing interval closes and a new interval starts now.')}
                      </Alert>
                    </StackItem>
                    <StackItem>
                      <Content component="p">
                        {t('Tenant: {{tenant}}', { tenant: tenantName })}
                      </Content>
                      <Content component="p">
                        {t('Current billing account: {{account}}', {
                          account: assignedAccountName,
                        })}
                      </Content>
                      <Content component="p">
                        {t('Current assignment state: {{state}}', {
                          state: tenantBillingAssignmentStateLabel(
                            assignment.status?.connectionState,
                            t,
                          ),
                        })}
                      </Content>
                      <Content component="p">
                        {t('Effective interval')}:&nbsp;
                        <Timestamp value={assignment.status?.effectiveFromTimestamp} /> –{' '}
                        {assignment.status?.effectiveToTimestamp ? (
                          <Timestamp value={assignment.status.effectiveToTimestamp} />
                        ) : (
                          t('Current')
                        )}
                      </Content>
                    </StackItem>
                  </Stack>
                </StackItem>
              ) : (
                <StackItem>
                  <BillingAssignmentFields
                    mode={mode}
                    fixedTenantId={fixedTenantId}
                    accounts={accounts}
                    tenants={tenants}
                    assignments={assignments}
                    accountsLoading={accountsLoading}
                    tenantsLoading={tenantsLoading}
                    accountsError={accountsError}
                    tenantsError={tenantsError}
                  />
                </StackItem>
              )}
              {errorAlert && <StackItem>{errorAlert}</StackItem>}
            </Stack>
          </ModalBody>
          <ModalFooter>
            <Button variant="link" onClick={onClose} isDisabled={isSubmitting || isFormSubmitting}>
              {t('Cancel')}
            </Button>
            {step === 'confirm' && assignment ? (
              <>
                <Button
                  variant="secondary"
                  onClick={() => setStep('select')}
                  isDisabled={isSubmitting}
                >
                  {t('Back')}
                </Button>
                <Button
                  variant="primary"
                  onClick={() => void onReassign(assignment, values.accountId)}
                  isDisabled={!values.accountId || isSubmitting}
                  isLoading={isSubmitting}
                >
                  {t('Confirm reassign')}
                </Button>
              </>
            ) : isReassign ? (
              <Button
                variant="primary"
                onClick={() => setStep('confirm')}
                isDisabled={!values.accountId || accountsError || isSubmitting}
              >
                {t('Continue')}
              </Button>
            ) : (
              <Button
                variant="primary"
                onClick={() => void submitForm()}
                isDisabled={
                  !values.tenantId ||
                  !values.accountId ||
                  accountsError ||
                  tenantsError ||
                  isSubmitting
                }
                isLoading={isSubmitting || isFormSubmitting}
              >
                {t('Assign')}
              </Button>
            )}
          </ModalFooter>
        </Modal>
      )}
    </Formik>
  );
};

export default BillingAssignmentDialog;
