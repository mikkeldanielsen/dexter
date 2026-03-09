import YahooFinance from 'yahoo-finance2';
import type { ApiParams, ApiResponse } from './types.js';
import { getSecFilings, getSecFilingItems } from './sec-edgar.js';

const yahooFinance = new YahooFinance({
  suppressNotices: ['yahooSurvey'],
});

const STOCK_TICKER_FALLBACK = [
  'AAPL',
  'MSFT',
  'NVDA',
  'AMZN',
  'GOOGL',
  'META',
  'TSLA',
  'BRK-B',
  'JPM',
  'V',
];

const CRYPTO_TICKER_FALLBACK = ['BTC-USD', 'ETH-USD', 'SOL-USD', 'XRP-USD', 'BNB-USD', 'DOGE-USD'];

export class YahooEndpointUnsupportedError extends Error {
  constructor(endpoint: string, details?: string) {
    super(
      details
        ? `[Yahoo Finance] unsupported endpoint ${endpoint}: ${details}`
        : `[Yahoo Finance] unsupported endpoint ${endpoint}`
    );
    this.name = 'YahooEndpointUnsupportedError';
  }
}

function unsupported(endpoint: string, details?: string): never {
  throw new YahooEndpointUnsupportedError(endpoint, details);
}

function toObject(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function toArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function toStringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function toNumberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function numberOrNull(value: unknown): number | null {
  const parsed = toNumberValue(value);
  return parsed === undefined ? null : parsed;
}

function dateToIso(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseDateInput(raw: string | undefined, fallback: Date): Date {
  if (!raw) {
    return fallback;
  }
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed;
}

function parseDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

function compareByDateDesc(a: Record<string, unknown>, b: Record<string, unknown>): number {
  const aDate = parseDate(a.report_period);
  const bDate = parseDate(b.report_period);
  if (!aDate || !bDate) {
    return 0;
  }
  return bDate.getTime() - aDate.getTime();
}

function getTicker(params: ApiParams): string {
  const raw = params.ticker;
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('[Yahoo Finance] ticker is required');
  }
  return raw.trim().toUpperCase();
}

function getLimit(params: ApiParams, fallback: number): number {
  const raw = params.limit;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(1, Math.floor(raw));
  }
  if (typeof raw === 'string') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      return Math.max(1, Math.floor(parsed));
    }
  }
  return fallback;
}

function ensurePeriod(period: string | undefined): 'annual' | 'quarterly' | 'ttm' {
  if (period === 'annual' || period === 'quarterly' || period === 'ttm') {
    return period;
  }
  return 'annual';
}

function extractChartQuotes(chartResult: unknown, ticker: string): Array<Record<string, unknown>> {
  const root = toObject(chartResult);
  const quotes = toArray(root.quotes);

  const normalized: Array<Record<string, unknown>> = [];
  for (const row of quotes) {
    const quote = toObject(row);
    const date = parseDate(quote.date);
    if (!date) {
      continue;
    }
    normalized.push({
      ticker,
      date: dateToIso(date),
      open: numberOrNull(quote.open),
      high: numberOrNull(quote.high),
      low: numberOrNull(quote.low),
      close: numberOrNull(quote.close),
      adj_close: numberOrNull(quote.adjclose),
      volume: numberOrNull(quote.volume),
    });
  }

  return normalized.sort((a, b) => {
    const aDate = parseDate(a.date);
    const bDate = parseDate(b.date);
    if (!aDate || !bDate) {
      return 0;
    }
    return aDate.getTime() - bDate.getTime();
  });
}

