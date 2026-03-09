import type { ApiParams, ApiResponse } from './types.js';

export interface FilingItemType {
  name: string;
  title: string;
  description: string;
}

export interface FilingItemTypes {
  '10-K': FilingItemType[];
  '10-Q': FilingItemType[];
}

type FilingType = '10-K' | '10-Q' | '8-K';

interface SecFilingRecord {
  accessionNumber: string;
  form: string;
  filingDate: string;
  reportDate?: string;
  acceptanceDateTime?: string;
  primaryDocument: string;
  cik: string;
  companyName: string;
}

const SEC_BASE = 'https://www.sec.gov';
const SEC_DATA_BASE = 'https://data.sec.gov';
const DEFAULT_USER_AGENT = 'Dexter/1.0 (open-source financial research agent)';
const MAX_SECTION_CHARS = 12000;

const TEN_K_ITEMS: FilingItemType[] = [
  { name: 'Item-1', title: 'Business', description: 'Overview of the business, strategy, and operations.' },
  { name: 'Item-1A', title: 'Risk Factors', description: 'Material risks that could affect performance.' },
  { name: 'Item-1B', title: 'Unresolved Staff Comments', description: 'Outstanding SEC staff comments, if any.' },
  { name: 'Item-1C', title: 'Cybersecurity', description: 'Cybersecurity governance, strategy, and incidents.' },
  { name: 'Item-2', title: 'Properties', description: 'Information about significant physical properties.' },
  { name: 'Item-3', title: 'Legal Proceedings', description: 'Material legal proceedings and related disclosures.' },
  { name: 'Item-4', title: 'Mine Safety Disclosures', description: 'Mine safety disclosure information when applicable.' },
  { name: 'Item-5', title: 'Market for Registrant Securities', description: 'Trading market, dividends, and shareholder matters.' },
  { name: 'Item-6', title: 'Reserved', description: 'Reserved section in modern 10-K filings.' },
  { name: 'Item-7', title: 'MD&A', description: 'Management discussion of results, liquidity, and outlook.' },
  { name: 'Item-7A', title: 'Market Risk', description: 'Quantitative and qualitative market risk disclosures.' },
  { name: 'Item-8', title: 'Financial Statements', description: 'Audited financial statements and supplementary data.' },
  { name: 'Item-9', title: 'Changes in Disagreements', description: 'Auditor changes and accounting disagreements.' },
  { name: 'Item-9A', title: 'Controls and Procedures', description: 'Disclosure controls and internal control assessment.' },
  { name: 'Item-9B', title: 'Other Information', description: 'Additional information not otherwise reported.' },
  { name: 'Item-9C', title: 'Foreign Jurisdiction Inspections', description: 'HFCAA and related disclosures, when applicable.' },
  { name: 'Item-10', title: 'Directors and Governance', description: 'Information about directors, officers, and governance.' },
  { name: 'Item-11', title: 'Executive Compensation', description: 'Executive compensation disclosures.' },
  { name: 'Item-12', title: 'Security Ownership', description: 'Ownership and related stockholder information.' },
  { name: 'Item-13', title: 'Certain Relationships', description: 'Related-party transactions and independence.' },
  { name: 'Item-14', title: 'Principal Accountant Fees', description: 'Audit and non-audit fee disclosures.' },
  { name: 'Item-15', title: 'Exhibits and Schedules', description: 'Exhibits, financial schedules, and signatures.' },
];

const TEN_Q_ITEMS: FilingItemType[] = [
  { name: 'Part-1,Item-1', title: 'Financial Statements', description: 'Interim financial statements and notes.' },
  { name: 'Part-1,Item-2', title: 'MD&A', description: 'Quarterly management discussion and analysis.' },
  { name: 'Part-1,Item-3', title: 'Market Risk', description: 'Market risk updates for the quarter.' },
  { name: 'Part-1,Item-4', title: 'Controls and Procedures', description: 'Quarterly controls and procedures disclosures.' },
  { name: 'Part-2,Item-1', title: 'Legal Proceedings', description: 'Updates to material legal proceedings.' },
  { name: 'Part-2,Item-1A', title: 'Risk Factors', description: 'Updates to previously disclosed risk factors.' },
  { name: 'Part-2,Item-2', title: 'Unregistered Sales', description: 'Unregistered securities and use of proceeds.' },
  { name: 'Part-2,Item-3', title: 'Defaults Upon Senior Securities', description: 'Any defaults and related disclosures.' },
  { name: 'Part-2,Item-4', title: 'Mine Safety Disclosures', description: 'Mine safety disclosures when applicable.' },
  { name: 'Part-2,Item-5', title: 'Other Information', description: 'Other reportable quarterly information.' },
  { name: 'Part-2,Item-6', title: 'Exhibits', description: 'List of exhibits filed with the report.' },
];

