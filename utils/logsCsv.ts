// ===============================================
// File: utils/logsCsv.ts
// Purpose: turn sync log entries into an RFC 4180 CSV for offline debugging.
// Notes:
// • Pure (no platform imports) so it is unit-testable; saving lives in sync/exportLogsCsv.ts.
// • Rows are sorted oldest → newest and include the full `details` text.
// • Cells starting with = + - @ get a leading ' so spreadsheets don't run them as formulas.
// ===============================================

export interface CsvLogEntry {
  id: string;
  message: string;
  timestamp: Date;
  status: string;
  details?: string;
}

export const LOGS_CSV_HEADER = ['timestamp', 'status', 'message', 'details', 'id'] as const;

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

export const csvCell = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (FORMULA_PREFIX.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const toDate = (value: unknown): Date | null => {
  const date = value instanceof Date ? value : new Date(value as string);
  return Number.isNaN(date.getTime()) ? null : date;
};

export const buildLogsCsv = (logs: ReadonlyArray<CsvLogEntry>): string => {
  const rows = logs
    .map((log, index) => ({ log, index, date: toDate(log.timestamp) }))
    // undated rows go last; ties keep their original order
    .sort((a, b) => {
      const at = a.date?.getTime() ?? Number.POSITIVE_INFINITY;
      const bt = b.date?.getTime() ?? Number.POSITIVE_INFINITY;
      return at === bt ? a.index - b.index : at - bt;
    })
    .map(({ log, date }) =>
      [date ? date.toISOString() : '', log.status, log.message, log.details, log.id].map(csvCell).join(',')
    );
  return [LOGS_CSV_HEADER.join(','), ...rows].join('\r\n');
};

export const logsCsvFilename = (date: Date, platform: string): string =>
  `kaiba-sync-logs-${platform}-${date.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/:/g, '-')}.csv`;