function aggregateByYear(rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const grouped = new Map<string, Array<Record<string, unknown>>>();

  for (const row of rows) {
    const date = toStringValue(row.date);
    if (!date) {
      continue;
    }
    const year = date.slice(0, 4);
    const bucket = grouped.get(year) || [];
    bucket.push(row);
    grouped.set(year, bucket);
  }

  const years = [...grouped.keys()].sort((a, b) => a.localeCompare(b));
  return years.map((year) => {
    const bucket = grouped.get(year) || [];
    const sorted = [...bucket].sort((a, b) => {
      const aDate = toStringValue(a.date) || '';
      const bDate = toStringValue(b.date) || '';
      return aDate.localeCompare(bDate);
    });

    const open = numberOrNull(sorted[0]?.open);
    const close = numberOrNull(sorted[sorted.length - 1]?.close);
    const highs = sorted.map((entry) => toNumberValue(entry.high)).filter((n): n is number => n !== undefined);
    const lows = sorted.map((entry) => toNumberValue(entry.low)).filter((n): n is number => n !== undefined);
    const volumes = sorted.map((entry) => toNumberValue(entry.volume)).filter((n): n is number => n !== undefined);

    return {
      ticker: toStringValue(sorted[0]?.ticker) || '',
      date: `${year}-12-31`,
      open,
      high: highs.length > 0 ? Math.max(...highs) : null,
      low: lows.length > 0 ? Math.min(...lows) : null,
      close,
      adj_close: close,
      volume: volumes.length > 0 ? volumes.reduce((sum, n) => sum + n, 0) : null,
    };
  });
}

function withDateFilters(rows: Array<Record<string, unknown>>, params: ApiParams): Array<Record<string, unknown>> {
  const exact = toStringValue(params.report_period);
  const gt = toStringValue(params.report_period_gt);
  const gte = toStringValue(params.report_period_gte);
  const lt = toStringValue(params.report_period_lt);
  const lte = toStringValue(params.report_period_lte);

  const exactDate = parseDate(exact);
  const gtDate = parseDate(gt);
  const gteDate = parseDate(gte);
  const ltDate = parseDate(lt);
  const lteDate = parseDate(lte);

  return rows.filter((row) => {
    const reportPeriod = parseDate(row.report_period);
    if (!reportPeriod) {
      return false;
    }
    if (exactDate && reportPeriod.getTime() !== exactDate.getTime()) {
      return false;
    }
    if (gtDate && reportPeriod <= gtDate) {
      return false;
    }
    if (gteDate && reportPeriod < gteDate) {
      return false;
    }
    if (ltDate && reportPeriod >= ltDate) {
      return false;
    }
    if (lteDate && reportPeriod > lteDate) {
      return false;
    }
    return true;
  });
}

function lookbackStartForPeriod(period: 'annual' | 'quarterly' | 'ttm', limit: number): Date {
  const now = new Date();
  const start = new Date(now);
  if (period === 'annual') {
    start.setUTCFullYear(now.getUTCFullYear() - Math.max(limit + 1, 5));
    return start;
  }
  if (period === 'quarterly') {
    start.setUTCMonth(now.getUTCMonth() - Math.max(limit + 1, 8) * 3);
    return start;
  }
  start.setUTCMonth(now.getUTCMonth() - Math.max(limit + 1, 8));
  return start;
}

function normalizeFundamentalRows(
  rawRows: unknown,
  ticker: string,
  period: 'annual' | 'quarterly' | 'ttm'
): Array<Record<string, unknown>> {
  const rows = toArray(rawRows);

  return rows
    .map((row) => {
      const source = toObject(row);
      const date = parseDate(source.date);
      if (!date) {
        return null;
      }

      const normalized: Record<string, unknown> = {
        ticker,
        report_period: dateToIso(date),
        period,
      };

      for (const [key, value] of Object.entries(source)) {
        if (key === 'date') {
          continue;
        }
        normalized[key] = value;
      }

      return normalized;
    })
    .filter((row): row is Record<string, unknown> => row !== null)
    .sort(compareByDateDesc);
}

async function fetchFundamentals(
  ticker: string,
  module: 'financials' | 'balance-sheet' | 'cash-flow' | 'all',
  period: 'annual' | 'quarterly' | 'ttm',
  params: ApiParams
): Promise<Array<Record<string, unknown>>> {
  const limit = getLimit(params, 4);
  const type = period === 'ttm' ? 'trailing' : period;
  const period1 = lookbackStartForPeriod(period, limit);

  const rows = (await yahooFinance.fundamentalsTimeSeries(ticker, {
    module,
    type,
    period1,
    period2: new Date(),
  })) as unknown;

  const normalized = normalizeFundamentalRows(rows, ticker, period);
  const filtered = withDateFilters(normalized, params);
  return filtered.slice(0, limit);
}

