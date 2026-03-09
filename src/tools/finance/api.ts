import { readCache, writeCache, describeRequest } from '../../utils/cache.js';
import { logger } from '../../utils/logger.js';
import { callFinancialDatasetsApi, hasFinancialDatasetsKey } from './providers/financialdatasets.js';
import { callYahooApi } from './providers/yahoo.js';
import type { ApiParams, ApiResponse } from './providers/types.js';

type FinanceProvider = 'yahoo' | 'financialdatasets';

interface ProviderResult {
  provider: FinanceProvider;
  response: ApiResponse;
}

function resolveProviderOrder(): FinanceProvider[] {
  const preferred = process.env.FINANCE_PROVIDER?.toLowerCase();
  const canUseFinancialDatasets = hasFinancialDatasetsKey();

  if (preferred === 'financialdatasets') {
    return canUseFinancialDatasets ? ['financialdatasets', 'yahoo'] : ['yahoo'];
  }

  return canUseFinancialDatasets ? ['yahoo', 'financialdatasets'] : ['yahoo'];
}

async function callProvider(
  provider: FinanceProvider,
  endpoint: string,
  params: ApiParams,
  label: string
): Promise<ApiResponse> {
  if (provider === 'yahoo') {
    return callYahooApi(endpoint, params);
  }
  return callFinancialDatasetsApi(endpoint, params, label);
}

async function callWithFallback(
  endpoint: string,
  params: ApiParams,
  label: string
): Promise<ProviderResult> {
  const providers = resolveProviderOrder();
  const failures: string[] = [];

  for (const provider of providers) {
    try {
      const response = await callProvider(provider, endpoint, params, label);
      return { provider, response };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`${provider}: ${message}`);

      const providerIndex = providers.indexOf(provider);
      const shouldTryNextProvider = providerIndex < providers.length - 1;

      if (!shouldTryNextProvider) {
        throw error;
      }
    }
  }

  throw new Error(`Finance request failed for ${label}: ${failures.join(' | ')}`);
}

export type { ApiResponse };

/**
 * Remove redundant fields from API payloads before they are returned to the LLM.
 * This reduces token usage while preserving the financial metrics needed for analysis.
 */
export function stripFieldsDeep(value: unknown, fields: readonly string[]): unknown {
  const fieldsToStrip = new Set(fields);

  function walk(node: unknown): unknown {
    if (Array.isArray(node)) {
      return node.map(walk);
    }

    if (!node || typeof node !== 'object') {
      return node;
    }

    const record = node as Record<string, unknown>;
    const cleaned: Record<string, unknown> = {};

    for (const [key, child] of Object.entries(record)) {
      if (fieldsToStrip.has(key)) {
        continue;
      }
      cleaned[key] = walk(child);
    }

    return cleaned;
  }

  return walk(value);
}

export async function callApi(
  endpoint: string,
  params: ApiParams,
  options?: { cacheable?: boolean }
): Promise<ApiResponse> {
  const label = describeRequest(endpoint, params);

  // Check local cache first — avoids redundant network calls for immutable data
  if (options?.cacheable) {
    const cached = readCache(endpoint, params);
    if (cached) {
      return cached;
    }
  }

  const { provider, response } = await callWithFallback(endpoint, params, label);
  const { data, url } = response;

  // Persist for future requests when the caller marked the response as cacheable
  if (options?.cacheable) {
    writeCache(endpoint, params, data, url);
  }

  logger.debug(`[Finance API] provider=${provider} request=${label}`);

  return { data, url };
}