export const SEC_FILING_ITEM_TYPES: FilingItemTypes = {
  '10-K': TEN_K_ITEMS,
  '10-Q': TEN_Q_ITEMS,
};

let tickerToCikCache: Map<string, string> | null = null;

function secHeaders(): HeadersInit {
  return {
    'User-Agent': process.env.SEC_API_USER_AGENT || DEFAULT_USER_AGENT,
    Accept: 'application/json, text/plain, text/html',
  };
}

function toObject(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((entry) => (entry == null ? '' : String(entry)));
}

function maybeString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function toNumber(value: string | number | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallback;
}

function normalizeTicker(raw: string): string {
  return raw.trim().toUpperCase();
}

function normalizeAccession(raw: string): string {
  return raw.replace(/\s+/g, '').trim();
}

function stripAccessionDashes(accessionNumber: string): string {
  return accessionNumber.replace(/-/g, '');
}

function noLeadingZeroes(cik: string): string {
  return cik.replace(/^0+/, '') || '0';
}

function formatDate(raw: Date): string {
  const year = raw.getUTCFullYear();
  const month = String(raw.getUTCMonth() + 1).padStart(2, '0');
  const day = String(raw.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function coerceDate(raw: string | undefined): Date | null {
  if (!raw) {
    return null;
  }
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function filingTypeFromForm(form: string): FilingType | null {
  const normalized = form.toUpperCase().trim();
  if (normalized.startsWith('10-K')) {
    return '10-K';
  }
  if (normalized.startsWith('10-Q')) {
    return '10-Q';
  }
  if (normalized.startsWith('8-K')) {
    return '8-K';
  }
  return null;
}

function buildFilingUrl(cik: string, accessionNumber: string, primaryDocument: string): string {
  const cikDir = noLeadingZeroes(cik);
  const accessionDir = stripAccessionDashes(accessionNumber);
  const encodedDocument = primaryDocument
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `${SEC_BASE}/Archives/edgar/data/${cikDir}/${accessionDir}/${encodedDocument}`;
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: secHeaders() });
  if (!response.ok) {
    throw new Error(`[SEC] request failed: ${response.status} ${response.statusText}`);
  }
  return response.json();
}

async function fetchText(url: string): Promise<{ body: string; contentType: string }> {
  const response = await fetch(url, { headers: secHeaders() });
  if (!response.ok) {
    throw new Error(`[SEC] filing fetch failed: ${response.status} ${response.statusText}`);
  }
  return {
    body: await response.text(),
    contentType: response.headers.get('content-type') || '',
  };
}

async function getTickerToCikMap(): Promise<Map<string, string>> {
  if (tickerToCikCache) {
    return tickerToCikCache;
  }

  const data = await fetchJson(`${SEC_BASE}/files/company_tickers.json`);
  const root = toObject(data);
  const map = new Map<string, string>();

  for (const entry of Object.values(root)) {
    const row = toObject(entry);
    const ticker = maybeString(row.ticker);
    const cikValue = row.cik_str;
    if (!ticker || (typeof cikValue !== 'number' && typeof cikValue !== 'string')) {
      continue;
    }
    const cik = String(cikValue).padStart(10, '0');
    map.set(normalizeTicker(ticker), cik);
  }

  tickerToCikCache = map;
  return map;
}

function rowsFromRecentFilings(submissions: unknown): SecFilingRecord[] {
  const root = toObject(submissions);
  const filings = toObject(root.filings);
  const recent = toObject(filings.recent);

  const accessionNumbers = toStringArray(recent.accessionNumber);
  const forms = toStringArray(recent.form);
  const filingDates = toStringArray(recent.filingDate);
  const reportDates = toStringArray(recent.reportDate);
  const acceptanceDateTimes = toStringArray(recent.acceptanceDateTime);
  const primaryDocuments = toStringArray(recent.primaryDocument);

  const cik = maybeString(root.cik) || '';
  const companyName = maybeString(root.name) || '';

  const rows: SecFilingRecord[] = [];
  for (let index = 0; index < accessionNumbers.length; index += 1) {
    const accessionNumber = accessionNumbers[index] || '';
    const form = forms[index] || '';
    const filingDate = filingDates[index] || '';
    const primaryDocument = primaryDocuments[index] || '';
    if (!accessionNumber || !form || !filingDate || !primaryDocument) {
      continue;
    }
    rows.push({
      accessionNumber,
      form,
      filingDate,
      reportDate: reportDates[index] || undefined,
      acceptanceDateTime: acceptanceDateTimes[index] || undefined,
      primaryDocument,
      cik,
      companyName,
    });
  }
  return rows;
}

function supplementalSubmissionFiles(submissions: unknown): string[] {
  const root = toObject(submissions);
  const filings = toObject(root.filings);
  const files = filings.files;
  if (!Array.isArray(files)) {
    return [];
  }
  return files
    .map((entry) => maybeString(toObject(entry).name))
    .filter((name): name is string => Boolean(name));
}

function normalizeRequestedFilingTypes(value: string | string[] | undefined): FilingType[] | null {
  if (!value) {
    return null;
  }
  const list = Array.isArray(value) ? value : [value];
  const normalized = list
    .map((entry) => entry.trim().toUpperCase())
    .map((entry): FilingType | null => {
      if (entry === '10-K') return '10-K';
      if (entry === '10-Q') return '10-Q';
      if (entry === '8-K') return '8-K';
      return null;
    })
    .filter((entry): entry is FilingType => entry !== null);
  return normalized.length > 0 ? normalized : null;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, code) => String.fromCharCode(parseInt(code, 16)));
}

