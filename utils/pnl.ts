import type { Stock } from '@/types/stocks';

export interface Pnl {
  /** Dollars gained (+) or lost (-) against what was paid. */
  amount: number;
  /** The same as a percent of what was paid. */
  percent: number;
}

const isPositive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/** Unrealized PnL of one holding, or null when its cost, price or quantity is unknown. */
export const holdingPnl = (
  stock: Pick<Stock, 'quantity' | 'purchasePrice'>,
  currentPrice: number | undefined
): Pnl | null => {
  if (!isPositive(stock.purchasePrice) || !isPositive(currentPrice) || !isPositive(stock.quantity)) return null;
  const cost = stock.purchasePrice * stock.quantity;
  const amount = (currentPrice - stock.purchasePrice) * stock.quantity;
  return { amount, percent: (amount / cost) * 100 };
};

/** PnL summed over the holdings that have a known cost; null when none do. */
export const totalPnl = (
  stocks: Array<Pick<Stock, 'symbol' | 'quantity' | 'purchasePrice'>>,
  prices: Record<string, number>
): Pnl | null => {
  let amount = 0;
  let cost = 0;
  for (const stock of stocks) {
    const pnl = holdingPnl(stock, prices[stock.symbol]);
    if (!pnl) continue;
    amount += pnl.amount;
    cost += (stock.purchasePrice as number) * stock.quantity;
  }
  return cost > 0 ? { amount, percent: (amount / cost) * 100 } : null;
};

/** +$1,234 / -$56.78: whole dollars from $1,000 up. */
export const formatPnlAmount = (amount: number): string => {
  const sign = amount > 0 ? '+' : amount < 0 ? '-' : '';
  const abs = Math.abs(amount);
  const digits = abs >= 1000 ? 0 : 2;
  return `${sign}$${abs.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
};

/** +12.3% / -4.0% */
export const formatPnlPercent = (percent: number): string =>
  `${percent > 0 ? '+' : ''}${percent.toFixed(1)}%`;
