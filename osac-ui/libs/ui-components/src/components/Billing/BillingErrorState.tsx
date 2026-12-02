import { EmptyState, EmptyStateBody } from '@patternfly/react-core';
import ExclamationTriangleIcon from '@patternfly/react-icons/dist/esm/icons/exclamation-triangle-icon';
import type { TFunction } from 'i18next';

import { type SafeBillingError, mapBillingConnectError } from '../../api/v1/billing-errors';
import { useTranslation } from '../../hooks/useTranslation';

const billingErrorExplanation = (error: SafeBillingError, t: TFunction): string => {
  switch (error.reasonCode) {
    case 'BILLING_NOT_CONFIGURED':
      return t('Billing is not configured for this deployment.');
    case 'BILLING_PROVIDER_UNAVAILABLE':
    case 'UNAVAILABLE':
    case 'TIMEOUT':
      return t('The billing provider is unavailable. Try again later.');
    default:
      break;
  }
  if (error.kind === 'unavailable') {
    return t('The billing provider is unavailable. Try again later.');
  }
  return t('Billing data could not be loaded. Try again later.');
};

interface BillingErrorStateProps {
  title: string;
  error: unknown;
}

const BillingErrorState = ({ title, error }: BillingErrorStateProps) => {
  const { t } = useTranslation();
  const safeError = mapBillingConnectError(error);

  return (
    <EmptyState icon={ExclamationTriangleIcon} titleText={title} headingLevel="h2" status="danger">
      <EmptyStateBody>{billingErrorExplanation(safeError, t)}</EmptyStateBody>
      {safeError.reasonCode && (
        <EmptyStateBody>
          {t('Reason code: {{code}}', { code: safeError.reasonCode })}
        </EmptyStateBody>
      )}
    </EmptyState>
  );
};

export default BillingErrorState;
