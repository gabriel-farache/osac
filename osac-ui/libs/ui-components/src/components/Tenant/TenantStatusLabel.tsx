import type { TFunction } from 'i18next';

import { TenantState } from '@osac/types/private';

import {
  ResourceStatusLabel,
  StatusLabelProps,
} from '../../components/Resource/ResourceStatusLabel';
import { useTranslation } from '../../hooks/useTranslation';

interface TenantStatusLabelProps {
  state?: TenantState;
}

const tenantStatusMap = (t: TFunction): Record<TenantState, StatusLabelProps> => ({
  [TenantState.SYNCED]: {
    status: 'ready',
    text: t('Active'),
  },
  [TenantState.FAILED]: {
    status: 'failed',
    text: t('Failed'),
  },
  [TenantState.PENDING]: {
    status: 'progressing',
    text: t('Pending activation'),
  },
  [TenantState.UNSPECIFIED]: {
    status: 'unspecified',
    text: t('Unspecified'),
  },
});

// TenantState is the IDP sync state; these labels are presentation mapping, not a separate lifecycle field.
export const tenantStatusLabelText = (state: TenantState | undefined, t: TFunction): string => {
  const statuses = tenantStatusMap(t);
  return statuses[state ?? TenantState.UNSPECIFIED]?.text ?? statuses[TenantState.UNSPECIFIED].text;
};

const TenantStatusLabel = ({ state }: TenantStatusLabelProps) => {
  const { t } = useTranslation();

  const statusMap = tenantStatusMap(t);

  const status = (state && statusMap[state]) || statusMap[TenantState.UNSPECIFIED];

  return <ResourceStatusLabel {...status} />;
};

export default TenantStatusLabel;
