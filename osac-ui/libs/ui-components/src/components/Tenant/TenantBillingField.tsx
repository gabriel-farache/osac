import type { Tenant } from '@osac/types/private';

import TenantBillingStatus from './TenantBillingStatus';
import TenantExternalBillingId from './TenantExternalBillingId';
import type { TenantBilling } from './useTenantBilling';

interface TenantBillingFieldProps {
  tenant: Tenant;
  billing: TenantBilling;
}

const TenantBillingField = ({ tenant, billing }: TenantBillingFieldProps) =>
  billing.configured ? (
    <TenantBillingStatus tenant={tenant} billing={billing} />
  ) : (
    <TenantExternalBillingId tenant={tenant} />
  );

export default TenantBillingField;
