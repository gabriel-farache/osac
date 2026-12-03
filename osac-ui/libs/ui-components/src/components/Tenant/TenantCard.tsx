import {
  CardBody,
  Content,
  ContentVariants,
  DescriptionList,
  DescriptionListDescription,
  DescriptionListGroup,
  DescriptionListTerm,
} from '@patternfly/react-core';

import type { Tenant } from '@osac/types/private';
import ListPageCard from '@osac/ui-components/components/Page/ListPageCard';

import { tenantDetailsPath } from './routes';
import TenantActionsMenu from './TenantActionsMenu';
import { tenantBillingFieldLabel } from './tenantBilling';
import TenantBillingField from './TenantBillingField';
import TenantStatusLabel from './TenantStatusLabel';
import type { TenantBilling } from './useTenantBilling';
import { useTranslation } from '../../hooks/useTranslation';
import { Timestamp } from '../Primitives/Timestamp';
import ResourceNameField from '../Resource/ResourceNameField';

interface TenantCardProps {
  tenant: Tenant;
  billing: TenantBilling;
}

const TenantCard = ({ tenant, billing }: TenantCardProps) => {
  const { t } = useTranslation();
  const tenantName = tenant.metadata?.name ?? tenant.id;

  return (
    <ListPageCard
      title={
        <ResourceNameField
          resource={tenant}
          title={tenantName}
          detailsUrl={tenantDetailsPath(tenant.id)}
        />
      }
      icon={<Content component={ContentVariants.h1}>{tenantName[0].toUpperCase()}</Content>}
      statusLabel={
        <TenantStatusLabel tenantId={tenant.id} state={tenant.status?.state} billing={billing} />
      }
      actionMenu={<TenantActionsMenu tenant={tenant} />}
    >
      <CardBody>
        <DescriptionList isCompact isHorizontal>
          <DescriptionListGroup>
            <DescriptionListTerm>{t('Domain')}</DescriptionListTerm>
            <DescriptionListDescription>
              {tenant.spec?.domains?.[0] ?? '—'}
            </DescriptionListDescription>
          </DescriptionListGroup>
          <DescriptionListGroup>
            <DescriptionListTerm>
              {tenantBillingFieldLabel(billing.configured, t)}
            </DescriptionListTerm>
            <DescriptionListDescription>
              <TenantBillingField tenant={tenant} billing={billing} />
            </DescriptionListDescription>
          </DescriptionListGroup>
          <DescriptionListGroup>
            <DescriptionListTerm>{t('Registered')}</DescriptionListTerm>
            <DescriptionListDescription>
              <Timestamp value={tenant.metadata?.creationTimestamp} />
            </DescriptionListDescription>
          </DescriptionListGroup>
        </DescriptionList>
      </CardBody>
    </ListPageCard>
  );
};

export default TenantCard;
