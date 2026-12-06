import type {
  CoarsePinFacet,
  ContextLensChip,
  DateWindow,
  ExpandedQueryPlan,
  MemoryPin,
  QueryExpansionOptions,
} from "./types";

const STOPWORDS = new Set([
  "a",
  "about",
  "above",
  "after",
  "again",
  "all",
  "am",
  "an",
  "and",
  "any",
  "are",
  "as",
  "at",
  "back",
  "be",
  "been",
  "before",
  "being",
  "between",
  "both",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "doing",
  "down",
  "during",
  "each",
  "for",
  "from",
  "get",
  "got",
  "had",
  "has",
  "have",
  "having",
  "he",
  "her",
  "here",
  "hers",
  "him",
  "his",
  "how",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "just",
  "like",
  "me",
  "more",
  "most",
  "my",
  "myself",
  "no",
  "nor",
  "not",
  "now",
  "of",
  "off",
  "on",
  "once",
  "only",
  "or",
  "other",
  "our",
  "ours",
  "out",
  "over",
  "own",
  "same",
  "she",
  "should",
  "so",
  "some",
  "such",
  "than",
  "that",
  "the",
  "their",
  "theirs",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "through",
  "to",
  "too",
  "under",
  "until",
  "up",
  "very",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "which",
  "while",
  "who",
  "whom",
  "why",
  "will",
  "with",
  "would",
  "you",
  "your",
  "yours",
  "note",
  "notes",
  "find",
  "search",
  "show",
  "tell",
]);

const PERSONAL_CUE_PATTERNS: readonly RegExp[] = [
  /\bwhen\s+i\b/i,
  /\bwhen\s+we\b/i,
  /\bmy\b/i,
  /\bback\s+in\b/i,
  /\bback\s+when\b/i,
  /\bera\b/i,
  /\bsummer\b/i,
  /\bwinter\b/i,
  /\bspring\b/i,
  /\bautumn\b/i,
  /\bmoved\s+to\b/i,
  /\blived\s+in\b/i,
  /\bliving\s+in\b/i,
  /\bthat\s+year\b/i,
  /\blast\s+year\b/i,
  /\bchapter\b/i,
  /\bsabbatical\b/i,
  /\bwith\s+[a-z0-9]/i,
  /\bremember\b/i,
  /\bin\s+(?:19|20)\d{2}\b/i,
];

