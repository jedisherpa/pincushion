import { expandQueryFromPins } from "./query-planner.ts";
import type {
  DateWindow,
  FusedSearchHit,
  MemoryPin,
  ObsidianNoteDoc,
  QueryExpansionOptions,
  SearchLaneId,
  ThreeLaneSearchResult,
} from "./types";

const ISO_DATE_REGEX =
  /\b(?:19|20)\d{2}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?(?=$|[^0-9])/g;

const INLINE_TAG_REGEX = /(?:^|[\s(\[])#([a-zA-Z][a-zA-Z0-9_/-]*)/g;
const WIKILINK_REGEX = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;

const BM25_K1 = 1.2;
const BM25_B = 0.75;
const RRF_K = 60;

const WEIGHT_TITLE = 2.5;
const WEIGHT_META = 2.0; // aliases & tags
const WEIGHT_BODY = 1.0;

function stripQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseInlineList(rawValue: string): string[] {
  const trimmed = rawValue.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return inner
      .split(",")
      .map((item) => stripQuotes(item))
      .filter(Boolean);
  }
  if (trimmed.includes(",")) {
    return trimmed
      .split(",")
      .map((item) => stripQuotes(item))
      .filter(Boolean);
  }
  return [stripQuotes(trimmed)].filter(Boolean);
}

interface ParsedFrontmatter {
  title?: string;
  dates: string[];
  tags: string[];
  aliases: string[];
  body: string;
}

function parseFrontmatter(rawMarkdown: string): ParsedFrontmatter {
  const normalized = rawMarkdown.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!match) {
    return { dates: [], tags: [], aliases: [], body: normalized.trim() };
  }

  const yamlBlock = match[1];
  const body = normalized.slice(match[0].length).trim();

  let title: string | undefined;
  const dates: string[] = [];
  const tags: string[] = [];
  const aliases: string[] = [];

  const lines = yamlBlock.split("\n");
  let activeListKey: "tags" | "aliases" | null = null;

  for (const line of lines) {
    const listItemMatch = line.match(/^\s*-\s+(.+)$/);
    if (listItemMatch && activeListKey) {
      const value = stripQuotes(listItemMatch[1]);
      if (value) {
        if (activeListKey === "tags") tags.push(value.replace(/^#/, ""));
        if (activeListKey === "aliases") aliases.push(value);
      }
      continue;
    }

    const kvMatch = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!kvMatch) {
      if (line.trim() === "") activeListKey = null;
      continue;
    }

    const key = kvMatch[1].toLowerCase();
    const rawValue = kvMatch[2].trim();
    activeListKey = null;

    if (key === "title") {
      const parsed = stripQuotes(rawValue);
      if (parsed) title = parsed;
    } else if (key === "date" || key === "created" || key === "updated") {
      if (rawValue) {
        for (const d of rawValue.matchAll(ISO_DATE_REGEX)) {
          dates.push(d[0]);
        }
      }
    } else if (key === "tags" || key === "tag") {
      if (rawValue) {
        for (const t of parseInlineList(rawValue)) {
          tags.push(t.replace(/^#/, ""));
        }
      } else {
        activeListKey = "tags";
      }
    } else if (key === "aliases" || key === "alias") {
      if (rawValue) {
        for (const a of parseInlineList(rawValue)) {
          aliases.push(a);
        }
      } else {
        activeListKey = "aliases";
      }
    }
  }

  return { title, dates, tags, aliases, body };
}

function deriveTitleFromPath(path: string): string {
  const filename = path.split("/").pop() ?? path;
  return filename.replace(/\.md$/i, "");
}

function dedupeStringsCaseInsensitive(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    const cleaned = v.trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(cleaned);
    }
  }
  return out;
}

/**
 * Pure, strictly read-only parser for Obsidian Markdown notes.
 * Extracts YAML frontmatter, filename/frontmatter ISO dates, inline #tags, and [[wikilinks]].
 */
export function parseObsidianMarkdown(
  path: string,
  rawMarkdown: string,
  mtimeMs = 0
): ObsidianNoteDoc {
  const fm = parseFrontmatter(rawMarkdown);

  // Extract dates from frontmatter + filename (preferred over mtime)
  const filename = path.split("/").pop() ?? path;
  const filenameDates = Array.from(filename.matchAll(ISO_DATE_REGEX), (m) => m[0]);
  const frontmatterDates = dedupeStringsCaseInsensitive([...fm.dates, ...filenameDates]);

  // Extract inline #tags from body
  const inlineTags: string[] = [];
  for (const m of fm.body.matchAll(INLINE_TAG_REGEX)) {
    if (m[1]) inlineTags.push(m[1]);
  }
  const tags = dedupeStringsCaseInsensitive([...fm.tags, ...inlineTags]);

  // Extract [[wikilinks]] (handles [[Target|Alias]] and [[Target#Heading|Alias]])
  const wikilinks: string[] = [];
  for (const m of fm.body.matchAll(WIKILINK_REGEX)) {
    const rawTarget = (m[1] ?? "").split("#")[0].trim();
    if (rawTarget) wikilinks.push(rawTarget);
  }

  // Title priority: frontmatter title -> first H1 heading -> filename
  let title = fm.title;
  if (!title) {
    const h1Match = fm.body.match(/^#\s+(.+)$/m);
    if (h1Match?.[1]) {
      title = h1Match[1].trim();
    }
  }
  if (!title) {
    title = deriveTitleFromPath(path);
  }

  return {
    path,
    title,
    body: fm.body,
    frontmatterDates,
    tags,
    aliases: dedupeStringsCaseInsensitive(fm.aliases),
    wikilinks: dedupeStringsCaseInsensitive(wikilinks),
    mtimeMs,
  };
}

function tokenizeForBm25(text: string): string[] {
  const lowered = text
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .replace(/[^a-z0-9-]+/g, " ")
    .trim();
  if (!lowered) return [];

  const tokens: string[] = [];
  for (const raw of lowered.split(/\s+/)) {
    if (raw.length < 2) continue;
    tokens.push(raw);
    if (raw.includes("-")) {
      for (const part of raw.split("-")) {
        if (part.length >= 2) tokens.push(part);
      }
    }
  }
  return tokens;
}

function parseNoteDateInterval(rawDate: string): [string, string] | null {
  const trimmed = rawDate.trim();
  const match = trimmed.match(
    /^((?:19|20)\d{2})(?:-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?)?(?=$|[^0-9])/
  );
  if (!match) return null;

  const yearStr = match[1];
  const monthStr = match[2];
  const dayStr = match[3];

  if (monthStr && dayStr) {
    const iso = `${yearStr}-${monthStr}-${dayStr}`;
    return [iso, iso];
  }

  if (monthStr) {
    const year = Number.parseInt(yearStr, 10);
    const month = Number.parseInt(monthStr, 10);
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return [
      `${yearStr}-${monthStr}-01`,
      `${yearStr}-${monthStr}-${String(lastDay).padStart(2, "0")}`,
    ];
  }

  return [`${yearStr}-01-01`, `${yearStr}-12-31`];
}

function getNoteDateIntervals(note: ObsidianNoteDoc): Array<[string, string]> {
  const intervals: Array<[string, string]> = [];
  for (const d of note.frontmatterDates) {
    const interval = parseNoteDateInterval(d);
    if (interval) {
      intervals.push(interval);
    }
  }
  if (intervals.length === 0 && Number.isFinite(note.mtimeMs) && note.mtimeMs > 0) {
    const dt = new Date(note.mtimeMs);
    if (Number.isFinite(dt.getTime())) {
      const isoDay = dt.toISOString().slice(0, 10);
      intervals.push([isoDay, isoDay]);
    }
  }
  return intervals;
}

function isNoteInDateWindow(note: ObsidianNoteDoc, window: DateWindow | null): boolean {
  if (!window) return true;
  const intervals = getNoteDateIntervals(note);
  if (intervals.length === 0) return false;
  return intervals.some(
    ([noteStartIso, noteEndIso]) =>
      noteStartIso <= window.endIso && noteEndIso >= window.startIso
  );
}

function buildSnippet(body: string, matchedTerms: readonly string[], maxLen = 180): string {
  const flat = body
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  if (!flat) return "";
  if (flat.length <= maxLen) return flat;

  const lowered = flat.toLowerCase();
  let matchIndex = -1;

  for (const term of matchedTerms) {
    const idx = lowered.indexOf(term.toLowerCase());
    if (idx !== -1 && (matchIndex === -1 || idx < matchIndex)) {
      matchIndex = idx;
    }
  }

  if (matchIndex === -1) {
    return `${flat.slice(0, maxLen).trimEnd()}…`;
  }

  const lead = Math.floor(maxLen * 0.35);
  const start = Math.max(0, matchIndex - lead);
  const end = Math.min(flat.length, start + maxLen);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < flat.length ? "…" : "";
  return `${prefix}${flat.slice(start, end).trim()}${suffix}`;
}

interface RankedBm25Doc {
  readonly path: string;
  readonly score: number;
  readonly matchedTerms: readonly string[];
}

/**
 * In-memory, strictly read-only BM25 inverted index over Obsidian Markdown notes
 * with three-lane RRF fusion driven by the Mnemonic Pincushion query planner.
 */
export class ObsidianReadOnlyIndex {
  private readonly docs = new Map<string, ObsidianNoteDoc>();
  private readonly docLengths = new Map<string, number>();
  private readonly docTermWeights = new Map<string, Map<string, number>>();
  private readonly postings = new Map<string, Map<string, number>>();
  private totalWeightedLength = 0;

  addNote(note: ObsidianNoteDoc): void {
    if (this.docs.has(note.path)) {
      this.removeNoteInternal(note.path);
    }

    const termWeights = new Map<string, number>();
    const addFieldTokens = (text: string, weight: number) => {
      for (const token of tokenizeForBm25(text)) {
        termWeights.set(token, (termWeights.get(token) ?? 0) + weight);
      }
    };

    addFieldTokens(note.title, WEIGHT_TITLE);
    addFieldTokens(note.aliases.join(" "), WEIGHT_META);
    addFieldTokens(note.tags.join(" "), WEIGHT_META);
    addFieldTokens(note.wikilinks.join(" "), WEIGHT_BODY);
    addFieldTokens(note.body, WEIGHT_BODY);

    let docLen = 0;
    for (const [term, weightedTf] of termWeights) {
      docLen += weightedTf;
      let posting = this.postings.get(term);
      if (!posting) {
        posting = new Map<string, number>();
        this.postings.set(term, posting);
      }
      posting.set(note.path, weightedTf);
    }

    this.docs.set(note.path, note);
    this.docLengths.set(note.path, docLen);
    this.docTermWeights.set(note.path, termWeights);
    this.totalWeightedLength += docLen;
  }

  addMarkdownFile(path: string, raw: string, mtimeMs?: number): ObsidianNoteDoc {
    const doc = parseObsidianMarkdown(path, raw, mtimeMs);
    this.addNote(doc);
    return doc;
  }

  clear(): void {
    this.docs.clear();
    this.docLengths.clear();
    this.docTermWeights.clear();
    this.postings.clear();
    this.totalWeightedLength = 0;
  }

  size(): number {
    return this.docs.size;
  }

  getAllNotes(): readonly ObsidianNoteDoc[] {
    return Array.from(this.docs.values());
  }

  private removeNoteInternal(path: string): void {
    const prevLen = this.docLengths.get(path) ?? 0;
    this.totalWeightedLength = Math.max(0, this.totalWeightedLength - prevLen);

    const prevTerms = this.docTermWeights.get(path);
    if (prevTerms) {
      for (const term of prevTerms.keys()) {
        const posting = this.postings.get(term);
        if (posting) {
          posting.delete(path);
          if (posting.size === 0) {
            this.postings.delete(term);
          }
        }
      }
    }

    this.docs.delete(path);
    this.docLengths.delete(path);
    this.docTermWeights.delete(path);
  }

  private searchBm25(
    queryText: string,
    filter?: (note: ObsidianNoteDoc) => boolean
  ): RankedBm25Doc[] {
    const docCount = this.docs.size;
    if (docCount === 0) return [];

    const uniqueQueryTerms = Array.from(new Set(tokenizeForBm25(queryText)));
    if (uniqueQueryTerms.length === 0) return [];

    const avgdl = this.totalWeightedLength / docCount || 1;
    const scores = new Map<string, number>();
    const matchedByDoc = new Map<string, Set<string>>();

    for (const term of uniqueQueryTerms) {
      const posting = this.postings.get(term);
      if (!posting || posting.size === 0) continue;

      const df = posting.size;
      const idf = Math.log((docCount - df + 0.5) / (df + 0.5) + 1);

      for (const [docPath, tf] of posting) {
        const note = this.docs.get(docPath);
        if (!note) continue;
        if (filter && !filter(note)) continue;

        const dl = this.docLengths.get(docPath) ?? 0;
        const denom = tf + BM25_K1 * (1 - BM25_B + (BM25_B * dl) / avgdl);
        const termScore = idf * ((tf * (BM25_K1 + 1)) / (denom || 1));

        scores.set(docPath, (scores.get(docPath) ?? 0) + termScore);
        let matched = matchedByDoc.get(docPath);
        if (!matched) {
          matched = new Set<string>();
          matchedByDoc.set(docPath, matched);
        }
        matched.add(term);
      }
    }

    const ranked: RankedBm25Doc[] = [];
    for (const [path, score] of scores) {
      ranked.push({
        path,
        score,
        matchedTerms: Array.from(matchedByDoc.get(path) ?? []),
      });
    }

    ranked.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.path.localeCompare(b.path);
    });

    return ranked;
  }

  searchThreeLane(
    rawQuery: string,
    pins: readonly MemoryPin[],
    options: QueryExpansionOptions,
    limit = 10
  ): ThreeLaneSearchResult {
    const startMs = performance.now();
    const plan = expandQueryFromPins(rawQuery, pins, options);
    const expandedQuery =
      plan.expandedTerms.length > 0
        ? `${rawQuery} ${plan.expandedTerms.join(" ")}`
        : rawQuery;

    // Lane 1: Scoped to effectiveDateWindow (when active)
    const scopedRanked = plan.effectiveDateWindow
      ? this.searchBm25(expandedQuery, (note) =>
          isNoteInDateWindow(note, plan.effectiveDateWindow)
        )
      : [];

    // Lane 2: Unscoped entity/alias expansion across ALL dates (catches retrospectives & evergreen notes)
    const unscopedEntityRanked =
      plan.expandedTerms.length > 0 ? this.searchBm25(expandedQuery) : [];

    // Lane 3: Raw query across ALL dates
    const broadRawRanked = this.searchBm25(rawQuery);

    const laneCounts: Record<SearchLaneId, number> = {
      scoped: scopedRanked.length,
      "unscoped-entity": unscopedEntityRanked.length,
      "broad-raw": broadRawRanked.length,
    };

    const autoPromotedBroad =
      plan.effectiveDateWindow !== null && laneCounts.scoped < 3;

    const laneWeights: Record<SearchLaneId, number> = autoPromotedBroad
      ? {
          scoped: 1.3,
          "unscoped-entity": 1.35,
          "broad-raw": 1.35,
        }
      : {
          scoped: 1.3,
          "unscoped-entity": 1.0,
          "broad-raw": 1.0,
        };

    const fusedMap = new Map<
      string,
      {
        rrfScore: number;
        matchedLanes: Set<SearchLaneId>;
        matchedTerms: Set<string>;
      }
    >();

    const accumulateLane = (laneId: SearchLaneId, ranked: readonly RankedBm25Doc[]) => {
      const weight = laneWeights[laneId];
      for (let i = 0; i < ranked.length; i += 1) {
        const item = ranked[i];
        let entry = fusedMap.get(item.path);
        if (!entry) {
          entry = {
            rrfScore: 0,
            matchedLanes: new Set<SearchLaneId>(),
            matchedTerms: new Set<string>(),
          };
          fusedMap.set(item.path, entry);
        }
        entry.rrfScore += weight / (RRF_K + i + 1);
        entry.matchedLanes.add(laneId);
        for (const t of item.matchedTerms) {
          entry.matchedTerms.add(t);
        }
      }
    };

    accumulateLane("scoped", scopedRanked);
    accumulateLane("unscoped-entity", unscopedEntityRanked);
    accumulateLane("broad-raw", broadRawRanked);

    const laneOrder: readonly SearchLaneId[] = [
      "scoped",
      "unscoped-entity",
      "broad-raw",
    ];

    const allHits: FusedSearchHit[] = [];
    for (const [docPath, acc] of fusedMap) {
      const note = this.docs.get(docPath);
      if (!note) continue;
      const matchedTerms = Array.from(acc.matchedTerms);
      const inDateWindow = isNoteInDateWindow(note, plan.effectiveDateWindow);
      allHits.push({
        note,
        rrfScore: acc.rrfScore,
        matchedLanes: laneOrder.filter((l) => acc.matchedLanes.has(l)),
        inDateWindow,
        snippet: buildSnippet(note.body, matchedTerms),
        matchedTerms,
      });
    }

    allHits.sort((a, b) => {
      if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore;
      return a.note.path.localeCompare(b.note.path);
    });

    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 20;
    const hits = allHits.slice(0, safeLimit);
    const hitPaths = new Set(hits.map((h) => h.note.path));
    const outsideWindowHits =
      plan.effectiveDateWindow !== null
        ? allHits
            .filter((h) => !h.inDateWindow && !hitPaths.has(h.note.path))
            .slice(0, safeLimit)
        : [];

    const elapsedMs = Math.max(0, performance.now() - startMs);

    return {
      plan,
      hits,
      outsideWindowHits,
      laneCounts,
      autoPromotedBroad,
      elapsedMs,
    };
  }
}
