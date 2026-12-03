import {
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  DescriptionList,
  DescriptionListDescription,
  DescriptionListGroup,
  DescriptionListTerm,
  Divider,
  Flex,
  FlexItem,
  Grid,
  GridItem,
  List,
  ListItem,
  PageSection,
  Stack,
  StackItem,
} from '@patternfly/react-core';

import type { Tenant } from '@osac/types/private';

import { TENANTS_LIST_PATH } from '../routes';
import TenantBillingCard from './TenantBillingCard';
import TenantBillingCreationWarning, {
  type TenantBillingCreationWarningData,
} from './TenantBillingCreationWarning';
import TenantCredentialsCard from './TenantCredentialsCard';
import TenantDetailsActionButtons from './TenantDetailsActionButtons';
import { useTranslation } from '../../../hooks/useTranslation';
import { displayValue } from '../../../utils/detailFormatters';
import { Timestamp } from '../../Primitives/Timestamp';
import { ResourceDetailHeader } from '../../Resource/ResourceDetailHeader';
import { showsFreeTextBillingId } from '../tenantBilling';
import TenantStatusLabel from '../TenantStatusLabel';
import type { TenantBilling } from '../useTenantBilling';

interface TenantDetailsPageContentProps {
  tenant: Tenant;
  billing: TenantBilling;
  billingCreationWarning?: TenantBillingCreationWarningData;
}

const TenantDetailsPageContent = ({
  tenant,
  billing,
  billingCreationWarning,
}: TenantDetailsPageContentProps) => {
  const { t } = useTranslation();

  return (
    <>
      <PageSection hasBodyWrapper={false}>
        <Stack hasGutter>
          <StackItem>
            <Flex
              justifyContent={{ default: 'justifyContentSpaceBetween' }}
              alignItems={{ default: 'alignItemsFlexStart' }}
              flexWrap={{ default: 'wrap' }}
              spaceItems={{ default: 'spaceItemsMd' }}
            >
              <FlexItem>
                <ResourceDetailHeader
                  parents={[{ to: TENANTS_LIST_PATH, label: t('Tenants') }]}
                  resourceName={tenant.metadata?.name ?? tenant.id}
                  titleAddon={<TenantStatusLabel state={tenant.status?.state} />}
                />
              </FlexItem>
              <FlexItem>
                <TenantDetailsActionButtons tenant={tenant} />
              </FlexItem>
            </Flex>
          </StackItem>
          <StackItem>
            <Divider />
          </StackItem>
        </Stack>
      </PageSection>

      <PageSection hasBodyWrapper={false}>
        {billingCreationWarning && (
          <TenantBillingCreationWarning warning={billingCreationWarning} />
        )}
        <Grid hasGutter>
          <GridItem md={6}>
            <Card isFullHeight>
              <CardHeader>
                <CardTitle>{t('Tenant details')}</CardTitle>
              </CardHeader>
              <CardBody>
                <DescriptionList isCompact aria-label={t('Tenant details')}>
                  <DescriptionListGroup>
                    <DescriptionListTerm>{t('Domains')}</DescriptionListTerm>
                    <DescriptionListDescription>
                      {tenant.spec?.domains?.length ? (
                        <List isPlain>
                          {tenant.spec.domains.map((domain, index) => (
                            <ListItem key={`${domain}-${index}`}>{domain}</ListItem>
                          ))}
                        </List>
                      ) : (
                        displayValue()
                      )}
                    </DescriptionListDescription>
                  </DescriptionListGroup>
                  {showsFreeTextBillingId(tenant.id, billing) && (
                    <DescriptionListGroup>
                      <DescriptionListTerm>{t('External billing ID')}</DescriptionListTerm>
                      <DescriptionListDescription>
                        {displayValue(tenant.spec?.externalBillingId)}
                      </DescriptionListDescription>
                    </DescriptionListGroup>
                  )}
                  <DescriptionListGroup>
                    <DescriptionListTerm>{t('Registered')}</DescriptionListTerm>
                    <DescriptionListDescription>
                      <Timestamp value={tenant.metadata?.creationTimestamp} />
                    </DescriptionListDescription>
                  </DescriptionListGroup>
                </DescriptionList>
              </CardBody>
            </Card>
          </GridItem>
          {billing.configured && (
            <GridItem md={6}>
              <TenantBillingCard tenant={tenant} billing={billing} />
            </GridItem>
          )}
          <GridItem md={6}>
            <TenantCredentialsCard secretId={tenant.spec?.breakGlassCredentialsSecret?.id} />
          </GridItem>
        </Grid>
      </PageSection>
    </>
  );
};

export default TenantDetailsPageContent;
