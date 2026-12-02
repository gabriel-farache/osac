import { useEffect } from 'react';
import {
  Alert,
  Content,
  EmptyState,
  EmptyStateBody,
  FormGroup,
  Stack,
  StackItem,
  TextInput,
} from '@patternfly/react-core';
import { useFormikContext } from 'formik';

import type { BillingAccount, Tenant, TenantBillingAssignment } from '@osac/types/private';

import { currentLinkedAccountIds, isCurrentAssignment } from './billingAssignment';
import {
  billingAccountAvailabilityLabel,
  isBillingAccountSelectable,
} from '../../api/v1/billing-account';
import { useTranslation } from '../../hooks/useTranslation';
import OsacForm from '../Form/OsacForm';
import { SelectField } from '../Form/SelectField';

const RESERVED_TENANT_IDS = ['shared', 'system'];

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
  const linkedAccountIds = currentLinkedAccountIds(assignments);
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

  const accountOptions = accounts.map((account) => {
    const alreadyLinked = linkedAccountIds.has(account.id);
    const availability = billingAccountAvailabilityLabel(account.status?.state, alreadyLinked, t);
    const displayName = account.status?.displayName || account.id;
    return {
      value: account.id,
      label: availability ? `${displayName} — ${availability}` : displayName,
      description: availability,
      isDisabled: !isBillingAccountSelectable(account.status?.state, alreadyLinked),
    };
  });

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
            <FormGroup label={t('Search tenants')} fieldId="billing-tenant-search">
              <TextInput
                id="billing-tenant-search"
                value={values.tenantSearch}
                onChange={(_event, value) => void setFieldValue('tenantSearch', value)}
                placeholder={t('Search by tenant name or ID')}
                aria-label={t('Search tenants')}
              />
            </FormGroup>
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
