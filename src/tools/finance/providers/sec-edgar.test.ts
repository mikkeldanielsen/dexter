import { afterEach, describe, expect, test } from 'bun:test';
import { getSecFilings, getSecFilingItems } from './sec-edgar.js';

type FetchResponse = {
  status?: number;
  body: string;
  contentType?: string;
};

function createJsonResponse(value: unknown): FetchResponse {
  return {
    body: JSON.stringify(value),
    contentType: 'application/json',
  };
}

function installMockFetch(urlMap: Record<string, FetchResponse>) {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    const mocked = urlMap[url];
    if (!mocked) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }

    return new Response(mocked.body, {
      status: mocked.status ?? 200,
      headers: {
        'content-type': mocked.contentType ?? 'text/plain',
      },
    });
  }) as typeof fetch;

  return () => {
    globalThis.fetch = originalFetch;
  };
}

const AAPL_TICKERS = {
  '0': {
    ticker: 'AAPL',
    cik_str: 320193,
  },
};

const AAPL_SUBMISSIONS = {
  cik: '0000320193',
  name: 'Apple Inc.',
  filings: {
    recent: {
      accessionNumber: ['0000320193-25-000079', '0000320193-25-000050'],
      form: ['10-K', '8-K'],
      filingDate: ['2025-11-01', '2025-08-15'],
      reportDate: ['2025-09-27', ''],
      acceptanceDateTime: ['2025-11-01T12:00:00.000Z', '2025-08-15T08:00:00.000Z'],
      primaryDocument: ['aapl-20250927.htm', 'aapl-8k.htm'],
    },
  },
};

const AAPL_SUBMISSIONS_10Q = {
  cik: '0000320193',
  name: 'Apple Inc.',
  filings: {
    recent: {
      accessionNumber: ['0000320193-25-000031'],
      form: ['10-Q'],
      filingDate: ['2025-08-01'],
      reportDate: ['2025-06-28'],
      acceptanceDateTime: ['2025-08-01T10:00:00.000Z'],
      primaryDocument: ['aapl-20250628x10q.htm'],
    },
  },
};

const CIK_TICKER_URL = 'https://www.sec.gov/files/company_tickers.json';
const SUBMISSIONS_URL = 'https://data.sec.gov/submissions/CIK0000320193.json';
const TEN_K_URL =
  'https://www.sec.gov/Archives/edgar/data/320193/000032019325000079/aapl-20250927.htm';
const TEN_Q_URL =
  'https://www.sec.gov/Archives/edgar/data/320193/000032019325000031/aapl-20250628x10q.htm';

const TEN_K_HTML = `
<html>
  <body>
    <h1>Annual Report</h1>
    <h2>Item 1. Business</h2>
    <p>Apple designs, manufactures, and markets smartphones and related services.</p>
    <h2>Item 1A. Risk Factors</h2>
    <p>Macroeconomic volatility may negatively impact consumer demand and margins.</p>
    <h2>Item 1B. Unresolved Staff Comments</h2>
    <p>None.</p>
  </body>
</html>
`;

const TEN_Q_HTML = `
<html>
  <body>
    <h1>Quarterly Report</h1>
    <h2>Part I</h2>
    <h3>Item 1. Financial Statements</h3>
    <p>Condensed consolidated financial statements are included in this section.</p>
    <h3>Item 2. Management's Discussion and Analysis</h3>
    <p>Revenue growth was driven by Services and iPhone performance.</p>
    <h2>Part II</h2>
    <h3>Item 1A. Risk Factors</h3>
    <p>Refer to annual report risk factors with updates for macro conditions.</p>
  </body>
</html>
`;

const TEN_K_WITH_TOC_HTML = `
<html>
  <body>
    <h1>Form 10-K</h1>
    <h2>Table of Contents</h2>
    <p>Item 1. Business ............................................. 3</p>
    <p>Item 1A. Risk Factors ........................................ 12</p>
    <p>Item 1B. Unresolved Staff Comments ........................... 26</p>
    <p>See Item 1A for additional discussion.</p>

    <h2>Item 1. Business</h2>
    <p>Core products include iPhone, Mac, and Services.</p>
    <p>In this section we reference Item 1A in passing.</p>

    <h2>Item 1A. Risk Factors</h2>
    <p>Primary business risk is supply chain concentration and geopolitical volatility.</p>
    <p>Additional risk includes demand variability across product cycles.</p>

    <h2>Item 1B. Unresolved Staff Comments</h2>
    <p>None.</p>
  </body>
</html>
`;

