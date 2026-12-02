import { buildLogsCsv, csvCell, logsCsvFilename, LOGS_CSV_HEADER } from '@/utils/logsCsv';

const at = (iso: string) => new Date(iso);

describe('csvCell', () => {
  it('leaves plain values unquoted', () => {
    expect(csvCell('Pull start')).toBe('Pull start');
    expect(csvCell(42)).toBe('42');
  });

  it('quotes commas, quotes and line breaks (RFC 4180)', () => {
    expect(csvCell('a, b')).toBe('"a, b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(csvCell('cr\r\nlf')).toBe('"cr\r\nlf"');
  });

  it('neutralises spreadsheet formula prefixes', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('@sum')).toBe("'@sum");
  });

  it('renders null and undefined as empty cells', () => {
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(null)).toBe('');
  });
});

describe('buildLogsCsv', () => {
  it('writes a header and one row per log, oldest first, including details', () => {
    const csv = buildLogsCsv([
      {
        id: 'log_2',
        message: '❌ Network error with https://kaiba.vercel.app/api/proxy/pb/health',
        timestamp: at('2026-12-02T19:28:05.000Z'),
        status: 'error',
        details: 'timeout after 3000ms',
      },
      {
        id: 'log_1',
        message: 'Pull start [startup] run=abc',
        timestamp: at('2026-12-02T19:28:01.000Z'),
        status: 'info',
      },
    ]);

    const lines = csv.split('\r\n');
    expect(lines[0]).toBe(LOGS_CSV_HEADER.join(','));
    expect(lines[1]).toBe('2026-12-02T19:28:01.000Z,info,Pull start [startup] run=abc,,log_1');
    expect(lines[2]).toBe(
      '2026-12-02T19:28:05.000Z,error,❌ Network error with https://kaiba.vercel.app/api/proxy/pb/health,timeout after 3000ms,log_2'
    );
    expect(lines).toHaveLength(3);
  });

  it('keeps JSON details with commas and quotes in a single cell', () => {
    const details = JSON.stringify({ status: 403, message: 'Only superusers can perform this action.' });
    const csv = buildLogsCsv([
      { id: 'x', message: 'Push failed', timestamp: at('2026-12-02T00:00:00.000Z'), status: 'error', details },
    ]);
    const row = csv.split('\r\n')[1];
    expect(row).toBe(
      '2026-12-02T00:00:00.000Z,error,Push failed,"{""status"":403,""message"":""Only superusers can perform this action.""}",x'
    );
  });

  it('tolerates timestamps that arrive as strings or invalid dates', () => {
    const csv = buildLogsCsv([
      { id: 'a', message: 'm', timestamp: '2026-12-02T01:02:03.000Z' as unknown as Date, status: 'info' },
      { id: 'b', message: 'n', timestamp: new Date('nope'), status: 'info' },
    ]);
    const rows = csv.split('\r\n').slice(1);
    expect(rows[0].startsWith('2026-12-02T01:02:03.000Z,')).toBe(true);
    expect(rows[1].startsWith(',info,n')).toBe(true);
  });

  it('returns only the header when there are no logs', () => {
    expect(buildLogsCsv([])).toBe(LOGS_CSV_HEADER.join(','));
  });
});

describe('logsCsvFilename', () => {
  it('builds a filesystem-safe, sortable name', () => {
    expect(logsCsvFilename(at('2026-12-02T19:28:05.123Z'), 'web')).toBe('kaiba-sync-logs-web-2026-12-02T19-28-05Z.csv');
  });
});
