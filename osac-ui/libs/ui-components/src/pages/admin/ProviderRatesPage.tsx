import { useState } from 'react';
import { Bullseye, Spinner, Stack, StackItem } from '@patternfly/react-core';

import {
  BillingProviderState,
  CatalogPricingInputs,
  ProviderRateCardItems,
  Tenants,
} from '@osac/types/private';

import { useListAllResources } from '../../api/use-resource';
import { useBillingAccounts, useBillingProviderStatus } from '../../api/v1/billing';
import { mapBillingConnectError } from '../../api/v1/billing-errors';
import { useCatalogPricingInputs } from '../../api/v1/catalog-pricing-inputs';
import {
  type ProviderRateService,
  useProviderRateCardItems,
} from '../../api/v1/provider-rate-card-items';
import ProviderRateCardItemsTable from '../../components/Billing/ProviderRateCardItemsTable';
import ProviderRatesFilters from '../../components/Billing/ProviderRatesFilters';
import ProviderRatesHelp from '../../components/Billing/ProviderRatesHelp';
import ProviderRatesState, {
  type ProviderRatesStateKind,
} from '../../components/Billing/ProviderRatesState';
import ListPage from '../../components/Page/ListPage';
import UnauthorizedErrorState from '../../components/Resource/UnauthorizedErrorState';
import { usePermissions } from '../../hooks/use-permissions';
import { useTranslation } from '../../hooks/useTranslation';

const PROVIDER_UNAVAILABLE_REASONS = new Set([
  'BILLING_PROVIDER_UNAVAILABLE',
  'UNAVAILABLE',
  'TIMEOUT',
]);

export const ProviderRatesPage = () => {
  const { t } = useTranslation();
  const { allowed: ratesAllowed } = usePermissions(ProviderRateCardItems, 'list');
  const { allowed: catalogAllowed } = usePermissions(CatalogPricingInputs, 'list');
  const status = useBillingProviderStatus({ enabled: ratesAllowed });
  const isNotConfigured = status.data?.state === BillingProviderState.NOT_CONFIGURED;
  const statusPermissionDenied = mapBillingConnectError(status.error).kind === 'permission_denied';
  const [service, setService] = useState<ProviderRateService>('compute_instance');
  const [currencyDraft, setCurrencyDraft] = useState('');
  const [tenantId, setTenantId] = useState<string | undefined>();
  const canLoadRates =
    ratesAllowed && !status.isLoading && !isNotConfigured && !statusPermissionDenied;
  const currencyCode = canLoadRates && currencyDraft.trim() !== '' ? currencyDraft : '';
  const rates = useProviderRateCardItems({
    service,
    currencyCode,
    tenantId,
  });
  const catalogInputs = useCatalogPricingInputs({ enabled: ratesAllowed && catalogAllowed });
  const tenants = useListAllResources(Tenants, undefined, {
    enabled: ratesAllowed,
    refetchInterval: false,
  });
  const billingConfigured =
    status.data?.state === BillingProviderState.AVAILABLE ||
    status.data?.state === BillingProviderState.UNAVAILABLE;
  const accounts = useBillingAccounts({}, { enabled: ratesAllowed && billingConfigured });

  const tenantOptions = (tenants.data?.items ?? []).map((tenant) => ({
    id: tenant.id,
    name: tenant.metadata?.name || tenant.id,
  }));
  const currencySuggestions = [
    ...new Set((accounts.data ?? []).map((account) => account.status?.baseCurrency ?? '')),
  ].filter((currency) => currency.trim().length > 0);

  if (!ratesAllowed) {
    return <UnauthorizedErrorState headingLevel="h1" />;
  }

  const stateForError = (error: unknown, tenantSelected: boolean): ProviderRatesStateKind => {
    const safeError = mapBillingConnectError(error);
    if (safeError.kind === 'permission_denied') {
      return 'permission_denied';
    }
    if (safeError.reasonCode === 'BILLING_NOT_CONFIGURED') {
      return 'billing_not_configured';
    }
    if (tenantSelected && safeError.reasonCode === 'BILLING_ACCOUNT_UNAVAILABLE') {
      return 'tenant_unavailable';
    }
    if (tenantSelected && safeError.kind === 'unimplemented') {
      return 'tenant_filter_unavailable';
    }
    if (
      safeError.kind === 'unavailable' ||
      (safeError.reasonCode !== undefined && PROVIDER_UNAVAILABLE_REASONS.has(safeError.reasonCode))
    ) {
      return 'provider_unavailable';
    }
    return 'error';
  };

  const ratesError = rates.error;
  const isLoading = status.isLoading || (currencyCode !== '' && rates.isLoading);
  let pageState: ProviderRatesStateKind | undefined;
  if (statusPermissionDenied) {
    pageState = 'permission_denied';
  } else if (isNotConfigured) {
    pageState = 'billing_not_configured';
  } else if (ratesError) {
    pageState = stateForError(ratesError, Boolean(tenantId));
  } else if (!isLoading && currencyDraft.trim() === '') {
    pageState = 'currency_prompt';
  } else if (!isLoading && rates.data?.length === 0) {
    pageState = 'empty';
  }

  return (
    <ListPage title={t('Rates')}>
      <Stack hasGutter>
        <StackItem>
          <ProviderRatesFilters
            service={service}
            onServiceChange={setService}
            currencyCode={currencyDraft}
            onCurrencyCodeChange={setCurrencyDraft}
            currencySuggestions={currencySuggestions}
            tenantId={tenantId}
            onTenantChange={setTenantId}
            tenants={tenantOptions}
          />
        </StackItem>
        <StackItem>
          <ProviderRatesHelp />
        </StackItem>
        <StackItem>
          {isLoading ? (
            <Bullseye>
              <Spinner aria-label={t('Loading provider rates')} />
            </Bullseye>
          ) : pageState ? (
            <ProviderRatesState
              kind={pageState}
              error={statusPermissionDenied ? status.error : ratesError}
            />
          ) : (
            <ProviderRateCardItemsTable
              items={rates.data ?? []}
              catalogInputs={catalogInputs.data ?? []}
            />
          )}
        </StackItem>
      </Stack>
    </ListPage>
  );
};