describe('SEC EDGAR provider', () => {
  let restoreFetch: (() => void) | null = null;

  afterEach(() => {
    if (restoreFetch) {
      restoreFetch();
      restoreFetch = null;
    }
  });

  test('returns filing metadata filtered by filing type', async () => {
    restoreFetch = installMockFetch({
      [CIK_TICKER_URL]: createJsonResponse(AAPL_TICKERS),
      [SUBMISSIONS_URL]: createJsonResponse(AAPL_SUBMISSIONS),
    });

    const result = await getSecFilings({
      ticker: 'AAPL',
      filing_type: ['10-K'],
      limit: 5,
    });

    const filings = (result.data.filings as Array<Record<string, unknown>>) || [];
    expect(result.url).toBe(SUBMISSIONS_URL);
    expect(filings.length).toBe(1);
    expect(filings[0]?.filing_type).toBe('10-K');
    expect(filings[0]?.accession_number).toBe('0000320193-25-000079');
  });

  test('extracts requested 10-K item content from filing document', async () => {
    restoreFetch = installMockFetch({
      [CIK_TICKER_URL]: createJsonResponse(AAPL_TICKERS),
      [SUBMISSIONS_URL]: createJsonResponse(AAPL_SUBMISSIONS),
      [TEN_K_URL]: {
        body: TEN_K_HTML,
        contentType: 'text/html',
      },
    });

    const result = await getSecFilingItems({
      ticker: 'AAPL',
      filing_type: '10-K',
      accession_number: '0000320193-25-000079',
      item: ['Item-1A'],
    });

    const items = (result.data.items as Array<Record<string, unknown>>) || [];
    expect(result.url).toBe(TEN_K_URL);
    expect(items.length).toBe(1);
    expect(items[0]?.name).toBe('Item-1A');
    expect(String(items[0]?.content || '')).toContain('Risk Factors');
    expect(String(items[0]?.content || '')).toContain('Macroeconomic volatility');
    expect((result.data.missing_items as unknown[]) || []).toEqual([]);
  });

  test('extracts requested 10-Q item content from Part I', async () => {
    restoreFetch = installMockFetch({
      [CIK_TICKER_URL]: createJsonResponse(AAPL_TICKERS),
      [SUBMISSIONS_URL]: createJsonResponse(AAPL_SUBMISSIONS_10Q),
      [TEN_Q_URL]: {
        body: TEN_Q_HTML,
        contentType: 'text/html',
      },
    });

    const result = await getSecFilingItems({
      ticker: 'AAPL',
      filing_type: '10-Q',
      accession_number: '0000320193-25-000031',
      item: ['Part-1,Item-2'],
    });

    const items = (result.data.items as Array<Record<string, unknown>>) || [];
    expect(result.url).toBe(TEN_Q_URL);
    expect(items.length).toBe(1);
    expect(items[0]?.name).toBe('Part-1,Item-2');
    expect(String(items[0]?.content || '')).toContain("Management's Discussion and Analysis");
    expect(String(items[0]?.content || '')).toContain('Revenue growth was driven');
  });

  test('filters table-of-contents noise when extracting 10-K item sections', async () => {
    restoreFetch = installMockFetch({
      [CIK_TICKER_URL]: createJsonResponse(AAPL_TICKERS),
      [SUBMISSIONS_URL]: createJsonResponse(AAPL_SUBMISSIONS),
      [TEN_K_URL]: {
        body: TEN_K_WITH_TOC_HTML,
        contentType: 'text/html',
      },
    });

    const result = await getSecFilingItems({
      ticker: 'AAPL',
      filing_type: '10-K',
      accession_number: '0000320193-25-000079',
      item: ['Item-1A'],
    });

    const items = (result.data.items as Array<Record<string, unknown>>) || [];
    expect(items.length).toBe(1);

    const content = String(items[0]?.content || '');
    expect(content).toContain('Primary business risk is supply chain concentration');
    expect(content).not.toContain('Table of Contents');
    expect(content).not.toContain('........................................');
  });
});
