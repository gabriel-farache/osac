import {
  Alert,
  Button,
  EmptyState,
  EmptyStateBody,
  Stack,
  StackItem,
} from '@patternfly/react-core';

import { useTranslation } from '../../../../hooks/useTranslation';
import BillingProviderConsoleLink from '../../../Billing/BillingProviderConsoleLink';
import { SelectField, type SelectFieldOption } from '../../../Form/SelectField';

interface LinkBillingAccountFieldsProps {
  providerOptions: SelectFieldOption[];
  providerKey: string;
  options: SelectFieldOption[];
  providerName: string;
  consoleUrl?: string;
  isLoading: boolean;
  hasLoadError: boolean;
  isEmpty: boolean;
  onSelect: (accountId: string | number) => void;
  onRetry: () => void;
}

const LinkBillingAccountFields = ({
  providerOptions,
  providerKey,
  options,
  providerName,
  consoleUrl,
  isLoading,
  hasLoadError,
  isEmpty,
  onSelect,
  onRetry,
}: LinkBillingAccountFieldsProps) => {
  const { t } = useTranslation();

  return (
    <Stack hasGutter>
      <StackItem>
        <SelectField
          name="billingProvider"
          label={t('Billing provider')}
          fieldId="tenant-billing-provider"
          options={providerOptions}
          isRequired
          autoSelectSingleOption
          helperText={t('Link an existing {{provider}} billing account to this tenant.', {
            provider: providerName,
          })}
        />
        {!hasLoadError && (
          <BillingProviderConsoleLink
            providerKey={providerKey}
            consoleUrl={consoleUrl}
            variant="link"
            isSmall
          />
        )}
      </StackItem>
      <StackItem>
        <SelectField
          name="billingAccountId"
          label={t('Billing account')}
          fieldId="tenant-billing-account"
          options={options}
          isRequired
          isDisabled={hasLoadError}
          isLoading={isLoading}
          placeholder={t('Select a billing account')}
          loadingPlaceholder={t('Retrieving {{provider}} billing accounts…', {
            provider: providerName,
          })}
          helperText={t(
            'Create the External ID on the billing account in your billing provider first, then link the tenant.',
          )}
          onSelect={onSelect}
        />
      </StackItem>
      {hasLoadError && (
        <StackItem>
          <Alert
            variant="danger"
            isInline
            title={t('Could not load billing accounts. Try again, or choose Set up billing later.')}
            actionLinks={
              <Button variant="link" onClick={onRetry}>
                {t('Retry')}
              </Button>
            }
          />
        </StackItem>
      )}
      {isEmpty && (
        <StackItem>
          <EmptyState titleText={t('No billing accounts are available')} headingLevel="h3">
            <EmptyStateBody>
              {t(
                'No billing accounts are available. Create an account in the billing provider or choose Set up billing later.',
              )}
            </EmptyStateBody>
          </EmptyState>
        </StackItem>
      )}
    </Stack>
  );
};

export default LinkBillingAccountFields;
