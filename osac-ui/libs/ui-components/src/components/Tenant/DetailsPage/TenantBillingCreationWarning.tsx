import { Link } from 'react-router-dom';
import { Alert } from '@patternfly/react-core';

import { TenantBillingAssignmentConnectionState } from '@osac/types/private';

import { tenantBillingAssignmentStateLabel } from '../../../api/v1/billing-account';
import type { SafeBillingError } from '../../../api/v1/billing-errors';
import { useTranslation } from '../../../hooks/useTranslation';
import { assignmentErrorExplanation } from '../../Billing/billingAssignmentErrors';

export interface TenantBillingCreationWarningData {
  state: 'pending' | 'failed';
  error: SafeBillingError;
}

interface TenantBillingCreationWarningProps {
  warning: TenantBillingCreationWarningData;
}

const TenantBillingCreationWarning = ({ warning }: TenantBillingCreationWarningProps) => {
  const { t } = useTranslation();
  const stateLabel =
    warning.state === 'pending'
      ? tenantBillingAssignmentStateLabel(TenantBillingAssignmentConnectionState.PENDING, t)
      : tenantBillingAssignmentStateLabel(TenantBillingAssignmentConnectionState.FAILED, t);

  return (
    <Alert variant="warning" title={t('Tenant registered, but billing needs attention')} isInline>
      <p>{t('The tenant was created successfully and was not removed.')}</p>
      <p>
        <strong>{stateLabel}</strong>
      </p>
      {warning.error.reasonCode && (
        <p>{t('Reason code: {{code}}', { code: warning.error.reasonCode })}</p>
      )}
      <p>{assignmentErrorExplanation(warning.error, t)}</p>
      <p>
        {warning.state === 'pending'
          ? t('An administrator can finish or re-submit this assignment from the Billing page.')
          : t('An administrator can review the billing assignment from the Billing page.')}
      </p>
      <Link to="/admin/billing">{t('Billing page')}</Link>
    </Alert>
  );
};

export default TenantBillingCreationWarning;