function extractNumber(record: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = toNumberValue(record[key]);
    if (value !== undefined) {
      return value;
    }
  }
  return null;
}

function buildHistoricalMetrics(
  rows: Array<Record<string, unknown>>,
  snapshot: Record<string, unknown>
): Array<Record<string, unknown>> {
  return rows.map((row) => {
    const revenue = extractNumber(row, ['totalRevenue', 'annualTotalRevenue', 'quarterlyTotalRevenue', 'trailingTotalRevenue']);
    const netIncome = extractNumber(row, ['netIncome', 'annualNetIncome', 'quarterlyNetIncome', 'trailingNetIncome']);
    const grossProfit = extractNumber(row, ['grossProfit', 'annualGrossProfit', 'quarterlyGrossProfit', 'trailingGrossProfit']);
    const operatingIncome = extractNumber(row, ['operatingIncome', 'annualOperatingIncome', 'quarterlyOperatingIncome', 'trailingOperatingIncome']);
    const operatingCashFlow = extractNumber(row, ['operatingCashFlow', 'annualOperatingCashFlow', 'quarterlyOperatingCashFlow', 'trailingOperatingCashFlow']);
    const freeCashFlow = extractNumber(row, ['freeCashFlow', 'annualFreeCashFlow', 'quarterlyFreeCashFlow', 'trailingFreeCashFlow']);
    const totalAssets = extractNumber(row, ['totalAssets', 'annualTotalAssets', 'quarterlyTotalAssets', 'trailingTotalAssets']);
    const totalDebt = extractNumber(row, ['totalDebt', 'annualTotalDebt', 'quarterlyTotalDebt', 'trailingTotalDebt']);
    const equity = extractNumber(row, ['stockholdersEquity', 'totalEquityGrossMinorityInterest']);
    const epsDiluted = extractNumber(row, ['dilutedEPS', 'annualDilutedEPS', 'quarterlyDilutedEPS', 'trailingDilutedEPS']);

    const margin = (numerator: number | null, denominator: number | null): number | null => {
      if (numerator === null || denominator === null || denominator === 0) {
        return null;
      }
      return numerator / denominator;
    };

    const leverage = (numerator: number | null, denominator: number | null): number | null => {
      if (numerator === null || denominator === null || denominator === 0) {
        return null;
      }
      return numerator / denominator;
    };

    return {
      ticker: row.ticker,
      report_period: row.report_period,
      period: row.period,
      revenue,
      net_income: netIncome,
      gross_profit: grossProfit,
      operating_income: operatingIncome,
      operating_cash_flow: operatingCashFlow,
      free_cash_flow: freeCashFlow,
      total_assets: totalAssets,
      total_debt: totalDebt,
      shareholders_equity: equity,
      eps_diluted: epsDiluted,
      gross_margin: margin(grossProfit, revenue),
      operating_margin: margin(operatingIncome, revenue),
      net_margin: margin(netIncome, revenue),
      debt_to_equity: leverage(totalDebt, equity),
      debt_to_assets: leverage(totalDebt, totalAssets),
      market_cap: snapshot.market_cap,
      trailing_pe: snapshot.trailing_pe,
      forward_pe: snapshot.forward_pe,
      price_to_book: snapshot.price_to_book,
      peg_ratio: snapshot.peg_ratio,
    };
  });
}

async function getQuoteAndSummary(ticker: string): Promise<{
  quote: Record<string, unknown>;
  summary: Record<string, unknown>;
}> {
  const [quoteRaw, summaryRaw] = await Promise.all([
    yahooFinance.quote(ticker),
    yahooFinance.quoteSummary(ticker, {
      modules: ['summaryDetail', 'defaultKeyStatistics', 'financialData', 'price'],
    }),
  ]);

  return {
    quote: toObject(quoteRaw),
    summary: toObject(summaryRaw),
  };
}

