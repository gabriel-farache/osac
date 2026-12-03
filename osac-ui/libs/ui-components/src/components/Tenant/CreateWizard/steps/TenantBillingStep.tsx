import {
  Card,
  CardBody,
  CardHeader,
  Content,
  FormGroup,
  Grid,
  GridItem,
  Label,
  Spinner,
  Split,
  SplitItem,
  Stack,
  StackItem,
  TextInput,
} from '@patternfly/react-core';
import { useFormikContext } from 'formik';

import { useBillingAccounts, useTenantBillingAssignments } from '../../../../api/v1/billing';
import { useTranslation } from '../../../../hooks/useTranslation';
import { billingAccountSelectOptions } from '../../../Billing/billingAssignment';
import TextField from '../../../Form/base/TextField';
import OsacForm from '../../../Form/OsacForm';
import { TenantValues } from '../values';
import BillingStepStatusAlert from './BillingStepStatusAlert';
import LinkBillingAccountFields from './LinkBillingAccountFields';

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
  providerName?: string;
}

const TenantBillingStep = ({ mode, providerName = '' }: TenantBillingStepProps) => {
  const { t } = useTranslation();
  const { values, setFieldValue } = useFormikContext<TenantValues>();
  const shouldLoadAccounts = mode === 'available' && values.billingChoice === 'link';
  const accountsQuery = useBillingAccounts({}, { enabled: shouldLoadAccounts });
  const assignmentsQuery = useTenantBillingAssignments({}, { enabled: shouldLoadAccounts });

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
          <OsacForm>
            <TextField
              name="externalBillingId"
              label={t('External billing ID')}
              fieldId="tenant-external-billing-id"
              placeholder={t('e.g. A00078421')}
            />
          </OsacForm>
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
  const choices = mode === 'available' ? (['link', 'later'] as const) : (['later'] as const);
  const accounts = accountsQuery.data ?? [];
  const assignments = assignmentsQuery.data ?? [];
  const accountOptions = billingAccountSelectOptions(accounts, assignments, t);
  const isLoading = shouldLoadAccounts && (accountsQuery.isLoading || assignmentsQuery.isLoading);
  const hasLoadError = shouldLoadAccounts && (accountsQuery.isError || assignmentsQuery.isError);
  const isEmpty = shouldLoadAccounts && !isLoading && !hasLoadError && accounts.length === 0;

  const updateChoice = (choice: 'link' | 'later') => {
    void setFieldValue('billingChoice', choice, true);
  };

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

        {mode === 'available' && (
          <StackItem>
            <FormGroup label={t('Billing provider')} fieldId="tenant-billing-provider">
              <TextInput
                id="tenant-billing-provider"
                aria-label={t('Billing provider')}
                value={providerName}
                readOnly
              />
            </FormGroup>
          </StackItem>
        )}

        <StackItem>
          <FormGroup label={t('Billing choice')} fieldId="tenant-billing-choice" role="radiogroup">
            <Grid hasGutter>
              {choices.map((choice) => {
                const isLink = choice === 'link';
                const title = isLink ? t('Link a billing account now') : t('Set up billing later');
                const description = isLink
                  ? t('Recommended when the account is already available on a billing platform.')
                  : t(
                      'Register without billing now and link an account from tenant details later.',
                    );
                const choiceId = `tenant-billing-choice-${choice}`;
                const isSelected = selectedChoice === choice;

                return (
                  <GridItem key={choice} md={6}>
                    <Card isSelectable isSelected={isSelected} isFullHeight>
                      <CardHeader
                        selectableActions={{
                          variant: 'single',
                          isHidden: true,
                          name: 'tenant-billing-choice',
                          selectableActionId: choiceId,
                          selectableActionAriaLabelledby: `${choiceId}-title`,
                          onChange: (_event, checked) => checked && updateChoice(choice),
                        }}
                      >
                        <Split hasGutter>
                          <SplitItem isFilled>
                            <strong id={`${choiceId}-title`}>{title}</strong>
                          </SplitItem>
                          {isSelected && (
                            <SplitItem>
                              <Label color="grey" isCompact>
                                {t('Selected')}
                              </Label>
                            </SplitItem>
                          )}
                        </Split>
                      </CardHeader>
                      <CardBody>{description}</CardBody>
                    </Card>
                  </GridItem>
                );
              })}
            </Grid>
          </FormGroup>
        </StackItem>

        {mode === 'available' && selectedChoice === 'link' && (
          <StackItem>
            <LinkBillingAccountFields
              options={accountOptions}
              providerName={providerName}
              isLoading={isLoading}
              hasLoadError={hasLoadError}
              isEmpty={isEmpty}
              onSelect={handleAccountSelect}
              onRetry={retryLists}
            />
          </StackItem>
        )}
      </Stack>
    </OsacForm>
  );
};

export default TenantBillingStep;
