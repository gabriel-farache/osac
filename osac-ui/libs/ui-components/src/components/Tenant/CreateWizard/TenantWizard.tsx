import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { WizardStep } from '@patternfly/react-core';

import {
  BillingProviderState,
  type Tenant,
  TenantBillingAssignmentConnectionState,
  Tenants,
} from '@osac/types/private';
import { useCreateResource, useUpdateResource } from '@osac/ui-components/api/use-resource';
import ResourceWizardShell from '@osac/ui-components/components/Resource/ResourceWizardShell';

import { buildTenantCreatePayload, buildTenantUpdatePayload } from './payload';
import TenantBillingStep from './steps/TenantBillingStep';
import type { TenantBillingStepMode } from './steps/TenantBillingStep';
import TenantGeneralStep from './steps/TenantGeneralStep';
import TenantReviewStep from './steps/TenantReviewStep';
import {
  type TenantBillingValidationMode,
  getTenantSchema,
  tenantStepHasErrors,
} from './validation';
import { type TenantValues, getTenantValues } from './values';
import {
  useBillingAccounts,
  useBillingProviderStatus,
  useCreateTenantBillingAssignment,
  useTenantBillingAssignments,
} from '../../../api/v1/billing';
import { type SafeBillingError, mapBillingConnectError } from '../../../api/v1/billing-errors';
import { billingProviderDisplayName } from '../../../api/v1/billing-provider';
import { useTranslation } from '../../../hooks/useTranslation';
import {
  PENDING_REMEDIATION_REASON,
  assignmentCreateObject,
  assignmentSelectionError,
  hasPendingRemediation,
  refetchBillingLists,
} from '../../Billing/billingAssignment';
import { OSACWizardFooter } from '../../Wizard/OSACWizardFooter';
import type { TenantBillingCreationWarningData } from '../DetailsPage/TenantBillingCreationWarning';
import { TENANTS_LIST_PATH, tenantDetailsPath } from '../routes';

export type TenantWizardStartStep = 'general' | 'billing';

interface TenantWizardProps {
  tenant?: Tenant;
  startStep?: TenantWizardStartStep;
}

const START_INDEX: Record<TenantWizardStartStep, number> = {
  general: 1,
  billing: 2,
};

