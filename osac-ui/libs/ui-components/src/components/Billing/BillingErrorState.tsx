import { EmptyState, EmptyStateBody } from '@patternfly/react-core';
import ExclamationTriangleIcon from '@patternfly/react-icons/dist/esm/icons/exclamation-triangle-icon';

import { billingLoadErrorExplanation } from './billingAssignmentErrors';
import { mapBillingConnectError } from '../../api/v1/billing-errors';
import { useTranslation } from '../../hooks/useTranslation';

interface BillingErrorStateProps {
  title: string;
  error: unknown;
}

const BillingErrorState = ({ title, error }: BillingErrorStateProps) => {
  const { t } = useTranslation();
  const safeError = mapBillingConnectError(error);

  return (
    <EmptyState icon={ExclamationTriangleIcon} titleText={title} headingLevel="h2" status="danger">
      <EmptyStateBody>{billingLoadErrorExplanation(safeError, t)}</EmptyStateBody>
      {safeError.reasonCode && (
        <EmptyStateBody>
          {t('Reason code: {{code}}', { code: safeError.reasonCode })}
        </EmptyStateBody>
      )}
    </EmptyState>
  );
};

export default BillingErrorState;