function buildMetricsSnapshot(
  ticker: string,
  quote: Record<string, unknown>,
  summary: Record<string, unknown>
): Record<string, unknown> {
  const summaryDetail = toObject(summary.summaryDetail);
  const defaultKeyStats = toObject(summary.defaultKeyStatistics);
  const financialData = toObject(summary.financialData);
  const priceModule = toObject(summary.price);

  return {
    ticker,
    market_cap: numberOrNull(quote.marketCap) ?? numberOrNull(summaryDetail.marketCap) ?? numberOrNull(priceModule.marketCap),
    enterprise_value: numberOrNull(defaultKeyStats.enterpriseValue),
    trailing_pe: numberOrNull(summaryDetail.trailingPE),
    forward_pe: numberOrNull(summaryDetail.forwardPE),
    peg_ratio: numberOrNull(defaultKeyStats.pegRatio),
    price_to_book: numberOrNull(defaultKeyStats.priceToBook),
    price_to_sales: numberOrNull(summaryDetail.priceToSalesTrailing12Months),
    enterprise_to_ebitda: numberOrNull(defaultKeyStats.enterpriseToEbitda),
    enterprise_to_revenue: numberOrNull(defaultKeyStats.enterpriseToRevenue),
    profit_margin: numberOrNull(financialData.profitMargins),
    operating_margin: numberOrNull(financialData.operatingMargins),
    gross_margin: numberOrNull(financialData.grossMargins),
    return_on_assets: numberOrNull(financialData.returnOnAssets),
    return_on_equity: numberOrNull(financialData.returnOnEquity),
    revenue_growth: numberOrNull(financialData.revenueGrowth),
    earnings_growth: numberOrNull(financialData.earningsGrowth),
    current_ratio: numberOrNull(financialData.currentRatio),
    quick_ratio: numberOrNull(financialData.quickRatio),
    debt_to_equity: numberOrNull(financialData.debtToEquity),
    total_revenue_ttm: numberOrNull(financialData.totalRevenue),
    free_cash_flow_ttm: numberOrNull(financialData.freeCashflow),
    operating_cash_flow_ttm: numberOrNull(financialData.operatingCashflow),
    eps_trailing: numberOrNull(defaultKeyStats.trailingEps),
    eps_forward: numberOrNull(defaultKeyStats.forwardEps),
    dividend_yield: numberOrNull(summaryDetail.dividendYield),
    beta: numberOrNull(defaultKeyStats.beta),
  };
}

function filingDateFilter(rows: Array<Record<string, unknown>>, params: ApiParams): Array<Record<string, unknown>> {
  const exact = parseDate(params.filing_date);
  const gt = parseDate(params.filing_date_gt);
  const gte = parseDate(params.filing_date_gte);
  const lt = parseDate(params.filing_date_lt);
  const lte = parseDate(params.filing_date_lte);

  return rows.filter((row) => {
    const filingDate = parseDate(row.filing_date);
    if (!filingDate) {
      return false;
    }
    if (exact && filingDate.getTime() !== exact.getTime()) return false;
    if (gt && filingDate <= gt) return false;
    if (gte && filingDate < gte) return false;
    if (lt && filingDate >= lt) return false;
    if (lte && filingDate > lte) return false;
    return true;
  });
}