function normalizeWhitespace(input: string): string {
  return input
    .replace(/\r/g, '\n')
    .replace(/[\t\f\v]+/g, ' ')
    .replace(/\u00a0/g, ' ')
    .replace(/[ ]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function htmlToText(html: string): string {
  const withoutScript = html.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gis, ' ');
  const withoutStyle = withoutScript.replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gis, ' ');
  const withLineBreaks = withoutStyle
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d)>/gi, '\n')
    .replace(/<p\b[^>]*>/gi, '\n')
    .replace(/<div\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ');
  const textOnly = withLineBreaks.replace(/<[^>]+>/g, ' ');
  return normalizeWhitespace(decodeHtmlEntities(textOnly));
}

function filingBodyToPlainText(body: string, contentType: string): string {
  const loweredType = contentType.toLowerCase();
  const looksLikeHtml = loweredType.includes('text/html') || /<html|<body|<div|<table/i.test(body);
  return looksLikeHtml ? htmlToText(body) : normalizeWhitespace(body);
}

function findMatchIndices(text: string, regex: RegExp): number[] {
  const indices: number[] = [];
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const matcher = new RegExp(regex.source, flags);
  let match = matcher.exec(text);
  while (match) {
    indices.push(match.index);
    match = matcher.exec(text);
  }
  return indices;
}

function lineBoundsAt(text: string, index: number): { start: number; end: number; line: string } {
  const startBoundary = text.lastIndexOf('\n', index);
  const endBoundary = text.indexOf('\n', index);
  const start = startBoundary >= 0 ? startBoundary + 1 : 0;
  const end = endBoundary >= 0 ? endBoundary : text.length;
  return {
    start,
    end,
    line: text.slice(start, end),
  };
}

function isLikelyTocLine(line: string): boolean {
  const normalized = line.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return false;
  }
  if (/\.{2,}/.test(normalized)) {
    return true;
  }
  if (/\btable\s+of\s+contents\b/i.test(normalized)) {
    return true;
  }
  if (normalized.length <= 140 && /\bitem\s+[0-9]/i.test(normalized) && /\s\d{1,4}\s*$/.test(normalized)) {
    return true;
  }
  return false;
}

function isReferenceLine(line: string): boolean {
  return /\b(see|refer(?:ring)?\s+to|as\s+described\s+in|discussed\s+in|provided\s+in)\s+item\b/i.test(
    line
  );
}

