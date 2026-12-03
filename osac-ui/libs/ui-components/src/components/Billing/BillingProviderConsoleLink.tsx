import { Button } from '@patternfly/react-core';
import ExternalLinkAltIcon from '@patternfly/react-icons/dist/esm/icons/external-link-alt-icon';

import { billingProviderDisplayName, safeProviderConsoleUrl } from '../../api/v1/billing-provider';
import { useTranslation } from '../../hooks/useTranslation';

interface BillingProviderConsoleLinkProps {
  providerKey: string;
  consoleUrl?: string;
  variant: 'primary' | 'link';
  isSmall?: boolean;
}

const BillingProviderConsoleLink = ({
  providerKey,
  consoleUrl,
  variant,
  isSmall = false,
}: BillingProviderConsoleLinkProps) => {
  const { t } = useTranslation();
  const href = safeProviderConsoleUrl(consoleUrl);

  if (!href) {
    return null;
  }

  return (
    <Button
      component="a"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      variant={variant}
      size={isSmall ? 'sm' : undefined}
      icon={<ExternalLinkAltIcon />}
    >
      {t('Open {{provider}}', { provider: billingProviderDisplayName(providerKey) })}
      <span className="pf-v6-screen-reader">{t('(opens in a new tab)')}</span>
    </Button>
  );
};

export default BillingProviderConsoleLink;
