import {
  DescriptionList,
  DescriptionListDescription,
  DescriptionListGroup,
  DescriptionListTerm,
  Stack,
  StackItem,
  Title,
} from '@patternfly/react-core';

import type { Tenant } from '@osac/types/private';

import { useTranslation } from '../../../hooks/useTranslation';
import { Timestamp } from '../../Primitives/Timestamp';
import { tenantBillingStateLabel } from '../tenantBilling';
import { getTenantSetupSteps } from '../tenantSetupSteps';
import { tenantStatusLabelText } from '../TenantStatusLabel';
import type { TenantBilling } from '../useTenantBilling';

interface TenantSetupProps {
  tenant: Tenant;
  billing: TenantBilling;
}

const TenantSetup = ({ tenant, billing }: TenantSetupProps) => {
  const { t } = useTranslation();
  const steps = getTenantSetupSteps(tenant, billing);

  return (
    <section aria-labelledby="tenant-setup-title">
      <Stack hasGutter>
        <StackItem>
          <Title headingLevel="h2" id="tenant-setup-title">
            {t('Tenant setup')}
          </Title>
        </StackItem>
        <StackItem>
          <DescriptionList isCompact aria-label={t('Tenant setup')}>
            {steps.map((step) => (
              <DescriptionListGroup key={step.type}>
                <DescriptionListTerm>
                  {step.type === 'tenant-created'
                    ? t('Tenant created')
                    : step.type === 'billing-account'
                      ? t('Billing account')
                      : t('Identity provider')}
                </DescriptionListTerm>
                <DescriptionListDescription>
                  {step.type === 'tenant-created' ? (
                    <Timestamp value={step.timestamp} />
                  ) : step.type === 'billing-account' ? (
                    step.state.kind === 'loading' ? (
                      t('Checking billing status…')
                    ) : step.state.kind === 'error' ? (
                      t('Billing status unavailable')
                    ) : step.state.kind === 'connected' ? (
                      step.state.accountName
                    ) : (
                      tenantBillingStateLabel(step.state, billing.providerName, t)
                    )
                  ) : (
                    <>
                      {tenantStatusLabelText(step.state, t)}
                      {step.tenantName && <> · {step.tenantName}</>}
                    </>
                  )}
                </DescriptionListDescription>
              </DescriptionListGroup>
            ))}
          </DescriptionList>
        </StackItem>
      </Stack>
    </section>
  );
};

export default TenantSetup;
