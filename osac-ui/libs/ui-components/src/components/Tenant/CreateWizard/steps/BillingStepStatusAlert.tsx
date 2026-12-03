import { Alert } from '@patternfly/react-core';

import { useTranslation } from '../../../../hooks/useTranslation';

export type BillingStepStatusMode = 'unavailable' | 'permission-denied' | 'status-error';

interface BillingStepStatusAlertProps {
  mode: BillingStepStatusMode;
}

const BillingStepStatusAlert = ({ mode }: BillingStepStatusAlertProps) => {
  const { t } = useTranslation();
  const copy: Record<BillingStepStatusMode, { title: string; body: string }> = {
    unavailable: {
      title: t('Billing provider unavailable'),
      body: t(
        'The billing provider is unavailable. You can register without billing and set it up later.',
      ),
    },
    'permission-denied': {
      title: t('Permission denied'),
      body: t(
        'You do not have permission to check billing setup. You can register without billing and set it up later.',
      ),
    },
    'status-error': {
      title: t('Billing setup could not be checked'),
      body: t(
        'Billing setup could not be checked. You can register without billing and set it up later.',
      ),
    },
  };

  return (
    <Alert variant="warning" isInline title={copy[mode].title}>
      {copy[mode].body}
    </Alert>
  );
};

export default BillingStepStatusAlert;
