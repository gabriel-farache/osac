import type { Tenant } from '@osac/types/private';

import { tenantBillingState, tenantBillingStateLabel } from './tenantBilling';
import type { TenantBilling } from './useTenantBilling';
import { mapBillingConnectError } from '../../api/v1/billing-errors';
import { useTranslation } from '../../hooks/useTranslation';
import { billingLoadErrorExplanation } from '../Billing/billingAssignmentErrors';

interface TenantBillingStatusProps {
  tenant: Tenant;
  billing: TenantBilling;
}

const TenantBillingStatus = ({ tenant, billing }: TenantBillingStatusProps) => {
  const { t } = useTranslation();

  if (billing.listError) {
    return <>{billingLoadErrorExplanation(mapBillingConnectError(billing.listError), t)}</>;
  }
  if (billing.isLoading) {
    return <>{t('Checking billing status…')}</>;
  }
  return (
    <>{tenantBillingStateLabel(tenantBillingState(tenant.id, billing), billing.providerName, t)}</>
  );
};

export default TenantBillingStatus;