const YEAR_REGEX = /\b((?:19|20)\d{2})\b/g;

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .replace(/[^a-z0-9-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenizeMeaningful(value: string): string[] {
  const normalized = normalizeText(value);
  if (!normalized) return [];
  const rawTokens = normalized.split(" ");
  const out = new Set<string>();

  for (const tok of rawTokens) {
    if (!tok) continue;
    const isYear = /^(?:19|20)\d{2}$/.test(tok);
    if (isYear || (tok.length >= 2 && !STOPWORDS.has(tok))) {
      out.add(tok);
    }
    if (tok.includes("-")) {
      for (const part of tok.split("-")) {
        if (part.length >= 2 && !STOPWORDS.has(part)) {
          out.add(part);
        }
      }
    }
  }
  return Array.from(out);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsWholePhrase(normalizedHaystack: string, phrase: string): boolean {
  const normPhrase = normalizeText(phrase);
  if (normPhrase.length < 2 || STOPWORDS.has(normPhrase)) return false;
  const re = new RegExp(`(?:^|\\s)${escapeRegExp(normPhrase)}(?:$|\\s)`);
  return re.test(normalizedHaystack);
}

function tokensOverlap(queryTokenSet: ReadonlySet<string>, candidateText: string): boolean {
  const candidateTokens = tokenizeMeaningful(candidateText);
  for (const token of candidateTokens) {
    if (token.length < 2 || STOPWORDS.has(token)) continue;
    if (queryTokenSet.has(token)) return true;
    // Simple plural normalization (e.g., "filings" <-> "filing")
    if (token.length >= 4 && token.endsWith("s") && queryTokenSet.has(token.slice(0, -1))) {
      return true;
    }
    if (token.length >= 4 && queryTokenSet.has(`${token}s`)) {
      return true;
    }
  }
  return false;
}

export function extractYearsFromString(value: string): number[] {
  const years = new Set<number>();
  for (const match of value.matchAll(YEAR_REGEX)) {
    const year = Number.parseInt(match[1], 10);
    if (Number.isFinite(year)) {
      years.add(year);
    }
  }
  return Array.from(years);
}

function parseYearFromIso(iso?: string): number | null {
  if (!iso) return null;
  const match = iso.trim().match(/^((?:19|20)\d{2})/);
  if (!match) return null;
  return Number.parseInt(match[1], 10);
}

function normalizeStartIso(rawIso: string | undefined, year: number, padded: boolean): string {
  if (padded || !rawIso) return `${year}-01-01`;
  const trimmed = rawIso.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  if (/^\d{4}-\d{2}$/.test(trimmed)) return `${trimmed}-01`;
  return `${year}-01-01`;
}

function normalizeEndIso(rawIso: string | undefined, year: number, padded: boolean): string {
  if (padded || !rawIso) return `${year}-12-31`;
  const trimmed = rawIso.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  if (/^\d{4}-\d{2}$/.test(trimmed)) {
    const [yStr, mStr] = trimmed.split("-");
    const y = Number.parseInt(yStr, 10);
    const m = Number.parseInt(mStr, 10);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return `${trimmed}-${String(lastDay).padStart(2, "0")}`;
  }
  return `${year}-12-31`;
}

function buildDateWindowForFacet(facet: CoarsePinFacet, paddingYears: number): DateWindow | null {
  const rawStartYear = parseYearFromIso(facet.startDate);
  const rawEndYear = parseYearFromIso(facet.endDate);
  if (rawStartYear === null && rawEndYear === null) return null;

  let baseStartYear: number;
  let baseEndYear: number;
  let effectiveStartDate: string | undefined;
  let effectiveEndDate: string | undefined;

  if (rawStartYear !== null && rawEndYear !== null) {
    if (rawStartYear > rawEndYear) {
      baseStartYear = rawEndYear;
      baseEndYear = rawStartYear;
      effectiveStartDate = facet.endDate;
      effectiveEndDate = facet.startDate;
    } else {
      baseStartYear = rawStartYear;
      baseEndYear = rawEndYear;
      effectiveStartDate = facet.startDate;
      effectiveEndDate = facet.endDate;
    }
  } else if (rawStartYear !== null) {
    baseStartYear = rawStartYear;
    baseEndYear = Math.max(rawStartYear, new Date().getUTCFullYear());
    effectiveStartDate = facet.startDate;
    effectiveEndDate = `${baseEndYear}-12-31`;
  } else {
    baseStartYear = rawEndYear!;
    baseEndYear = rawEndYear!;
    effectiveStartDate = facet.endDate;
    effectiveEndDate = facet.endDate;
  }

  const padding = Number.isFinite(paddingYears) ? Math.max(0, Math.floor(paddingYears)) : 0;
  const startYear = baseStartYear - padding;
  const endYear = baseEndYear + padding;
  const isPadded = padding > 0;

  let startIso = normalizeStartIso(effectiveStartDate, startYear, isPadded);
  let endIso = normalizeEndIso(effectiveEndDate, endYear, isPadded);

  if (!isPadded && startIso > endIso) {
    startIso = normalizeStartIso(effectiveEndDate, startYear, false);
    endIso = normalizeEndIso(effectiveStartDate, endYear, false);
  }

  return {
    startYear,
    endYear,
    startIso,
    endIso,
  };
}

function extractSuggestedPinTerm(rawQuery: string): string | null {
  const trimmed = rawQuery.trim();
  if (!trimmed) return null;

  // 1. Prefer first capitalized proper noun (or consecutive proper noun phrase) that isn't a stopword
  const properPhraseRegex = /\b([A-Z][a-zA-Z0-9-]{1,}(?:\s+[A-Z][a-zA-Z0-9-]{1,})?)\b/g;
  for (const match of trimmed.matchAll(properPhraseRegex)) {
    const candidate = match[1].trim();
    const parts = candidate.split(/\s+/);
    const filteredParts = parts.filter((p) => !STOPWORDS.has(p.toLowerCase()));
    if (filteredParts.length > 0) {
      const term = filteredParts.join(" ");
      if (term.length >= 3) {
        return term;
      }
    }
  }

  // 2. Fall back to the longest meaningful non-stopword token >= 4 chars (excluding bare years)
  const words = trimmed
    .replace(/[^a-zA-Z0-9-\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w.toLowerCase()) && !/^(?:19|20)\d{2}$/.test(w));

  if (words.length === 0) return null;
  words.sort((a, b) => b.length - a.length);
  return words[0];
}

function facetMatchesQuery(
  facet: CoarsePinFacet,
  normalizedQuery: string,
  queryTokenSet: ReadonlySet<string>,
  queryYears: readonly number[]
): boolean {
  if (!normalizedQuery) return false;

  // 1. Chapter match
  if (
    containsWholePhrase(normalizedQuery, facet.chapter) ||
    tokensOverlap(queryTokenSet, facet.chapter)
  ) {
    return true;
  }

  // 2. Alias match
  for (const alias of facet.aliases) {
    if (containsWholePhrase(normalizedQuery, alias) || tokensOverlap(queryTokenSet, alias)) {
      return true;
    }
  }

  // 3. Tag match
  for (const rawTag of facet.tags) {
    const tag = rawTag.replace(/^#/, "");
    if (containsWholePhrase(normalizedQuery, tag) || tokensOverlap(queryTokenSet, tag)) {
      return true;
    }
  }

  // 4. Year mention within pin date range
  if (queryYears.length > 0) {
    const window = buildDateWindowForFacet(facet, 0);
    if (window) {
      for (const y of queryYears) {
        if (y >= window.startYear && y <= window.endYear) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Extracts prose-free coarse facets from MemoryPins.
 * DEC-GATE-01: HARD-EXCLUDES `vault-only-never-prompt` pins and NEVER copies `anchorNote`.
 */
export function extractCoarseFacets(pins: readonly MemoryPin[]): CoarsePinFacet[] {
  const facets: CoarsePinFacet[] = [];

  for (const pin of pins) {
    if (pin.sensitivity !== "core-timeline" && pin.sensitivity !== "explicit-approve") {
      continue;
    }
    facets.push({
      pinId: pin.id,
      chapter: pin.chapter,
      ...(pin.startDate ? { startDate: pin.startDate } : {}),
      ...(pin.endDate ? { endDate: pin.endDate } : {}),
      aliases: Array.isArray(pin.aliases) ? [...pin.aliases] : [],
      tags: Array.isArray(pin.tags) ? [...pin.tags] : [],
      sensitivity: pin.sensitivity,
    });
  }

  return facets;
}

/**
 * Lightweight deterministic detector for personal/timeline cues in a user query.
 */
export function detectPersonalCue(rawQuery: string): boolean {
  const trimmed = rawQuery.trim();
  if (!trimmed) return false;
  return PERSONAL_CUE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

/**
 * Plans local Tier 2 query expansion from Tier 1 MemoryPins under DEC-GATE-01 rules.
 */
export function expandQueryFromPins(
  rawQuery: string,
  pins: readonly MemoryPin[],
  options: QueryExpansionOptions
): ExpandedQueryPlan {
  const personalCueDetected = detectPersonalCue(rawQuery);

  if (!options.allowPincushion) {
    return {
      rawQuery,
      usedPincushion: false,
      activeFacets: [],
      pendingApprovalFacets: [],
      chips: [],
      expandedTerms: [],
      effectiveDateWindow: null,
      personalCueDetected,
      suggestedPinTerm: extractSuggestedPinTerm(rawQuery),
    };
  }

  const eligibleFacets = extractCoarseFacets(pins);
  const normalizedQuery = normalizeText(rawQuery);
  const queryTokenSet = new Set(tokenizeMeaningful(rawQuery));
  const queryYears = extractYearsFromString(rawQuery);

  const approvedSet = new Set(options.approvedExplicitPinIds ?? []);
  const disabledChipSet = new Set(options.disabledChipIds ?? []);
  const rawPadding = options.datePaddingYears ?? 0;
  const datePaddingYears = Number.isFinite(rawPadding) ? Math.max(0, Math.floor(rawPadding)) : 0;
  const allTimeOverride = options.allTimeOverride === true;

  const activeFacets: CoarsePinFacet[] = [];
  const pendingApprovalFacets: CoarsePinFacet[] = [];

  for (const facet of eligibleFacets) {
    if (!facetMatchesQuery(facet, normalizedQuery, queryTokenSet, queryYears)) {
      continue;
    }
    if (facet.sensitivity === "explicit-approve" && !approvedSet.has(facet.pinId)) {
      pendingApprovalFacets.push(facet);
    } else {
      activeFacets.push(facet);
    }
  }

  const chips: ContextLensChip[] = [];
  const expandedTerms: string[] = [];
  const seenExpandedLower = new Set<string>();
  const activeDateWindows: DateWindow[] = [];

  const pushExpandedTerm = (term: string) => {
    const cleaned = term.trim();
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (!seenExpandedLower.has(key)) {
      seenExpandedLower.add(key);
      expandedTerms.push(cleaned);
    }
  };

  for (const facet of activeFacets) {
    // 1. Date window chip
    const dateWindow = buildDateWindowForFacet(facet, datePaddingYears);
    const dateChipId = `${facet.pinId}:date-window`;
    if (dateWindow && !disabledChipSet.has(dateChipId) && !allTimeOverride) {
      const rangeLabel =
        dateWindow.startYear === dateWindow.endYear
          ? `${dateWindow.startYear}`
          : `${dateWindow.startYear}–${dateWindow.endYear}`;
      const padSuffix = datePaddingYears > 0 ? ` (±${datePaddingYears}y)` : "";

      chips.push({
        id: dateChipId,
        pinId: facet.pinId,
        pinChapter: facet.chapter,
        kind: "date-window",
        label: `${rangeLabel}${padSuffix}`,
        values: [dateWindow.startIso, dateWindow.endIso],
        dateWindow,
        sensitivity: facet.sensitivity,
      });
      activeDateWindows.push(dateWindow);
    }

    // 2. Aliases chip
    const aliasChipId = `${facet.pinId}:aliases`;
    if (facet.aliases.length > 0 && !disabledChipSet.has(aliasChipId)) {
      const preview = facet.aliases.slice(0, 3).join(", ");
      const overflow = facet.aliases.length > 3 ? ` +${facet.aliases.length - 3}` : "";
      chips.push({
        id: aliasChipId,
        pinId: facet.pinId,
        pinChapter: facet.chapter,
        kind: "aliases",
        label: `${preview}${overflow}`,
        values: [...facet.aliases],
        sensitivity: facet.sensitivity,
      });
      for (const alias of facet.aliases) {
        pushExpandedTerm(alias);
      }
    }

    // 3. Tags chip
    const tagChipId = `${facet.pinId}:tags`;
    if (facet.tags.length > 0 && !disabledChipSet.has(tagChipId)) {
      const normalizedTags = facet.tags.map((t) => t.replace(/^#/, ""));
      const preview = normalizedTags
        .slice(0, 3)
        .map((t) => `#${t}`)
        .join(" ");
      const overflow = normalizedTags.length > 3 ? ` +${normalizedTags.length - 3}` : "";
      chips.push({
        id: tagChipId,
        pinId: facet.pinId,
        pinChapter: facet.chapter,
        kind: "tags",
        label: `${preview}${overflow}`,
        values: normalizedTags,
        sensitivity: facet.sensitivity,
      });
      for (const tag of normalizedTags) {
        pushExpandedTerm(tag);
      }
    }
  }

  let effectiveDateWindow: DateWindow | null = null;
  if (!allTimeOverride && activeDateWindows.length > 0) {
    let minStartYear = activeDateWindows[0].startYear;
    let maxEndYear = activeDateWindows[0].endYear;
    let minStartIso = activeDateWindows[0].startIso;
    let maxEndIso = activeDateWindows[0].endIso;

    for (let i = 1; i < activeDateWindows.length; i += 1) {
      const w = activeDateWindows[i];
      if (w.startYear < minStartYear) minStartYear = w.startYear;
      if (w.endYear > maxEndYear) maxEndYear = w.endYear;
      if (w.startIso < minStartIso) minStartIso = w.startIso;
      if (w.endIso > maxEndIso) maxEndIso = w.endIso;
    }

    effectiveDateWindow = {
      startYear: minStartYear,
      endYear: maxEndYear,
      startIso: minStartIso,
      endIso: maxEndIso,
    };
  }

  const anyMatched = activeFacets.length > 0 || pendingApprovalFacets.length > 0;

  return {
    rawQuery,
    usedPincushion: true,
    activeFacets,
    pendingApprovalFacets,
    chips,
    expandedTerms,
    effectiveDateWindow,
    personalCueDetected,
    suggestedPinTerm: anyMatched ? null : extractSuggestedPinTerm(rawQuery),
  };
}