function headingPrefixRegex(token: string, expectedPart?: 'i' | 'ii'): RegExp {
  const tokenPattern = /[a-z]$/i.test(token) ? `${token}\\b` : `${token}(?![a-z0-9])`;

  if (!expectedPart) {
    return new RegExp(`^\\s*(?:[-*]\\s*)?item\\s*${tokenPattern}`, 'i');
  }

  return new RegExp(
    `^\\s*(?:[-*]\\s*)?(?:(?:part\\s+${expectedPart}\\b[\\s,.:;-]*)?item\\s*${tokenPattern})`,
    'i'
  );
}

function isLikelyHeadingIndex(
  text: string,
  index: number,
  token: string,
  expectedPart?: 'i' | 'ii'
): boolean {
  const { line } = lineBoundsAt(text, index);
  const normalized = line.replace(/\s+/g, ' ').trim();

  if (!normalized || normalized.length > 220) {
    return false;
  }
  if (isLikelyTocLine(normalized) || isReferenceLine(normalized)) {
    return false;
  }

  const lower = normalized.toLowerCase();
  if (expectedPart === 'i' && /\bpart\s+ii\b/.test(lower)) {
    return false;
  }
  if (expectedPart === 'ii' && /\bpart\s+i(?!i)\b/.test(lower)) {
    return false;
  }

  return headingPrefixRegex(token, expectedPart).test(normalized);
}

function filterLikelyHeadingIndices(
  text: string,
  indices: number[],
  token: string,
  expectedPart?: 'i' | 'ii'
): number[] {
  const filtered = indices.filter((index) => isLikelyHeadingIndex(text, index, token, expectedPart));
  return filtered.length > 0 ? filtered : indices;
}

function stripLikelyTableOfContents(text: string): string {
  const lower = text.toLowerCase();
  const tocIndex = lower.indexOf('table of contents');
  if (tocIndex < 0) {
    return text;
  }

  const itemOneIndices = findMatchIndices(text, /\bitem\s*1(?![a-z0-9])/gi);
  const afterToc = itemOneIndices.filter((index) => index > tocIndex + 20);
  if (afterToc.length >= 2) {
    const candidate = afterToc[1];
    if (candidate < text.length * 0.7) {
      return text.slice(candidate);
    }
  }

  if (afterToc.length === 1) {
    const candidate = afterToc[0];
    if (candidate > tocIndex + 500 && candidate < text.length * 0.7) {
      return text.slice(candidate);
    }
  }

  return text;
}

function sectionExcerpt(text: string): string {
  if (text.length <= MAX_SECTION_CHARS) {
    return text;
  }
  return `${text.slice(0, MAX_SECTION_CHARS)}\n\n[Truncated to ${MAX_SECTION_CHARS} characters]`;
}

function itemTokenFromName(name: string): string | null {
  const match10K = /Item-([0-9]+[A-Z]?)/i.exec(name);
  if (match10K) {
    return match10K[1].toLowerCase();
  }

  const match10Q = /Part-[12],Item-([0-9]+[A-Z]?)/i.exec(name);
  if (match10Q) {
    return match10Q[1].toLowerCase();
  }

  return null;
}

function itemHeadingRegex(token: string): RegExp {
  if (/[a-z]$/i.test(token)) {
    return new RegExp(`\\bitem\\s*${token}\\b`, 'gi');
  }
  return new RegExp(`\\bitem\\s*${token}(?![a-z0-9])`, 'gi');
}

function bestPartBoundaries(text: string): { part1Start: number; part2Start: number } | null {
  const part1 = findMatchIndices(text, /\bpart\s+i(?!i)\b/gi);
  const part2 = findMatchIndices(text, /\bpart\s+ii\b/gi);
  if (part1.length === 0 || part2.length === 0) {
    return null;
  }

  let best: { part1Start: number; part2Start: number } | null = null;
  let bestDistance = -1;
  for (const p1 of part1) {
    for (const p2 of part2) {
      if (p2 <= p1) {
        continue;
      }
      const distance = p2 - p1;
      if (distance > bestDistance) {
        bestDistance = distance;
        best = { part1Start: p1, part2Start: p2 };
      }
    }
  }
  return best;
}

