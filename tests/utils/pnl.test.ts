import { holdingPnl, totalPnl, formatPnlAmount, formatPnlPercent } from '@/utils/pnl';
import { sanitizeCostInput, parseCostInput } from '@/components/stocks/AvgCostInput';

describe('holdingPnl', () => {
  it('computes gain against cost', () => {
    expect(holdingPnl({ quantity: 10, purchasePrice: 100 }, 120)).toEqual({ amount: 200, percent: 20 });
  });

  it('computes a loss', () => {
    const pnl = holdingPnl({ quantity: 4, purchasePrice: 50 }, 40)!;
    expect(pnl.amount).toBe(-40);
    expect(pnl.percent).toBe(-20);
  });

  it('is null without a cost or a price', () => {
    expect(holdingPnl({ quantity: 10 }, 120)).toBeNull();
    expect(holdingPnl({ quantity: 10, purchasePrice: 100 }, undefined)).toBeNull();
    expect(holdingPnl({ quantity: 10, purchasePrice: 100 }, 0)).toBeNull();
  });
});

describe('totalPnl', () => {
  it('sums only holdings with a cost, weighting percent by cost', () => {
    const total = totalPnl(
      [
        { symbol: 'A', quantity: 10, purchasePrice: 100 }, // cost 1000, +200
        { symbol: 'B', quantity: 1, purchasePrice: 1000 }, // cost 1000, -100
        { symbol: 'C', quantity: 5 }, // no cost: skipped
      ],
      { A: 120, B: 900, C: 50 }
    )!;
    expect(total.amount).toBe(100);
    expect(total.percent).toBe(5);
  });

  it('is null when no holding has a cost', () => {
    expect(totalPnl([{ symbol: 'C', quantity: 5 }], { C: 50 })).toBeNull();
  });
});

describe('formatting', () => {
  it('formats amounts and percents with signs', () => {
    expect(formatPnlAmount(56.785)).toBe('+$56.79');
    expect(formatPnlAmount(-1234.5)).toBe('-$1,235');
    expect(formatPnlAmount(0)).toBe('$0.00');
    expect(formatPnlPercent(12.345)).toBe('+12.3%');
    expect(formatPnlPercent(-4)).toBe('-4.0%');
  });
});

describe('cost input', () => {
  it('keeps digits and one decimal point', () => {
    expect(sanitizeCostInput('$1,2a3.4.56789')).toBe('123.4567');
    expect(sanitizeCostInput('88')).toBe('88');
  });

  it('parses blank and invalid as undefined', () => {
    expect(parseCostInput('')).toBeUndefined();
    expect(parseCostInput('0')).toBeUndefined();
    expect(parseCostInput('142.5')).toBe(142.5);
  });
});
