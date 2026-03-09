import { logger } from '../../../utils/logger.js';
import type { ApiParams, ApiResponse } from './types.js';

const BASE_URL = 'https://api.financialdatasets.ai';

export function hasFinancialDatasetsKey(): boolean {
  return Boolean(process.env.FINANCIAL_DATASETS_API_KEY);
}

export async function callFinancialDatasetsApi(
  endpoint: string,
  params: ApiParams,
  label: string
): Promise<ApiResponse> {
  const FINANCIAL_DATASETS_API_KEY = process.env.FINANCIAL_DATASETS_API_KEY;

  if (!FINANCIAL_DATASETS_API_KEY) {
    throw new Error('[Financial Datasets API] FINANCIAL_DATASETS_API_KEY is not set');
  }

  const url = new URL(`${BASE_URL}${endpoint}`);

  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) {
      continue;
    }
    if (Array.isArray(value)) {
      value.forEach((v) => url.searchParams.append(key, v));
      continue;
    }
    url.searchParams.append(key, String(value));
  }

  let response: Response;
  try {
    response = await fetch(url.toString(), {
      headers: {
        'x-api-key': FINANCIAL_DATASETS_API_KEY,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error(`[Financial Datasets API] network error: ${label} - ${message}`);
    throw new Error(`[Financial Datasets API] request failed for ${label}: ${message}`);
  }

  if (!response.ok) {
    const detail = `${response.status} ${response.statusText}`;
    logger.error(`[Financial Datasets API] error: ${label} - ${detail}`);
    throw new Error(`[Financial Datasets API] request failed: ${detail}`);
  }

  const data = await response.json().catch(() => {
    const detail = `invalid JSON (${response.status} ${response.statusText})`;
    logger.error(`[Financial Datasets API] parse error: ${label} - ${detail}`);
    throw new Error(`[Financial Datasets API] request failed: ${detail}`);
  });

  return { data, url: url.toString() };
}