function normalizeRequestedItems(requested: string[] | undefined, available: FilingItemType[]): string[] {
  if (!requested || requested.length === 0) {
    return available.map((item) => item.name);
  }

  const byKey = new Map(
    available.map((item) => [item.name.toUpperCase().replace(/\s+/g, ''), item.name])
  );
  const selected: string[] = [];

  for (const raw of requested) {
    const key = raw.toUpperCase().replace(/\s+/g, '');
    const resolved = byKey.get(key);
    if (resolved && !selected.includes(resolved)) {
      selected.push(resolved);
    }
  }

  return selected.length > 0 ? selected : available.map((item) => item.name);
}

function extract10KSections(
  text: string,
  requestedItems: string[]
): { found: Array<{ name: string; content: string }>; missing: string[] } {
  const mainText = stripLikelyTableOfContents(text);
  const catalog = TEN_K_ITEMS;
  const allHeadings: Array<{ item: string; index: number }> = [];

  for (const item of catalog) {
    const token = itemTokenFromName(item.name);
    if (!token) {
      continue;
    }
    const rawIndices = findMatchIndices(mainText, itemHeadingRegex(token));
    const indices = filterLikelyHeadingIndices(mainText, rawIndices, token);
    for (const index of indices) {
      allHeadings.push({ item: item.name, index });
    }
  }

  allHeadings.sort((a, b) => a.index - b.index);

  const found: Array<{ name: string; content: string }> = [];
  const missing: string[] = [];

  for (const itemName of requestedItems) {
    const candidates = allHeadings.filter((entry) => entry.item === itemName).map((entry) => entry.index);
    if (candidates.length === 0) {
      missing.push(itemName);
      continue;
    }

    let bestStart = candidates[0];
    let bestSpan = -1;
    for (const start of candidates) {
      const next = allHeadings.find((entry) => entry.index > start);
      const end = next ? next.index : mainText.length;
      const span = end - start;
      if (span > bestSpan) {
        bestSpan = span;
        bestStart = start;
      }
    }

    const next = allHeadings.find((entry) => entry.index > bestStart);
    const end = next ? next.index : mainText.length;
    const content = sectionExcerpt(mainText.slice(bestStart, end).trim());

    if (!content) {
      missing.push(itemName);
      continue;
    }
    found.push({ name: itemName, content });
  }

  return { found, missing };
}

function extract10QSections(
  text: string,
  requestedItems: string[]
): { found: Array<{ name: string; content: string }>; missing: string[] } {
  const mainText = stripLikelyTableOfContents(text);
  const boundaries = bestPartBoundaries(mainText);
  const part1Start = boundaries?.part1Start ?? 0;
  const part2Start = boundaries?.part2Start ?? Math.floor(mainText.length * 0.55);
  const part1 = mainText.slice(part1Start, part2Start);
  const part2 = mainText.slice(part2Start);

  const allPart1Tokens = TEN_Q_ITEMS
    .filter((item) => item.name.startsWith('Part-1'))
    .map((item) => itemTokenFromName(item.name))
    .filter((token): token is string => Boolean(token));

  const allPart2Tokens = TEN_Q_ITEMS
    .filter((item) => item.name.startsWith('Part-2'))
    .map((item) => itemTokenFromName(item.name))
    .filter((token): token is string => Boolean(token));

  const collectHeadings = (segment: string, tokens: string[], offset: number): number[] => {
    const indices: number[] = [];
    for (const token of tokens) {
      const expectedPart = offset === part1Start ? 'i' : 'ii';
      const rawMatches = findMatchIndices(segment, itemHeadingRegex(token));
      const matches = filterLikelyHeadingIndices(segment, rawMatches, token, expectedPart);
      for (const match of matches) {
        indices.push(match + offset);
      }
    }
    return indices.sort((a, b) => a - b);
  };

  const part1Headings = collectHeadings(part1, allPart1Tokens, part1Start);
  const part2Headings = collectHeadings(part2, allPart2Tokens, part2Start);
  const allHeadings = [...part1Headings, ...part2Headings].sort((a, b) => a - b);

  const found: Array<{ name: string; content: string }> = [];
  const missing: string[] = [];

  for (const itemName of requestedItems) {
    const token = itemTokenFromName(itemName);
    if (!token) {
      missing.push(itemName);
      continue;
    }

    const inPart1 = itemName.startsWith('Part-1');
    const segment = inPart1 ? part1 : part2;
    const segmentOffset = inPart1 ? part1Start : part2Start;
    const expectedPart = inPart1 ? 'i' : 'ii';
    const rawCandidates = findMatchIndices(segment, itemHeadingRegex(token));
    const candidates = filterLikelyHeadingIndices(segment, rawCandidates, token, expectedPart).map(
      (idx) => idx + segmentOffset
    );

    if (candidates.length === 0) {
      missing.push(itemName);
      continue;
    }

    let bestStart = candidates[0];
    let bestSpan = -1;

    for (const start of candidates) {
      const next = allHeadings.find((heading) => heading > start);
      const end = next ?? mainText.length;
      const span = end - start;
      if (span > bestSpan) {
        bestSpan = span;
        bestStart = start;
      }
    }

    const next = allHeadings.find((heading) => heading > bestStart);
    const end = next ?? mainText.length;
    const content = sectionExcerpt(mainText.slice(bestStart, end).trim());
    if (!content) {
      missing.push(itemName);
      continue;
    }
    found.push({ name: itemName, content });
  }

  return { found, missing };
}