const TenantWizard = ({ tenant, startStep = 'general' }: TenantWizardProps) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [currentStep, setCurrentStep] = useState<string>(
    startStep === 'billing' ? 'billing' : 'general',
  );

  const [initialValues] = useState(() => getTenantValues(tenant));
  const billingStatus = useBillingProviderStatus({ enabled: !tenant });
  const billingAccounts = useBillingAccounts({}, { enabled: false });
  const billingAssignments = useTenantBillingAssignments({}, { enabled: false });
  const createBillingAssignment = useCreateTenantBillingAssignment();

  let billingStepMode: TenantBillingStepMode = 'legacy';
  if (!tenant) {
    if (billingStatus.isLoading) {
      billingStepMode = 'loading';
    } else if (billingStatus.isError) {
      billingStepMode =
        mapBillingConnectError(billingStatus.error).kind === 'permission_denied'
          ? 'permission-denied'
          : 'status-error';
    } else if (billingStatus.data?.state === BillingProviderState.AVAILABLE) {
      billingStepMode = 'available';
    } else if (billingStatus.data?.state === BillingProviderState.UNAVAILABLE) {
      billingStepMode = 'unavailable';
    } else if (billingStatus.data?.state !== BillingProviderState.NOT_CONFIGURED) {
      billingStepMode = 'status-error';
    }
  }
  const billingMode: TenantBillingValidationMode =
    billingStepMode === 'available'
      ? 'configured'
      : billingStepMode === 'legacy'
        ? 'legacy'
        : 'later';
  const providerName = billingStatus.data?.providerKey
    ? billingProviderDisplayName(billingStatus.data.providerKey)
    : '';

  const {
    mutateAsync: createTenant,
    error: createError,
    reset: resetCreateError,
  } = useCreateResource(Tenants);
  const {
    mutateAsync: updateTenant,
    error: updateError,
    reset: resetUpdateError,
  } = useUpdateResource(Tenants);

  const handleErrorReset = useCallback(() => {
    resetCreateError();
    resetUpdateError();
  }, [resetCreateError, resetUpdateError]);

  const createAssignmentForTenant = async (
    tenantId: string,
    accountId: string,
  ): Promise<TenantBillingCreationWarningData | undefined> => {
    try {
      const fresh = await refetchBillingLists(billingAccounts.refetch, billingAssignments.refetch);
      if (!fresh.ok) {
        return { state: 'failed', error: fresh.error };
      }

      const selectionError = assignmentSelectionError(
        fresh.accounts,
        fresh.assignments,
        tenantId,
        accountId,
      );
      if (selectionError) {
        return { state: 'failed', error: selectionError };
      }

      const result = await createBillingAssignment.mutateAsync(
        assignmentCreateObject(tenantId, accountId),
      );
      const assignment = result.object;
      if (
        assignment?.status?.connectionState === TenantBillingAssignmentConnectionState.CONNECTED
      ) {
        return undefined;
      }
      if (assignment?.status?.connectionState === TenantBillingAssignmentConnectionState.PENDING) {
        const error: SafeBillingError = hasPendingRemediation(assignment)
          ? { kind: 'unknown', reasonCode: PENDING_REMEDIATION_REASON }
          : { kind: 'unknown' };
        return { state: 'pending', error };
      }
      return { state: 'failed', error: { kind: 'unknown' } };
    } catch (error) {
      return { state: 'failed', error: mapBillingConnectError(error) };
    }
  };

  const onSubmit = async (values: TenantValues) => {
    try {
      if (tenant) {
        const payload = buildTenantUpdatePayload(values, initialValues);
        if (Object.keys(payload.spec ?? {}).length === 0) {
          navigate(TENANTS_LIST_PATH);
          return;
        }

        await updateTenant({ object: { id: tenant.id, ...payload } });
        navigate(TENANTS_LIST_PATH);
        return;
      }

      const created = await createTenant({
        object: buildTenantCreatePayload(values, billingStepMode === 'legacy'),
      });
      if (created.object?.id) {
        const tenantId = created.object.id;
        if (billingStepMode === 'available' && values.billingChoice === 'link') {
          const warning = await createAssignmentForTenant(tenantId, values.billingAccountId);
          if (warning) {
            navigate(tenantDetailsPath(tenantId), { state: { billingCreationWarning: warning } });
            return;
          }
        }
        navigate(tenantDetailsPath(tenantId));
      } else {
        navigate(TENANTS_LIST_PATH);
      }
    } catch {
      // The footer alert shows the mutation error.
    }
  };

  return (
    <ResourceWizardShell<TenantValues, string>
      initialValues={initialValues}
      validationSchema={getTenantSchema(t, billingMode)}
      onSubmit={onSubmit}
      parentTo={TENANTS_LIST_PATH}
      parentLabel={t('Tenants')}
      title={tenant ? t('Edit tenant') : t('Register tenant')}
      navAriaLabel={t('Tenant steps')}
      startIndex={START_INDEX[startStep]}
      onStepChange={setCurrentStep}
      footer={
        <OSACWizardFooter
          onCancel={() => navigate(TENANTS_LIST_PATH)}
          stepHasErrors={tenantStepHasErrors}
          isEdit={Boolean(tenant)}
          submitLabel={tenant ? t('Save') : t('Register tenant')}
          disableSubmitWhenPristine={Boolean(tenant)}
          errorTitle={tenant ? t('Unable to save tenant') : t('Unable to register tenant')}
          error={createError || updateError}
          onErrorReset={handleErrorReset}
        />
      }
    >
      <WizardStep id="general" name={t('General')}>
        {currentStep === 'general' && <TenantGeneralStep isEdit={Boolean(tenant)} />}
      </WizardStep>
      <WizardStep id="billing" name={t('Billing')}>
        {currentStep === 'billing' && (
          <TenantBillingStep mode={billingStepMode} providerName={providerName} />
        )}
      </WizardStep>
      <WizardStep id="review" name={t('Review')}>
        {currentStep === 'review' && (
          <TenantReviewStep
            tenant={tenant}
            initialValues={initialValues}
            billingMode={billingMode}
            providerName={providerName}
          />
        )}
      </WizardStep>
    </ResourceWizardShell>
  );
};

export default TenantWizard;
