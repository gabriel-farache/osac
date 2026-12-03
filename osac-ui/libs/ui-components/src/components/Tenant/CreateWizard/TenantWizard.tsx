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
import {
  billingProviderDisplayName,
  isBillingProviderConfigured,
} from '../../../api/v1/billing-provider';
import { useTranslation } from '../../../hooks/useTranslation';
import {
  PENDING_REMEDIATION_REASON,
  createAssignmentAfterRevalidation,
  hasPendingRemediation,
} from '../../Billing/billingAssignment';
import { OSACWizardFooter } from '../../Wizard/OSACWizardFooter';
import type { TenantBillingCreationWarningData } from '../DetailsPage/TenantBillingCreationWarning';
import { TENANTS_LIST_PATH, tenantDetailsPath } from '../routes';
import { currentTenantAssignment } from '../tenantBilling';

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
  const billingStatus = useBillingProviderStatus();
  const isBillingConfigured = isBillingProviderConfigured(billingStatus.data?.state);
  const billingAccounts = useBillingAccounts({}, { enabled: false });
  const billingAssignments = useTenantBillingAssignments(
    {},
    { enabled: Boolean(tenant) && isBillingConfigured },
  );
  const createBillingAssignment = useCreateTenantBillingAssignment();

  let billingStepMode: TenantBillingStepMode = 'legacy';
  if (tenant) {
    if (isBillingConfigured && billingAssignments.isLoading) {
      billingStepMode = 'loading';
    } else if (
      isBillingConfigured &&
      (billingAssignments.isError || currentTenantAssignment(tenant.id, billingAssignments.data))
    ) {
      billingStepMode = 'provider-managed';
    }
  } else if (billingStatus.isLoading) {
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
      const outcome = await createAssignmentAfterRevalidation(
        billingAccounts.refetch,
        billingAssignments.refetch,
        createBillingAssignment.mutateAsync,
        tenantId,
        accountId,
      );
      if (!outcome.ok) {
        return { state: 'failed', error: outcome.error };
      }
      const assignment = outcome.response.object;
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

      const linksBilling = billingStepMode === 'available' && values.billingChoice === 'link';
      const created = await createTenant({
        object: buildTenantCreatePayload(values, linksBilling),
      });
      if (created.object?.id) {
        const tenantId = created.object.id;
        if (linksBilling) {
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
          <TenantBillingStep
            mode={billingStepMode}
            providerKey={billingStatus.data?.providerKey}
            providerName={providerName}
            consoleUrl={billingStatus.data?.consoleUrl}
          />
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