function extract8KSections(text: string): Array<{ name: string; content: string }> {
  const headingRegex = /\bitem\s+([0-9]{1,2}\.[0-9]{2})\b/gi;
  const matches: Array<{ name: string; index: number }> = [];

  let match = headingRegex.exec(text);
  while (match) {
    matches.push({ name: `Item-${match[1]}`, index: match.index });
    match = headingRegex.exec(text);
  }

  if (matches.length === 0) {
    return [{ name: 'Document', content: sectionExcerpt(text) }];
  }

  matches.sort((a, b) => a.index - b.index);

  return matches.map((entry, index) => {
    const next = matches[index + 1];
    const end = next ? next.index : text.length;
    const content = sectionExcerpt(text.slice(entry.index, end).trim());
    return { name: entry.name, content };
  });
}

async function loadSubmissions(cik: string): Promise<{ data: unknown; url: string }> {
  const url = `${SEC_DATA_BASE}/submissions/CIK${cik}.json`;
  return { data: await fetchJson(url), url };
}

async function findFilingRecordByAccession(
  cik: string,
  accessionNumber: string
): Promise<{ record: SecFilingRecord; sourceUrl: string }> {
  const normalized = normalizeAccession(accessionNumber);
  const primary = await loadSubmissions(cik);
  const firstRows = rowsFromRecentFilings(primary.data);
  const firstHit = firstRows.find((row) => normalizeAccession(row.accessionNumber) === normalized);
  if (firstHit) {
    return { record: firstHit, sourceUrl: primary.url };
  }

  const supplemental = supplementalSubmissionFiles(primary.data);
  for (const filename of supplemental) {
    const url = `${SEC_DATA_BASE}/submissions/${filename}`;
    const data = await fetchJson(url);
    const rows = rowsFromRecentFilings(data);
    const hit = rows.find((row) => normalizeAccession(row.accessionNumber) === normalized);
    if (hit) {
      return { record: hit, sourceUrl: url };
    }
  }

  throw new Error(`[SEC] Filing ${accessionNumber} not found for CIK ${cik}`);
}

function buildFilingMetadata(record: SecFilingRecord, ticker: string): Record<string, unknown> {
  return {
    ticker,
    company_name: record.companyName,
    cik: record.cik,
    filing_type: filingTypeFromForm(record.form) || record.form,
    filing_form: record.form,
    filing_date: record.filingDate,
    report_date: record.reportDate,
    acceptance_datetime: record.acceptanceDateTime,
    accession_number: record.accessionNumber,
    primary_document: record.primaryDocument,
    filing_url: buildFilingUrl(record.cik, record.accessionNumber, record.primaryDocument),
  };
}

