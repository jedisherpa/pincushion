/**
 * Mnemonic Pincushion × Prism Desk × Obsidian Read-Only Bridge
 * Shared strict TypeScript contract (Phase 1–3).
 *
 * SECURITY INVARIANTS (DEC-GATE-01):
 * 1. Tier 1 (MemoryPin) plaintext NEVER leaves the device to cloud LLMs or writes to `.obsidian/`.
 * 2. `vault-only-never-prompt` pins are hard-barred from query expansion and LLM bridges.
 * 3. `core-timeline` pins expose ONLY coarse structured facets (chapter, date range, aliases, tags) — never raw `anchorNote` prose.
 * 4. `explicit-approve` pins require user pre-flight approval before contributing terms to Tier 2 search.
 * 5. Tier 2 (Obsidian `.md`) is strictly READ-ONLY; untrusted note text can NEVER trigger Tier 1 reads.
 */

export const PINCUSHION_SCHEMA_VERSION = "mnemonic-pincushion-v1" as const;

export type PinSensitivityClass =
  | "vault-only-never-prompt"
  | "core-timeline"
  | "explicit-approve";

export interface MemoryPin {
  readonly id: string;
  /** Life chapter or era label (e.g., "Austin Move", "Interfractal Build"). */
  readonly chapter: string;
  /** Optional ISO date string YYYY-MM-DD (or YYYY-MM / YYYY). */
  readonly startDate?: string;
  /** Optional ISO date string YYYY-MM-DD (or YYYY-MM / YYYY). */
  readonly endDate?: string;
  /** People, codenames, locations, or synonyms associated with this chapter. */
  readonly aliases: readonly string[];
  /** Coarse topic tags (without leading '#'). */
  readonly tags: readonly string[];
  /** Private anchor prose — NEVER sent to query planner or LLM bridges. */
  readonly anchorNote: string;
  readonly sensitivity: PinSensitivityClass;
  readonly updatedAt: string;
}

/**
 * Coarse, prose-free facet derived from an eligible MemoryPin.
 * Safe to inspect inside local query planning; never contains `anchorNote`.
 */
export interface CoarsePinFacet {
  readonly pinId: string;
  readonly chapter: string;
  readonly startDate?: string;
  readonly endDate?: string;
  readonly aliases: readonly string[];
  readonly tags: readonly string[];
  readonly sensitivity: Exclude<PinSensitivityClass, "vault-only-never-prompt">;
}

/** Per-pin encrypted record persisted in IndexedDB (never plaintext). */
export interface EncryptedPinRecord {
  readonly pinId: string;
  readonly memoryVaultId: string;
  readonly schemaVersion: typeof PINCUSHION_SCHEMA_VERSION;
  readonly nonceB64: string; // 12B random AES-256-GCM nonce
  readonly ciphertextB64: string; // AES-256-GCM(JSON(MemoryPin) || 16B tag), AAD = JSON([memoryVaultId, pinId, schemaVersion])
  readonly updatedAt: string;
}

/** Read-only representation of an Obsidian Markdown note indexed in RAM. */
export interface ObsidianNoteDoc {
  readonly path: string; // Vault-relative path, e.g. "Journal/2021-08-14-austin.md"
  readonly title: string;
  readonly body: string;
  /** Dates extracted from YAML frontmatter and filename (preferred over mtime). */
  readonly frontmatterDates: readonly string[];
  readonly tags: readonly string[];
  readonly aliases: readonly string[];
  readonly wikilinks: readonly string[];
  readonly mtimeMs: number;
}

export interface DateWindow {
  readonly startYear: number;
  readonly endYear: number;
  readonly startIso: string;
  readonly endIso: string;
}

export interface ContextLensChip {
  readonly id: string;
  readonly pinId: string;
  readonly pinChapter: string;
  readonly kind: "date-window" | "aliases" | "tags";
  readonly label: string;
  readonly values: readonly string[];
  readonly dateWindow?: DateWindow;
  readonly sensitivity: Exclude<PinSensitivityClass, "vault-only-never-prompt">;
}

export interface QueryExpansionOptions {
  /** DEC-GATE-01: Must be explicitly true to consult Tier 1 pins. Default: false. */
  readonly allowPincushion: boolean;
  /** Pin IDs of `explicit-approve` pins the user has explicitly approved for this query. */
  readonly approvedExplicitPinIds?: readonly string[];
  /** Chip IDs manually dismissed by the user in the Context Lens bar. */
  readonly disabledChipIds?: readonly string[];
  /** Optional ±N years padding applied to all active date windows (1-click widening). */
  readonly datePaddingYears?: number;
  /** 1-click "All time" override strips date scoping while keeping entity/alias recall. */
  readonly allTimeOverride?: boolean;
}

export interface ExpandedQueryPlan {
  readonly rawQuery: string;
  readonly usedPincushion: boolean;
  readonly activeFacets: readonly CoarsePinFacet[];
  /** `explicit-approve` pins that matched the query and await user pre-flight approval. */
  readonly pendingApprovalFacets: readonly CoarsePinFacet[];
  /** Removable "Show Your Work" chips for the Context Lens bar. */
  readonly chips: readonly ContextLensChip[];
  /** Expanded entity/alias/tag terms for Lane 1 & Lane 2. */
  readonly expandedTerms: readonly string[];
  /** Effective soft date window (null if allTimeOverride or no dated pins matched). */
  readonly effectiveDateWindow: DateWindow | null;
  /** True if the raw query contains personal/temporal cues that suggest offering `+ Pincushion`. */
  readonly personalCueDetected: boolean;
  /** Candidate phrase for passive post-search "Pin '<term>' to timeline?" capture. */
  readonly suggestedPinTerm: string | null;
}

export type SearchLaneId = "scoped" | "unscoped-entity" | "broad-raw";

export interface FusedSearchHit {
  readonly note: ObsidianNoteDoc;
  readonly rrfScore: number;
  readonly matchedLanes: readonly SearchLaneId[];
  readonly inDateWindow: boolean;
  readonly snippet: string;
  readonly matchedTerms: readonly string[];
}

export interface ThreeLaneSearchResult {
  readonly plan: ExpandedQueryPlan;
  readonly hits: readonly FusedSearchHit[];
  /** Hits that matched outside the active date window (for the expandable "outside timeframe" band). */
  readonly outsideWindowHits: readonly FusedSearchHit[];
  readonly laneCounts: Record<SearchLaneId, number>;
  readonly autoPromotedBroad: boolean;
  readonly elapsedMs: number;
}

/** Phase 3: Strictly local / LAN OpenAI-compatible LLM configuration. */
export interface LocalLlmConfig {
  readonly enabled: boolean;
  /** Must be loopback (localhost / 127.0.0.1 / [::1]) or RFC1918 LAN (10.x / 172.16-31.x / 192.168.x / *.local). */
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey?: string;
  readonly timeoutMs?: number;
}
