import { Content, Spinner, Stack, StackItem } from '@patternfly/react-core';
import { useFormikContext } from 'formik';

import BillingStepStatusAlert from './BillingStepStatusAlert';
import LinkBillingAccountFields from './LinkBillingAccountFields';
import { useBillingAccounts, useTenantBillingAssignments } from '../../../../api/v1/billing';
import { useTranslation } from '../../../../hooks/useTranslation';
import { billingAccountSelectOptions } from '../../../Billing/billingAssignment';
import TextField from '../../../Form/base/TextField';
import CardRadioField from '../../../Form/CardRadioField';
import OsacForm from '../../../Form/OsacForm';
import { TenantValues } from '../values';

export type TenantBillingStepMode =
  | 'legacy'
  | 'provider-managed'
  | 'loading'
  | 'status-error'
  | 'permission-denied'
  | 'unavailable'
  | 'available';

interface TenantBillingStepProps {
  mode: TenantBillingStepMode;
  providerKey?: string;
  providerName?: string;
  consoleUrl?: string;
}

const TenantBillingStep = ({
  mode,
  providerKey = '',
  providerName = '',
  consoleUrl,
}: TenantBillingStepProps) => {
  const { t } = useTranslation();
  const { values, setFieldValue } = useFormikContext<TenantValues>();
  const shouldLoadAccounts = mode === 'available' && values.billingChoice === 'link';
  const accountsQuery = useBillingAccounts({}, { enabled: shouldLoadAccounts });
  const assignmentsQuery = useTenantBillingAssignments({}, { enabled: shouldLoadAccounts });

  const renderExternalBillingIdField = (helperText?: string) => (
    <TextField
      name="externalBillingId"
      label={t('External billing ID')}
      fieldId="tenant-external-billing-id"
      placeholder={t('e.g. A00078421')}
      helperText={helperText}
    />
  );

  if (mode === 'legacy') {
    return (
      <Stack hasGutter>
        <StackItem>
          <Content component="p">
            {t(
              'Enter an optional external billing ID for this tenant. You can leave it blank and add it later.',
            )}
          </Content>
        </StackItem>
        <StackItem>
          <OsacForm>{renderExternalBillingIdField()}</OsacForm>
        </StackItem>
      </Stack>
    );
  }

  if (mode === 'provider-managed') {
    return (
      <Content component="p">
        {t(
          'The External billing ID is provided by the billing provider. Manage the billing account from the tenant details.',
        )}
      </Content>
    );
  }

  if (mode === 'loading') {
    return (
      <Stack hasGutter>
        <StackItem>
          <Spinner size="md" aria-label={t('Checking billing setup')} />
        </StackItem>
        <StackItem>
          <Content component="p">{t('Checking billing setup…')}</Content>
        </StackItem>
      </Stack>
    );
  }

  const selectedChoice = mode === 'available' ? values.billingChoice : 'later';
  const isLinking = selectedChoice === 'link';
  const choices = mode === 'available' ? (['link', 'later'] as const) : (['later'] as const);
  const choiceOptions = choices.map((choice) => {
    const isLink = choice === 'link';
    return {
      value: choice,
      title: isLink ? t('Link a billing account now') : t('Set up billing later'),
      description: isLink
        ? t('Recommended when the account is already available on a billing platform.')
        : t('Register without billing now and link an account from tenant details later.'),
    };
  });
  const accounts = accountsQuery.data ?? [];
  const assignments = assignmentsQuery.data ?? [];
  const accountOptions = billingAccountSelectOptions(accounts, assignments, t);
  const isLoading = shouldLoadAccounts && (accountsQuery.isLoading || assignmentsQuery.isLoading);
  const hasLoadError = shouldLoadAccounts && (accountsQuery.isError || assignmentsQuery.isError);
  const isEmpty = shouldLoadAccounts && !isLoading && !hasLoadError && accounts.length === 0;

  const handleAccountSelect = (accountId: string | number) => {
    const selected = accounts.find((account) => account.id === accountId);
    void setFieldValue('billingAccountName', selected?.status?.displayName ?? '', false);
  };

  const retryLists = () => {
    void Promise.all([accountsQuery.refetch(), assignmentsQuery.refetch()]);
  };

  return (
    <OsacForm>
      <Stack hasGutter>
        {mode === 'available' ? (
          <StackItem>
            <Content component="p">
              {t(
                'Billing is optional at registration. Link an account now, or finish and set it up later.',
              )}
            </Content>
          </StackItem>
        ) : (
          <StackItem>
            <BillingStepStatusAlert mode={mode} />
          </StackItem>
        )}

        <StackItem>
          <CardRadioField
            name="billingChoice"
            label={t('Billing choice')}
            selectedLabel={t('Selected')}
            fieldId="tenant-billing-choice"
            options={choiceOptions}
            selectedValue={selectedChoice}
          />
        </StackItem>

        {isLinking ? (
          <StackItem>
            <LinkBillingAccountFields
              providerOptions={[{ value: providerKey, label: providerName }]}
              providerKey={providerKey}
              options={accountOptions}
              providerName={providerName}
              consoleUrl={consoleUrl}
              isLoading={isLoading}
              hasLoadError={hasLoadError}
              isEmpty={isEmpty}
              onSelect={handleAccountSelect}
              onRetry={retryLists}
            />
          </StackItem>
        ) : (
          <StackItem>
            {renderExternalBillingIdField(t('Optional. Not checked against the platform.'))}
          </StackItem>
        )}
      </Stack>
    </OsacForm>
  );
};

export default TenantBillingStep;
