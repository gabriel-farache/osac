import { useEffect } from 'react';
import {
  Alert,
  Content,
  EmptyState,
  EmptyStateBody,
  Stack,
  StackItem,
} from '@patternfly/react-core';
import { useFormikContext } from 'formik';

import type { BillingAccount, Tenant, TenantBillingAssignment } from '@osac/types/private';

import { billingAccountSelectOptions, isCurrentAssignment } from './billingAssignment';
import { useTranslation } from '../../hooks/useTranslation';
import TextField from '../Form/base/TextField';
import OsacForm from '../Form/OsacForm';
import { SelectField } from '../Form/SelectField';

const RESERVED_TENANT_IDS = ['shared', 'system'];
// The dialog's modal hides elements appended to document.body, which would hide an open menu.
const DIALOG_SELECT_POPPER_PROPS = { appendTo: 'inline' } as const;

export interface BillingAssignmentFormValues {
  tenantId: string;
  tenantSearch: string;
  accountId: string;
}

interface BillingAssignmentFieldsProps {
  mode: 'assign' | 'reassign';
  fixedTenantId?: string;
  accounts: BillingAccount[];
  tenants: Tenant[];
  assignments: TenantBillingAssignment[];
  accountsLoading: boolean;
  tenantsLoading: boolean;
  accountsError: boolean;
  tenantsError: boolean;
}

const BillingAssignmentFields = ({
  mode,
  fixedTenantId,
  accounts,
  tenants,
  assignments,
  accountsLoading,
  tenantsLoading,
  accountsError,
  tenantsError,
}: BillingAssignmentFieldsProps) => {
  const { t } = useTranslation();
  const { values, setFieldValue } = useFormikContext<BillingAssignmentFormValues>();
  const currentAssignments = assignments.filter(isCurrentAssignment);
  const linkedTenantIds = new Set(
    currentAssignments.map((assignment) => assignment.metadata?.tenant ?? ''),
  );
  const search = values.tenantSearch.toLocaleLowerCase();
  const availableTenants = tenants.filter((tenant) => {
    if (!tenant.id || RESERVED_TENANT_IDS.includes(tenant.id)) {
      return false;
    }
    const label = tenant.metadata?.name || tenant.id;
    return `${label} ${tenant.id}`.toLocaleLowerCase().includes(search);
  });

  useEffect(() => {
    if (values.tenantId && !availableTenants.some((tenant) => tenant.id === values.tenantId)) {
      void setFieldValue('tenantId', '');
    }
  }, [availableTenants, setFieldValue, values.tenantId]);

  const accountOptions = billingAccountSelectOptions(accounts, assignments, t);

  const tenantOptions = availableTenants.map((tenant) => {
    const alreadyLinked = linkedTenantIds.has(tenant.id);
    const displayName = tenant.metadata?.name || tenant.id;
    return {
      value: tenant.id,
      label: alreadyLinked ? `${displayName} — ${t('Already linked')}` : displayName,
      description: alreadyLinked ? t('Use Reassign from the linked tenants table.') : undefined,
      isDisabled: alreadyLinked,
    };
  });

  return (
    <OsacForm>
      <Stack hasGutter>
        <StackItem>
          <Content component="p">
            {t(
              'Create the External ID on the billing account in your billing provider first, then link the tenant.',
            )}
          </Content>
        </StackItem>
        {mode === 'assign' && !fixedTenantId && (
          <StackItem>
            <TextField
              name="tenantSearch"
              label={t('Search tenants')}
              fieldId="billing-tenant-search"
              placeholder={t('Search by tenant name or ID')}
            />
            {tenantsError ? (
              <Alert
                variant="danger"
                title={t('Could not load tenants. Try again later.')}
                isInline
              />
            ) : tenantsLoading ? (
              <SelectField
                name="tenantId"
                label={t('Tenant')}
                fieldId="billing-tenant-select"
                options={[]}
                isLoading
                placeholder={t('Select a tenant')}
              />
            ) : availableTenants.length === 0 ? (
              <EmptyState titleText={t('No tenants match your search')} headingLevel="h3">
                <EmptyStateBody>{t('Try another tenant name or ID.')}</EmptyStateBody>
              </EmptyState>
            ) : (
              <SelectField
                name="tenantId"
                label={t('Tenant')}
                fieldId="billing-tenant-select"
                options={tenantOptions}
                isRequired
                placeholder={t('Select a tenant')}
                popperProps={DIALOG_SELECT_POPPER_PROPS}
              />
            )}
          </StackItem>
        )}
        <StackItem>
          <SelectField
            name="accountId"
            label={t('Billing account')}
            fieldId="billing-account-select"
            options={accountOptions}
            isRequired
            isLoading={accountsLoading}
            isDisabled={accountsError}
            placeholder={t('Select a billing account')}
            popperProps={DIALOG_SELECT_POPPER_PROPS}
          />
        </StackItem>
        {accountsError && (
          <StackItem>
            <Alert
              variant="danger"
              title={t('Could not load billing accounts. Try again later.')}
              isInline
            />
          </StackItem>
        )}
      </Stack>
    </OsacForm>
  );
};

export default BillingAssignmentFields;
