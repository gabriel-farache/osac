import { Card, CardBody, CardTitle, Gallery, GalleryItem } from '@patternfly/react-core';

import { useTranslation } from '../../hooks/useTranslation';

interface BillingSummaryCardsProps {
  providerName: string;
  activeAccountCount?: number;
  linkedTenantCount?: number;
}

const formatCount = (count?: number) => (count === undefined ? '—' : String(count));

const BillingSummaryCards = ({
  providerName,
  activeAccountCount,
  linkedTenantCount,
}: BillingSummaryCardsProps) => {
  const { t } = useTranslation();
  const cards = [
    {
      label: t('Active {{provider}} accounts', { provider: providerName }),
      value: formatCount(activeAccountCount),
    },
    {
      label: t('Linked OSAC tenants'),
      value: formatCount(linkedTenantCount),
    },
  ];

  return (
    <Gallery hasGutter minWidths={{ default: '240px' }}>
      {cards.map((card) => (
        <GalleryItem key={card.label}>
          <Card component="article" aria-label={card.label}>
            <CardTitle>{card.label}</CardTitle>
            <CardBody>{card.value}</CardBody>
          </Card>
        </GalleryItem>
      ))}
    </Gallery>
  );
};

export default BillingSummaryCards;