export async function getSecFilings(params: ApiParams): Promise<ApiResponse> {
  const tickerRaw = params.ticker;
  if (typeof tickerRaw !== 'string' || !tickerRaw.trim()) {
    throw new Error('[SEC] ticker is required for /filings/');
  }

  const ticker = normalizeTicker(tickerRaw);
  const limitParam = Array.isArray(params.limit) ? params.limit[0] : params.limit;
  const limit = Math.max(1, toNumber(limitParam, 10));
  const requestedTypes = normalizeRequestedFilingTypes(params.filing_type as string | string[] | undefined);

  const tickerMap = await getTickerToCikMap();
  const cik = tickerMap.get(ticker);
  if (!cik) {
    throw new Error(`[SEC] Could not resolve ticker ${ticker} to a CIK`);
  }

  const submissions = await loadSubmissions(cik);
  const filings = rowsFromRecentFilings(submissions.data)
    .map((row) => ({ row, type: filingTypeFromForm(row.form) }))
    .filter((entry) => entry.type !== null)
    .filter((entry) => (requestedTypes ? requestedTypes.includes(entry.type as FilingType) : true))
    .map((entry) => buildFilingMetadata(entry.row, ticker))
    .sort((a, b) => {
      const aDate = coerceDate(typeof a.filing_date === 'string' ? a.filing_date : undefined);
      const bDate = coerceDate(typeof b.filing_date === 'string' ? b.filing_date : undefined);
      if (!aDate || !bDate) {
        return 0;
      }
      return bDate.getTime() - aDate.getTime();
    })
    .slice(0, limit);

  return {
    data: { filings },
    url: submissions.url,
  };
}

export async function getSecFilingItems(params: ApiParams): Promise<ApiResponse> {
  const tickerRaw = params.ticker;
  const filingTypeRaw = params.filing_type;
  const accessionRaw = params.accession_number;

  if (typeof tickerRaw !== 'string' || !tickerRaw.trim()) {
    throw new Error('[SEC] ticker is required for /filings/items/');
  }
  if (typeof filingTypeRaw !== 'string' || !filingTypeRaw.trim()) {
    throw new Error('[SEC] filing_type is required for /filings/items/');
  }
  if (typeof accessionRaw !== 'string' || !accessionRaw.trim()) {
    throw new Error('[SEC] accession_number is required for /filings/items/');
  }

  const filingType = filingTypeRaw.toUpperCase() as FilingType;
  if (!['10-K', '10-Q', '8-K'].includes(filingType)) {
    throw new Error(`[SEC] Unsupported filing type for item extraction: ${filingTypeRaw}`);
  }

  const ticker = normalizeTicker(tickerRaw);
  const accessionNumber = normalizeAccession(accessionRaw);
  const tickerMap = await getTickerToCikMap();
  const cik = tickerMap.get(ticker);
  if (!cik) {
    throw new Error(`[SEC] Could not resolve ticker ${ticker} to a CIK`);
  }

  const { record, sourceUrl } = await findFilingRecordByAccession(cik, accessionNumber);
  const filingUrl = buildFilingUrl(record.cik, record.accessionNumber, record.primaryDocument);
  const filingDocument = await fetchText(filingUrl);
  const plainText = filingBodyToPlainText(filingDocument.body, filingDocument.contentType);

  const requestedItems = Array.isArray(params.item)
    ? params.item.filter((value): value is string => typeof value === 'string')
    : undefined;

  let extractedItems: Array<{ name: string; content: string }> = [];
  let missingItems: string[] = [];

  if (filingType === '10-K') {
    const normalizedItems = normalizeRequestedItems(requestedItems, TEN_K_ITEMS);
    const extracted = extract10KSections(plainText, normalizedItems);
    extractedItems = extracted.found;
    missingItems = extracted.missing;
  } else if (filingType === '10-Q') {
    const normalizedItems = normalizeRequestedItems(requestedItems, TEN_Q_ITEMS);
    const extracted = extract10QSections(plainText, normalizedItems);
    extractedItems = extracted.found;
    missingItems = extracted.missing;
  } else {
    extractedItems = extract8KSections(plainText);
  }

  const titleByName = new Map(
    [...TEN_K_ITEMS, ...TEN_Q_ITEMS].map((item) => [item.name, item.title])
  );

  return {
    data: {
      ticker,
      filing_type: filingType,
      filing_form: record.form,
      filing_date: record.filingDate,
      report_date: record.reportDate,
      accession_number: record.accessionNumber,
      filing_url: filingUrl,
      source_url: sourceUrl,
      fetched_at: formatDate(new Date()),
      items: extractedItems.map((item) => ({
        name: item.name,
        title: titleByName.get(item.name) || item.name,
        content: item.content,
      })),
      missing_items: missingItems,
    },
    url: filingUrl,
  };
}
