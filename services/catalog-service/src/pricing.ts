import type { PricedTier, ScreenLayout, ShowFormat } from '@cinebook/contracts/catalog';

export const FORMAT_MULTIPLIER: Record<ShowFormat, number> = {
  '2D': 1.0,
  '3D': 1.2,
  IMAX: 1.5,
  '4DX': 1.8,
};

/**
 * Multiplies tier base price (in paise) by the show format multiplier and rounds
 * to whole rupees (nearest 100 paise).
 */
export function computeTierPricePaise(basePricePaise: number, format: ShowFormat): number {
  const multiplier = FORMAT_MULTIPLIER[format];
  const rupees = Math.round((basePricePaise * multiplier) / 100);
  return rupees * 100;
}

export function computeShowTiers(layout: ScreenLayout, format: ShowFormat): PricedTier[] {
  return layout.tiers.map((tier) => ({
    name: tier.name,
    rows: tier.rows,
    pricePaise: computeTierPricePaise(tier.price, format),
  }));
}

export function computeLayoutCapacity(layout: ScreenLayout): number {
  const totalSeats = layout.rows.length * layout.seatsPerRow;
  const blockedUnique = new Set(layout.blocked).size;
  return totalSeats - blockedUnique;
}