export async function callYahooApi(endpoint: string, params: ApiParams): Promise<ApiResponse> {
  if (endpoint === '/filings/') {
    return getSecFilings(params);
  }

  if (endpoint === '/filings/items/') {
    return getSecFilingItems(params);
  }

  if (endpoint === '/prices/snapshot/') {
    const ticker = getTicker(params);
    const quote = toObject(await yahooFinance.quote(ticker));

    return {
      data: {
        snapshot: {
          ticker,
          name: toStringValue(quote.longName) || toStringValue(quote.shortName),
          exchange: toStringValue(quote.fullExchangeName) || toStringValue(quote.exchange),
          market_state: toStringValue(quote.marketState),
          currency: toStringValue(quote.currency),
          market_time: parseDate(quote.regularMarketTime)?.toISOString() || null,
          open: numberOrNull(quote.regularMarketOpen),
          high: numberOrNull(quote.regularMarketDayHigh),
          low: numberOrNull(quote.regularMarketDayLow),
          close: numberOrNull(quote.regularMarketPrice),
          previous_close: numberOrNull(quote.regularMarketPreviousClose),
          change: numberOrNull(quote.regularMarketChange),
          change_percent: numberOrNull(quote.regularMarketChangePercent),
          volume: numberOrNull(quote.regularMarketVolume),
          market_cap: numberOrNull(quote.marketCap),
        },
      },
      url: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}`,
    };
  }

  if (endpoint === '/prices/') {
    const ticker = getTicker(params);
    const interval = toStringValue(params.interval) || 'day';
    const startDate = parseDateInput(toStringValue(params.start_date), new Date(Date.now() - 365 * 24 * 60 * 60 * 1000));
    const endDate = parseDateInput(toStringValue(params.end_date), new Date());

    const yahooInterval = interval === 'week' ? '1wk' : interval === 'month' || interval === 'year' ? '1mo' : '1d';
    const chart = await yahooFinance.chart(ticker, {
      period1: startDate,
      period2: endDate,
      interval: yahooInterval,
    });

    const rows = extractChartQuotes(chart, ticker);
    const prices = interval === 'year' ? aggregateByYear(rows) : rows;

    return {
      data: { prices },
      url: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}/history?p=${encodeURIComponent(ticker)}`,
    };
  }

  if (endpoint === '/prices/snapshot/tickers/') {
    return {
      data: { tickers: STOCK_TICKER_FALLBACK },
      url: 'https://finance.yahoo.com/',
    };
  }

  if (endpoint === '/crypto/prices/snapshot/') {
    const ticker = getTicker(params);
    const quote = toObject(await yahooFinance.quote(ticker));

    return {
      data: {
        snapshot: {
          ticker,
          name: toStringValue(quote.longName) || toStringValue(quote.shortName),
          currency: toStringValue(quote.currency),
          market_time: parseDate(quote.regularMarketTime)?.toISOString() || null,
          open: numberOrNull(quote.regularMarketOpen),
          high: numberOrNull(quote.regularMarketDayHigh),
          low: numberOrNull(quote.regularMarketDayLow),
          close: numberOrNull(quote.regularMarketPrice),
          previous_close: numberOrNull(quote.regularMarketPreviousClose),
          change: numberOrNull(quote.regularMarketChange),
          change_percent: numberOrNull(quote.regularMarketChangePercent),
          volume: numberOrNull(quote.regularMarketVolume),
        },
      },
      url: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}`,
    };
  }

  if (endpoint === '/crypto/prices/') {
    const ticker = getTicker(params);
    const interval = toStringValue(params.interval) || 'day';
    const multiplier = typeof params.interval_multiplier === 'number' ? Math.max(1, Math.floor(params.interval_multiplier)) : 1;
    const startDate = parseDateInput(toStringValue(params.start_date), new Date(Date.now() - 365 * 24 * 60 * 60 * 1000));
    const endDate = parseDateInput(toStringValue(params.end_date), new Date());

    let yahooInterval: '1m' | '2m' | '5m' | '15m' | '30m' | '60m' | '90m' | '1d' | '1wk' | '1mo' | '3mo';
    if (interval === 'minute') {
      if (multiplier <= 1) yahooInterval = '1m';
      else if (multiplier <= 2) yahooInterval = '2m';
      else if (multiplier <= 5) yahooInterval = '5m';
      else if (multiplier <= 15) yahooInterval = '15m';
      else if (multiplier <= 30) yahooInterval = '30m';
      else if (multiplier <= 60) yahooInterval = '60m';
      else yahooInterval = '90m';
    } else if (interval === 'week') {
      yahooInterval = '1wk';
    } else if (interval === 'month') {
      yahooInterval = '1mo';
    } else if (interval === 'year') {
      yahooInterval = '3mo';
    } else {
      yahooInterval = '1d';
    }

    const chart = await yahooFinance.chart(ticker, {
      period1: startDate,
      period2: endDate,
      interval: yahooInterval,
    });

    const rows = extractChartQuotes(chart, ticker);
    const prices = interval === 'year' ? aggregateByYear(rows) : rows;

    return {
      data: { prices },
      url: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}/history?p=${encodeURIComponent(ticker)}`,
    };
  }

  if (endpoint === '/crypto/prices/tickers/') {
    return {
      data: { tickers: CRYPTO_TICKER_FALLBACK },
      url: 'https://finance.yahoo.com/crypto/',
    };
  }

  if (endpoint === '/news') {
    const ticker = getTicker(params);
    const limit = Math.min(getLimit(params, 5), 10);
    const result = toObject(
      await yahooFinance.search(ticker, {
        quotesCount: 0,
        newsCount: limit,
      })
    );

    const news = toArray(result.news).map((entry) => {
      const item = toObject(entry);
      return {
        ticker,
        title: toStringValue(item.title),
        publisher: toStringValue(item.publisher),
        published_at: parseDate(item.providerPublishTime)?.toISOString() || null,
        url: toStringValue(item.link),
        related_tickers: toArray(item.relatedTickers).map((value) => String(value)),
      };
    });

    return {
      data: { news },
      url: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}/news?p=${encodeURIComponent(ticker)}`,
    };
  }

  if (endpoint === '/analyst-estimates/') {
    const ticker = getTicker(params);
    const period = toStringValue(params.period) === 'quarterly' ? 'quarterly' : 'annual';
    const summary = toObject(
      await yahooFinance.quoteSummary(ticker, {
        modules: ['earningsTrend', 'financialData', 'recommendationTrend'],
      })
    );

    const earningsTrend = toObject(summary.earningsTrend);
    const trend = toArray(earningsTrend.trend)
      .map((entry) => toObject(entry))
      .filter((entry) => {
        const p = toStringValue(entry.period) || '';
        return period === 'quarterly' ? p.toLowerCase().includes('q') : p.toLowerCase().includes('y');
      })
      .map((entry) => {
        const earningsEstimate = toObject(entry.earningsEstimate);
        const revenueEstimate = toObject(entry.revenueEstimate);
        return {
          ticker,
          period: toStringValue(entry.period),
          growth: numberOrNull(entry.growth),
          eps_estimate_avg: numberOrNull(earningsEstimate.avg),
          eps_estimate_low: numberOrNull(earningsEstimate.low),
          eps_estimate_high: numberOrNull(earningsEstimate.high),
          eps_analyst_count: numberOrNull(earningsEstimate.numberOfAnalysts),
          revenue_estimate_avg: numberOrNull(revenueEstimate.avg),
          revenue_estimate_low: numberOrNull(revenueEstimate.low),
          revenue_estimate_high: numberOrNull(revenueEstimate.high),
          revenue_analyst_count: numberOrNull(revenueEstimate.numberOfAnalysts),
        };
      });

    const financialData = toObject(summary.financialData);
    const recommendationTrend = toObject(summary.recommendationTrend);
    const recommendationRows = toArray(recommendationTrend.trend).map((entry) => toObject(entry));

    return {
      data: {
        analyst_estimates: trend,
        consensus: {
          target_high_price: numberOrNull(financialData.targetHighPrice),
          target_mean_price: numberOrNull(financialData.targetMeanPrice),
          target_low_price: numberOrNull(financialData.targetLowPrice),
          recommendation_key: toStringValue(financialData.recommendationKey),
          recommendation_mean: numberOrNull(financialData.recommendationMean),
          recommendation_trend: recommendationRows,
        },
      },
      url: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}/analysis?p=${encodeURIComponent(ticker)}`,
    };
  }

  if (endpoint === '/insider-trades/') {
    const ticker = getTicker(params);
    const limit = Math.min(getLimit(params, 10), 1000);
    const summary = toObject(
      await yahooFinance.quoteSummary(ticker, {
        modules: ['insiderTransactions'],
      })
    );

    const insiderTransactions = toObject(summary.insiderTransactions);
    const transactions = toArray(insiderTransactions.transactions)
      .map((entry) => {
        const item = toObject(entry);
        const filingDate = parseDate(item.startDate);
        return {
          ticker,
          filing_date: filingDate ? dateToIso(filingDate) : null,
          insider_name: toStringValue(item.filerName),
          insider_relationship: toStringValue(item.filerRelation),
          transaction_text: toStringValue(item.transactionText),
          ownership: toStringValue(item.ownership),
          shares: numberOrNull(item.shares),
          value: numberOrNull(item.value),
          filer_url: toStringValue(item.filerUrl),
          raw: item,
        };
      })
      .filter((entry) => entry.filing_date !== null);

    const filtered = filingDateFilter(transactions, params).slice(0, limit);

    return {
      data: { insider_trades: filtered },
      url: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}/insider-transactions?p=${encodeURIComponent(ticker)}`,
    };
  }

  if (endpoint === '/financials/income-statements/') {
    const ticker = getTicker(params);
    const period = ensurePeriod(toStringValue(params.period));
    const rows = await fetchFundamentals(ticker, 'financials', period, params);

    return {
      data: { income_statements: rows },
      url: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}/financials?p=${encodeURIComponent(ticker)}`,
    };
  }

  if (endpoint === '/financials/balance-sheets/') {
    const ticker = getTicker(params);
    const period = ensurePeriod(toStringValue(params.period));
    const rows = await fetchFundamentals(ticker, 'balance-sheet', period, params);

    return {
      data: { balance_sheets: rows },
      url: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}/balance-sheet?p=${encodeURIComponent(ticker)}`,
    };
  }

  if (endpoint === '/financials/cash-flow-statements/') {
    const ticker = getTicker(params);
    const period = ensurePeriod(toStringValue(params.period));
    const rows = await fetchFundamentals(ticker, 'cash-flow', period, params);

    return {
      data: { cash_flow_statements: rows },
      url: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}/cash-flow?p=${encodeURIComponent(ticker)}`,
    };
  }

  if (endpoint === '/financials/') {
    const ticker = getTicker(params);
    const period = ensurePeriod(toStringValue(params.period));
    const [incomeStatements, balanceSheets, cashFlows] = await Promise.all([
      fetchFundamentals(ticker, 'financials', period, params),
      fetchFundamentals(ticker, 'balance-sheet', period, params),
      fetchFundamentals(ticker, 'cash-flow', period, params),
    ]);

    const mergedByPeriod = new Map<string, Record<string, unknown>>();
    const addRows = (rows: Array<Record<string, unknown>>, key: 'income_statement' | 'balance_sheet' | 'cash_flow_statement') => {
      for (const row of rows) {
        const periodKey = toStringValue(row.report_period);
        if (!periodKey) {
          continue;
        }
        const existing = mergedByPeriod.get(periodKey) || {
          ticker,
          report_period: periodKey,
          period: row.period,
        };
        existing[key] = row;
        mergedByPeriod.set(periodKey, existing);
      }
    };

    addRows(incomeStatements, 'income_statement');
    addRows(balanceSheets, 'balance_sheet');
    addRows(cashFlows, 'cash_flow_statement');

    const financials = [...mergedByPeriod.values()].sort(compareByDateDesc);

    return {
      data: { financials },
      url: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}/financials?p=${encodeURIComponent(ticker)}`,
    };
  }

  if (endpoint === '/financial-metrics/snapshot/') {
    const ticker = getTicker(params);
    const { quote, summary } = await getQuoteAndSummary(ticker);
    const snapshot = buildMetricsSnapshot(ticker, quote, summary);

    return {
      data: { snapshot },
      url: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}/key-statistics?p=${encodeURIComponent(ticker)}`,
    };
  }

  if (endpoint === '/financial-metrics/') {
    const ticker = getTicker(params);
    const period = ensurePeriod(toStringValue(params.period));
    const [rows, quoteAndSummary] = await Promise.all([
      fetchFundamentals(ticker, 'all', period, params),
      getQuoteAndSummary(ticker),
    ]);

    const snapshot = buildMetricsSnapshot(ticker, quoteAndSummary.quote, quoteAndSummary.summary);
    const financialMetrics = buildHistoricalMetrics(rows, snapshot);

    return {
      data: { financial_metrics: financialMetrics },
      url: `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}/key-statistics?p=${encodeURIComponent(ticker)}`,
    };
  }

  if (endpoint === '/financials/segmented-revenues/') {
    unsupported(endpoint, 'segment-level revenue history is not available via Yahoo Finance public endpoints');
  }

  unsupported(endpoint);
}
