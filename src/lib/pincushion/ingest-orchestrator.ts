/**
 * Mnemonic Pincushion — Multi-Stage Ingestion Orchestrator (Phase 4)
 *
 * SECURITY INVARIANTS (DEC-GATE-01):
 * 1. Local LAN LLM (Stage 2) is restricted strictly by `isAllowedLocalLanUrl`
 *    with `redirect: "error"` and `credentials: "omit"`, and safely processes
 *    ALL chunks including `localOnly` chunks on LAN.
 * 2. Optional Clef Synthesis (Stage 3) is OFF by default.
 *    - If `config.clef.endpoint` is a Local LAN URL (`isAllowedLocalLanUrl`),
 *      Clef runs on LAN, while still keeping `vault-only-never-prompt`
 *      candidates completely excluded and untouched.
 *    - If `config.clef.endpoint` is remote (non-LAN), it REQUIRES
 *      `config.clef.allowRemoteEndpoint === true`, hard-blocks ALL
 *      `localOnly` / `vault-only-never-prompt` candidates so zero bytes leave
 *      LAN, and applies `redactForCloud()` to every field sent remotely.
 * 3. `mergeCandidatePins()` NEVER downgrades sensitivity:
 *    `vault-only-never-prompt` > `explicit-approve` > `core-timeline`.
 */

import type { PinSensitivityClass } from "./types.ts";
import {
  INGEST_BUNDLE_VERSION,
  type DocumentChunk,
  type IngestPipelineConfig,
  type IngestProgressEvent,
  type IngestStagingBundle,
  type RawIngestFile,
  type StagedPinCandidate,
} from "./ingest-types.ts";
import { isAllowedLocalLanUrl } from "./local-llm.ts";
import {
  classifyChunkSensitivity,
  extractDeterministicCandidates,
  redactForCloud,
  scanAndChunkDocuments,
} from "./ingest-scanner.ts";

const DEFAULT_LOCAL_LLM_TIMEOUT_MS = 20_000;
const DEFAULT_CLEF_TIMEOUT_MS = 30_000;
const DEFAULT_CLEF_ENDPOINT = "http://localhost:3100/v1/chat/completions";

const VALID_SENSITIVITIES = new Set<PinSensitivityClass>([
  "vault-only-never-prompt",
  "core-timeline",
  "explicit-approve",
]);

const VALID_EXTRACTORS = new Set<StagedPinCandidate["extractedBy"]>([
  "deterministic",
  "local-llm",
  "clef-synthesizer",
]);

const VALID_STATUSES = new Set<StagedPinCandidate["status"]>([
  "pending",
  "approved",
  "dismissed",
]);

const SENSITIVITY_RANK: Record<PinSensitivityClass, number> = {
  "core-timeline": 0,
  "explicit-approve": 1,
  "vault-only-never-prompt": 2,
};

const EXTRACTOR_RANK: Record<StagedPinCandidate["extractedBy"], number> = {
  deterministic: 0,
  "local-llm": 1,
  "clef-synthesizer": 2,
};

const STATUS_RANK: Record<StagedPinCandidate["status"], number> = {
  dismissed: 0,
  pending: 1,
  approved: 2,
};

function stricterSensitivity(
  a: PinSensitivityClass,
  b: PinSensitivityClass,
): PinSensitivityClass {
  return SENSITIVITY_RANK[a] >= SENSITIVITY_RANK[b] ? a : b;
}

function normalizeSensitivity(
  raw: unknown,
  fallback: PinSensitivityClass,
): PinSensitivityClass {
  if (
    typeof raw === "string" &&
    VALID_SENSITIVITIES.has(raw as PinSensitivityClass)
  ) {
    return raw as PinSensitivityClass;
  }
  return fallback;
}

function dedupeCaseInsensitive(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const cleaned = raw.replace(/\s+/g, " ").trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(cleaned);
    }
  }
  return out;
}

function normalizeChapterKey(chapter: string): string {
  return chapter
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanOptionalDate(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  const match = trimmed.match(
    /^((?:19|20)\d{2}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?)$/,
  );
  return match ? match[1] : undefined;
}

function dateKeyStart(dateStr: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  if (/^\d{4}-\d{2}$/.test(dateStr)) return `${dateStr}-01`;
  if (/^\d{4}$/.test(dateStr)) return `${dateStr}-01-01`;
  return dateStr;
}

function dateKeyEnd(dateStr: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  if (/^\d{4}-\d{2}$/.test(dateStr)) return `${dateStr}-31`;
  if (/^\d{4}$/.test(dateStr)) return `${dateStr}-12-31`;
  return dateStr;
}

function earlierDate(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return dateKeyStart(a) <= dateKeyStart(b) ? a : b;
}

function laterDate(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return dateKeyEnd(a) >= dateKeyEnd(b) ? a : b;
}

function stableShortHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).padStart(6, "0");
}

function extractJsonArrayFromLlmText(content: string): unknown[] | null {
  let text = content.trim();
  if (!text) return null;

  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch?.[1]) {
    text = fenceMatch[1].trim();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const firstBracket = text.indexOf("[");
    const lastBracket = text.lastIndexOf("]");
    if (firstBracket === -1 || lastBracket <= firstBracket) {
      return null;
    }
    try {
      parsed = JSON.parse(text.slice(firstBracket, lastBracket + 1));
    } catch {
      return null;
    }
  }

  return Array.isArray(parsed) ? parsed : null;
}

function parseStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return dedupeCaseInsensitive(
    raw.filter((v): v is string => typeof v === "string"),
  );
}

/**
 * Merges candidate pins by normalized chapter name, combining aliases, tags,
 * sourcePaths, widest date span, and strictest sensitivity class
 * (`vault-only-never-prompt` > `explicit-approve` > `core-timeline`).
 * Never downgrades sensitivity or clears `localOnly`.
 */
export function mergeCandidatePins(
  candidates: readonly StagedPinCandidate[],
): StagedPinCandidate[] {
  const byChapter = new Map<string, StagedPinCandidate>();

  for (const incoming of candidates) {
    const trimmedChapter = incoming.chapter.trim();
    if (!trimmedChapter) continue;

    const key = normalizeChapterKey(trimmedChapter) || trimmedChapter.toLowerCase();
    const existing = byChapter.get(key);

    if (!existing) {
      const sensitivity = incoming.suggestedSensitivity;
      const localOnly =
        incoming.localOnly || sensitivity === "vault-only-never-prompt";
      byChapter.set(key, {
        ...incoming,
        chapter: trimmedChapter,
        aliases: dedupeCaseInsensitive(incoming.aliases),
        tags: dedupeCaseInsensitive(incoming.tags),
        sourcePaths: dedupeCaseInsensitive(incoming.sourcePaths),
        localOnly,
      });
      continue;
    }

    const mergedSensitivity = stricterSensitivity(
      existing.suggestedSensitivity,
      incoming.suggestedSensitivity,
    );
    const mergedLocalOnly =
      existing.localOnly ||
      incoming.localOnly ||
      mergedSensitivity === "vault-only-never-prompt";

    const preferIncomingProse =
      EXTRACTOR_RANK[incoming.extractedBy] >
        EXTRACTOR_RANK[existing.extractedBy] ||
      (EXTRACTOR_RANK[incoming.extractedBy] ===
        EXTRACTOR_RANK[existing.extractedBy] &&
        incoming.anchorNote.length > existing.anchorNote.length);

    const extractedBy =
      EXTRACTOR_RANK[incoming.extractedBy] >=
      EXTRACTOR_RANK[existing.extractedBy]
        ? incoming.extractedBy
        : existing.extractedBy;

    const status =
      STATUS_RANK[incoming.status] >= STATUS_RANK[existing.status]
        ? incoming.status
        : existing.status;

    const startDate = earlierDate(existing.startDate, incoming.startDate);
    const endDate = laterDate(existing.endDate, incoming.endDate);

    byChapter.set(key, {
      candidateId: existing.candidateId,
      chapter:
        preferIncomingProse && trimmedChapter.length >= existing.chapter.length
          ? trimmedChapter
          : existing.chapter,
      ...(startDate ? { startDate } : {}),
      ...(endDate ? { endDate } : {}),
      aliases: dedupeCaseInsensitive([...existing.aliases, ...incoming.aliases]),
      tags: dedupeCaseInsensitive([...existing.tags, ...incoming.tags]),
      anchorNote:
        preferIncomingProse && incoming.anchorNote.trim().length > 0
          ? incoming.anchorNote.trim()
          : existing.anchorNote.trim() || incoming.anchorNote.trim(),
      suggestedSensitivity: mergedSensitivity,
      confidence: Math.max(existing.confidence, incoming.confidence),
      sourcePaths: dedupeCaseInsensitive([
        ...existing.sourcePaths,
        ...incoming.sourcePaths,
      ]),
      evidenceSnippet:
        preferIncomingProse && incoming.evidenceSnippet.trim().length > 0
          ? incoming.evidenceSnippet.trim()
          : existing.evidenceSnippet.trim() || incoming.evidenceSnippet.trim(),
      extractedBy,
      localOnly: mergedLocalOnly,
      status,
    });
  }

  return Array.from(byChapter.values()).sort((a, b) => {
    const aDate = a.startDate ? dateKeyStart(a.startDate) : "9999-99-99";
    const bDate = b.startDate ? dateKeyStart(b.startDate) : "9999-99-99";
    if (aDate !== bDate) return aDate.localeCompare(bDate);
    return a.chapter.localeCompare(b.chapter);
  });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error("Ingestion run aborted.");
    err.name = "AbortError";
    throw err;
  }
}

function createLinkedController(
  timeoutMs: number,
  outerSignal?: AbortSignal,
): { controller: AbortController; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onOuterAbort = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) {
      controller.abort();
    } else {
      outerSignal.addEventListener("abort", onOuterAbort, { once: true });
    }
  }
  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      outerSignal?.removeEventListener("abort", onOuterAbort);
    },
  };
}

async function extractChunkWithLocalLlm(
  chunk: DocumentChunk,
  config: IngestPipelineConfig["localLlm"],
  fetchImpl: typeof fetch,
  outerSignal?: AbortSignal,
): Promise<StagedPinCandidate[] | null> {
  throwIfAborted(outerSignal);
  const endpoint = `${config.baseUrl.trim().replace(/\/+$/, "")}/chat/completions`;
  const timeoutMs =
    typeof config.timeoutMs === "number" &&
    Number.isFinite(config.timeoutMs) &&
    config.timeoutMs > 0
      ? config.timeoutMs
      : DEFAULT_LOCAL_LLM_TIMEOUT_MS;

  const { controller, cleanup } = createLinkedController(timeoutMs, outerSignal);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (typeof config.apiKey === "string" && config.apiKey.trim().length > 0) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  const payload = {
    model: config.model,
    temperature: 0.1,
    max_tokens: 1200,
    messages: [
      {
        role: "system",
        content:
          'Extract timeline memory pin candidates from the provided document chunk. Respond ONLY with a strict JSON array of objects, each having: { "chapter": string, "startDate"?: "YYYY-MM-DD"|"YYYY-MM"|"YYYY", "endDate"?: "YYYY-MM-DD"|"YYYY-MM"|"YYYY", "aliases": string[], "tags": string[], "anchorNote": string, "suggestedSensitivity": "core-timeline"|"explicit-approve"|"vault-only-never-prompt", "evidenceSnippet": string }. No prose or markdown.',
      },
      {
        role: "user",
        content: JSON.stringify({
          sourcePath: chunk.sourcePath,
          detectedDates: chunk.detectedDates,
          detectedSpeakers: chunk.detectedSpeakers,
          detectedTags: chunk.detectedTags,
          baselineSensitivity: chunk.suggestedSensitivity,
          text: chunk.text,
        }),
      },
    ],
  };

  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
      redirect: "error",
      credentials: "omit",
    });

    if (!response.ok) return null;

    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = json?.choices?.[0]?.message?.content;
    if (typeof content !== "string") return null;

    const rawItems = extractJsonArrayFromLlmText(content);
    if (!rawItems || rawItems.length === 0) return null;

    const candidates: StagedPinCandidate[] = [];
    for (let i = 0; i < rawItems.length; i += 1) {
      const item = rawItems[i];
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const chapter =
        typeof obj.chapter === "string" ? obj.chapter.trim() : "";
      if (!chapter) continue;

      const llmSensitivity = normalizeSensitivity(
        obj.suggestedSensitivity,
        chunk.suggestedSensitivity,
      );
      // Never downgrade sensitivity below the deterministic chunk classification
      const suggestedSensitivity = stricterSensitivity(
        chunk.suggestedSensitivity,
        llmSensitivity,
      );
      const localOnly =
        chunk.localOnly ||
        suggestedSensitivity === "vault-only-never-prompt" ||
        suggestedSensitivity === "explicit-approve";

      const startDate = cleanOptionalDate(obj.startDate);
      const endDate = cleanOptionalDate(obj.endDate);
      const aliases = dedupeCaseInsensitive([
        ...parseStringList(obj.aliases),
        ...chunk.detectedSpeakers,
      ]);
      const tags = dedupeCaseInsensitive([
        ...parseStringList(obj.tags),
        ...chunk.detectedTags,
      ]);
      const anchorNote =
        typeof obj.anchorNote === "string" && obj.anchorNote.trim().length > 0
          ? obj.anchorNote.trim()
          : chunk.text.slice(0, 240).trim();
      const evidenceSnippet =
        typeof obj.evidenceSnippet === "string" &&
        obj.evidenceSnippet.trim().length > 0
          ? obj.evidenceSnippet.trim()
          : chunk.text.slice(0, 180).trim();

      candidates.push({
        candidateId: `llm-${stableShortHash(
          `${chunk.chunkId}:${i}:${chapter}`,
        )}`,
        chapter,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
        aliases,
        tags,
        anchorNote,
        suggestedSensitivity,
        confidence: 0.78,
        sourcePaths: [chunk.sourcePath],
        evidenceSnippet,
        extractedBy: "local-llm",
        localOnly,
        status: "pending",
      });
    }

    return candidates.length > 0 ? candidates : null;
  } catch (err) {
    if (outerSignal?.aborted) {
      throw err;
    }
    return null;
  } finally {
    cleanup();
  }
}

function isCandidateRestricted(
  candidate: StagedPinCandidate,
  isRemoteEndpoint: boolean,
): boolean {
  // Vault-only candidates NEVER go to Clef (neither LAN nor remote)
  if (candidate.suggestedSensitivity === "vault-only-never-prompt") {
    return true;
  }

  // Remote endpoints hard-block ALL localOnly candidates
  if (isRemoteEndpoint && candidate.localOnly) {
    return true;
  }

  // Defense-in-depth re-check on candidate prose and sourcePaths
  const combinedText = [
    candidate.chapter,
    candidate.anchorNote,
    candidate.evidenceSnippet,
    candidate.aliases.join(" "),
    candidate.tags.join(" "),
  ].join("\n");

  const pathsToCheck =
    candidate.sourcePaths.length > 0 ? candidate.sourcePaths : [""];
  for (const srcPath of pathsToCheck) {
    const check = classifyChunkSensitivity(combinedText, srcPath);
    if (check.suggestedSensitivity === "vault-only-never-prompt") {
      return true;
    }
    if (isRemoteEndpoint && check.localOnly) {
      return true;
    }
  }

  return false;
}

async function synthesizeWithClef(
  eligibleCandidates: readonly StagedPinCandidate[],
  config: IngestPipelineConfig["clef"],
  endpoint: string,
  isRemoteEndpoint: boolean,
  fetchImpl: typeof fetch,
  outerSignal?: AbortSignal,
): Promise<{
  candidates: StagedPinCandidate[] | null;
  fallbackReason?: string;
}> {
  throwIfAborted(outerSignal);
  const timeoutMs =
    typeof config.timeoutMs === "number" &&
    Number.isFinite(config.timeoutMs) &&
    config.timeoutMs > 0
      ? config.timeoutMs
      : DEFAULT_CLEF_TIMEOUT_MS;

  const sanitize = (text: string): string =>
    isRemoteEndpoint ? redactForCloud(text) : text;

  const preparedSummary = eligibleCandidates.map((c) => ({
    candidateId: c.candidateId,
    chapter: sanitize(c.chapter),
    ...(c.startDate ? { startDate: c.startDate } : {}),
    ...(c.endDate ? { endDate: c.endDate } : {}),
    aliases: c.aliases.map((a) => sanitize(a)),
    tags: c.tags.map((t) => sanitize(t)),
    anchorNote: sanitize(c.anchorNote),
    evidenceSnippet: sanitize(c.evidenceSnippet),
    suggestedSensitivity: c.suggestedSensitivity,
    sourcePaths: c.sourcePaths.map((p) => sanitize(p)),
  }));

  const { controller, cleanup } = createLinkedController(timeoutMs, outerSignal);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (typeof config.apiKey === "string" && config.apiKey.trim().length > 0) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  const body = {
    model: config.model,
    temperature: 0.1,
    max_tokens: 4096,
    messages: [
      {
        role: "system",
        content:
          'You are Clef, a timeline memory synthesizer. Deduplicate and refine personal timeline pin candidates: merge duplicate chapters, unify alias variants (e.g. "M" and "Maya"), tighten date ranges, and refine sensitivity without ever downgrading sensitivity. Respond ONLY with a strict JSON array of objects: { "chapter": string, "startDate"?: string, "endDate"?: string, "aliases": string[], "tags": string[], "anchorNote": string, "suggestedSensitivity": "core-timeline"|"explicit-approve"|"vault-only-never-prompt", "sourcePaths": string[], "evidenceSnippet": string, "confidence"?: number }. No prose.',
      },
      {
        role: "user",
        content: JSON.stringify({ candidates: preparedSummary }),
      },
    ],
  };

  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
      redirect: "error",
      credentials: "omit",
    });

    if (!response.ok) {
      return {
        candidates: null,
        fallbackReason: `Clef endpoint returned HTTP ${response.status}`,
      };
    }

    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
      content?: Array<{ type?: string; text?: unknown }>;
    };

    let assistantText = "";
    const openAiContent = json?.choices?.[0]?.message?.content;
    if (typeof openAiContent === "string") {
      assistantText = openAiContent;
    } else if (Array.isArray(json?.content)) {
      assistantText = json.content
        .filter(
          (block): block is { type?: string; text: string } =>
            Boolean(block) && typeof block.text === "string",
        )
        .map((block) => block.text)
        .join("\n");
    }

    const rawItems = extractJsonArrayFromLlmText(assistantText);
    if (!rawItems || rawItems.length === 0) {
      return {
        candidates: null,
        fallbackReason: "Clef did not return a valid JSON candidate array",
      };
    }

    // Track strictest sensitivity & localOnly by sourcePath (raw and redacted) so Clef can never downgrade
    const sensitivityBySourcePath = new Map<string, PinSensitivityClass>();
    const localOnlyBySourcePath = new Map<string, boolean>();
    for (const orig of eligibleCandidates) {
      for (const sp of orig.sourcePaths) {
        const keys = isRemoteEndpoint ? [sp, redactForCloud(sp)] : [sp];
        for (const key of keys) {
          const prev = sensitivityBySourcePath.get(key) ?? "core-timeline";
          sensitivityBySourcePath.set(
            key,
            stricterSensitivity(prev, orig.suggestedSensitivity),
          );
          if (orig.localOnly) {
            localOnlyBySourcePath.set(key, true);
          }
        }
      }
    }

    const synthesized: StagedPinCandidate[] = [];
    for (let i = 0; i < rawItems.length; i += 1) {
      const item = rawItems[i];
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const chapter =
        typeof obj.chapter === "string" ? obj.chapter.trim() : "";
      if (!chapter) continue;

      const sourcePaths = parseStringList(obj.sourcePaths);
      let floorSensitivity: PinSensitivityClass = "core-timeline";
      let preserveLocalOnly = false;
      for (const sp of sourcePaths) {
        const origSens = sensitivityBySourcePath.get(sp);
        if (origSens) {
          floorSensitivity = stricterSensitivity(floorSensitivity, origSens);
        }
        if (localOnlyBySourcePath.get(sp)) {
          preserveLocalOnly = true;
        }
      }

      const clefSensitivity = normalizeSensitivity(
        obj.suggestedSensitivity,
        floorSensitivity,
      );
      const suggestedSensitivity = stricterSensitivity(
        floorSensitivity,
        clefSensitivity,
      );

      const startDate = cleanOptionalDate(obj.startDate);
      const endDate = cleanOptionalDate(obj.endDate);
      const rawConf =
        typeof obj.confidence === "number" &&
        Number.isFinite(obj.confidence) &&
        obj.confidence >= 0 &&
        obj.confidence <= 1
          ? obj.confidence
          : 0.88;

      synthesized.push({
        candidateId: `clef-${stableShortHash(`${i}:${chapter}:${sourcePaths.join(",")}`)}`,
        chapter,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
        aliases: parseStringList(obj.aliases),
        tags: parseStringList(obj.tags),
        anchorNote:
          typeof obj.anchorNote === "string" ? obj.anchorNote.trim() : "",
        suggestedSensitivity,
        confidence: rawConf,
        sourcePaths,
        evidenceSnippet:
          typeof obj.evidenceSnippet === "string"
            ? obj.evidenceSnippet.trim()
            : "",
        extractedBy: "clef-synthesizer",
        localOnly:
          preserveLocalOnly ||
          suggestedSensitivity === "vault-only-never-prompt",
        status: "pending",
      });
    }

    if (synthesized.length === 0) {
      return {
        candidates: null,
        fallbackReason: "Clef returned zero valid candidates",
      };
    }

    return { candidates: synthesized };
  } catch (err) {
    if (outerSignal?.aborted) {
      throw err;
    }
    const isAbort =
      controller.signal.aborted ||
      (err instanceof Error && err.name === "AbortError");
    return {
      candidates: null,
      fallbackReason: isAbort
        ? `Clef request timed out after ${timeoutMs}ms`
        : err instanceof Error
          ? err.message
          : "Clef request failed",
    };
  } finally {
    cleanup();
  }
}

/**
 * Runs the 4-stage Mnemonic Pincushion ingestion pipeline:
 * 1. Scanning & local PII/secret classification
 * 2. Optional Local LAN LLM extraction (with deterministic fallback per chunk)
 * 3. Optional Clef cross-document synthesis (LAN by default; remote requires explicit opt-in + hard-blocks localOnly/vault-only + PII redaction)
 * 4. Merging & deduplication (never downgrading sensitivity)
 */
export async function runIngestPipeline(
  files: readonly RawIngestFile[],
  config: IngestPipelineConfig,
  options?: {
    onProgress?: (event: IngestProgressEvent) => void;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  },
): Promise<IngestStagingBundle> {
  const startedAt = performance.now();
  const emit = options?.onProgress;
  const resolvedFetch = options?.fetchImpl ?? globalThis.fetch;
  const signal = options?.signal;

  throwIfAborted(signal);

  // Stage 1: Scanning
  emit?.({
    stage: "scanning",
    completed: 0,
    total: files.length,
    message: `Scanning ${files.length} file(s)…`,
  });

  const chunks = scanAndChunkDocuments(files, config.maxChunkChars ?? 6000);
  const chunksBlockedFromRemote = chunks.filter(
    (c) => c.localOnly || c.suggestedSensitivity === "vault-only-never-prompt",
  ).length;

  emit?.({
    stage: "scanning",
    completed: files.length,
    total: files.length,
    message: `Created ${chunks.length} chunk(s) (${chunksBlockedFromRemote} local-only).`,
  });

  // Stage 2: Local LAN LLM (or deterministic fallback)
  let stage2Candidates: StagedPinCandidate[] = [];
  let localLlmChunksProcessed = 0;

  const canUseLocalLlm =
    config.localLlm.enabled &&
    isAllowedLocalLanUrl(config.localLlm.baseUrl).allowed &&
    typeof resolvedFetch === "function";

  if (canUseLocalLlm && chunks.length > 0) {
    const concurrency = Math.max(
      1,
      Math.min(12, Math.floor(config.concurrency ?? 3)),
    );
    emit?.({
      stage: "local-llm",
      completed: 0,
      total: chunks.length,
      message: `Extracting pins via Local LAN LLM (${config.localLlm.model})…`,
    });

    let completedChunks = 0;
    for (let i = 0; i < chunks.length; i += concurrency) {
      throwIfAborted(signal);
      const batch = chunks.slice(i, i + concurrency);
      const batchResults = await Promise.all(
        batch.map(async (chunk) => {
          const llmResult = await extractChunkWithLocalLlm(
            chunk,
            config.localLlm,
            resolvedFetch,
            signal,
          );
          if (llmResult && llmResult.length > 0) {
            localLlmChunksProcessed += 1;
            return llmResult;
          }
          return extractDeterministicCandidates([chunk]);
        }),
      );

      throwIfAborted(signal);
      for (const res of batchResults) {
        stage2Candidates.push(...res);
      }

      completedChunks += batch.length;
      emit?.({
        stage: "local-llm",
        completed: completedChunks,
        total: chunks.length,
        message: `Processed ${completedChunks}/${chunks.length} chunk(s) locally.`,
      });
    }
  } else {
    stage2Candidates = extractDeterministicCandidates(chunks);
    emit?.({
      stage: "local-llm",
      completed: chunks.length,
      total: chunks.length,
      message: "Local LAN LLM disabled or unavailable; used deterministic extraction.",
    });
  }

  throwIfAborted(signal);
  // Stage 3: Optional Clef synthesis (LAN-first; remote requires allowRemoteEndpoint + hard-blocks localOnly/vault-only + redacts PII)
  let clefUsed = false;
  let clefFallbackReason: string | undefined;
  let preMergeCandidates: StagedPinCandidate[] = stage2Candidates;

  if (config.clef.enabled === true) {
    const clefEndpoint = config.clef.endpoint?.trim() || DEFAULT_CLEF_ENDPOINT;
    const lanCheck = isAllowedLocalLanUrl(clefEndpoint);
    const isRemoteEndpoint = !lanCheck.allowed;

    // Unconditionally validate URL scheme, embedded credentials, and dangerous IPs
    // even when allowRemoteEndpoint is enabled.
    let endpointRejection: string | null = null;
    try {
      const parsed = new URL(clefEndpoint);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        endpointRejection = `Clef endpoint protocol '${parsed.protocol}' is forbidden`;
      } else if (parsed.username || parsed.password) {
        endpointRejection = "Clef endpoint must not embed credentials in URL";
      } else {
        const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
        if (
          host === "0.0.0.0" ||
          host === "::" ||
          host.startsWith("0.") ||
          host.startsWith("169.254.") ||
          host.startsWith("::ffff:") ||
          /^fe[89ab][0-9a-f]:/.test(host) ||
          /^ff[0-9a-f]{2}:/.test(host)
        ) {
          endpointRejection = `Clef endpoint host '${host}' is forbidden (metadata/unspecified/mapped/link-local IP)`;
        } else if (isRemoteEndpoint && parsed.protocol !== "https:") {
          endpointRejection =
            "Remote Clef endpoints must use https:// (plain http:// is allowed only on local LAN)";
        }
      }
    } catch {
      endpointRejection = "Clef endpoint is not a valid URL";
    }

    if (endpointRejection) {
      clefFallbackReason = endpointRejection;
      emit?.({
        stage: "clef-synthesis",
        completed: 1,
        total: 1,
        message: clefFallbackReason,
      });
    } else if (isRemoteEndpoint && config.clef.allowRemoteEndpoint !== true) {
      clefFallbackReason =
        "Remote Clef endpoint blocked (allowRemoteEndpoint is not enabled)";
      emit?.({
        stage: "clef-synthesis",
        completed: 1,
        total: 1,
        message: clefFallbackReason,
      });
    } else {
      const heldLocalCandidates: StagedPinCandidate[] = [];
      const clefEligibleCandidates: StagedPinCandidate[] = [];

      for (const candidate of stage2Candidates) {
        if (isCandidateRestricted(candidate, isRemoteEndpoint)) {
          heldLocalCandidates.push({
            ...candidate,
            localOnly:
              candidate.localOnly ||
              candidate.suggestedSensitivity === "vault-only-never-prompt",
          });
        } else {
          clefEligibleCandidates.push(candidate);
        }
      }

      emit?.({
        stage: "clef-synthesis",
        completed: 0,
        total: 1,
        message: `Synthesizing ${clefEligibleCandidates.length} candidate(s) with Clef (${isRemoteEndpoint ? "remote, redacted" : "LAN"}; ${heldLocalCandidates.length} held local-only)…`,
      });

      if (clefEligibleCandidates.length === 0) {
        clefFallbackReason =
          "All candidates were restricted/local-only; skipped Clef synthesis";
      } else if (typeof resolvedFetch !== "function") {
        clefFallbackReason = "Fetch API is unavailable";
      } else {
        const synthResult = await synthesizeWithClef(
          clefEligibleCandidates,
          config.clef,
          clefEndpoint,
          isRemoteEndpoint,
          resolvedFetch,
          signal,
        );
        throwIfAborted(signal);
        if (synthResult.candidates && synthResult.candidates.length > 0) {
          clefUsed = true;
          preMergeCandidates = [
            ...synthResult.candidates,
            ...heldLocalCandidates,
          ];
        } else {
          clefFallbackReason =
            synthResult.fallbackReason ?? "Clef synthesis failed";
          preMergeCandidates = [
            ...clefEligibleCandidates,
            ...heldLocalCandidates,
          ];
        }
      }

      emit?.({
        stage: "clef-synthesis",
        completed: 1,
        total: 1,
        message: clefUsed
          ? "Clef synthesis completed."
          : `Clef synthesis skipped/fallback: ${clefFallbackReason ?? "unavailable"}`,
      });
    }
  }

  // Stage 4: Merging & deduplication
  emit?.({
    stage: "merging",
    completed: 0,
    total: 1,
    message: `Merging ${preMergeCandidates.length} candidate(s)…`,
  });

  const mergedCandidates = mergeCandidatePins(preMergeCandidates);
  const elapsedMs = Math.max(0, Math.round(performance.now() - startedAt));

  emit?.({
    stage: "merging",
    completed: 1,
    total: 1,
    message: `Merged into ${mergedCandidates.length} staged pin candidate(s).`,
  });

  emit?.({
    stage: "done",
    completed: 1,
    total: 1,
    message: `Ingestion complete in ${elapsedMs}ms.`,
  });

  return {
    version: INGEST_BUNDLE_VERSION,
    generatedAt: new Date().toISOString(),
    stats: {
      filesScanned: files.length,
      chunksCreated: chunks.length,
      chunksBlockedFromRemote,
      localLlmChunksProcessed,
      clefUsed,
      ...(clefFallbackReason ? { clefFallbackReason } : {}),
      candidatesProduced: mergedCandidates.length,
      elapsedMs,
    },
    candidates: mergedCandidates,
  };
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

function isFiniteNonNegInt(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Strict runtime validator for importing a `staged-pins.json` bundle into the UI.
 * Returns `null` if the JSON is malformed or violates the `INGEST_BUNDLE_VERSION` contract.
 */
export function parseIngestStagingBundle(
  rawJson: string,
): IngestStagingBundle | null {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.version !== INGEST_BUNDLE_VERSION) {
    return null;
  }
  if (typeof obj.generatedAt !== "string" || obj.generatedAt.trim() === "") {
    return null;
  }

  if (!obj.stats || typeof obj.stats !== "object" || Array.isArray(obj.stats)) {
    return null;
  }
  const s = obj.stats as Record<string, unknown>;
  if (
    !isFiniteNonNegInt(s.filesScanned) ||
    !isFiniteNonNegInt(s.chunksCreated) ||
    !isFiniteNonNegInt(s.chunksBlockedFromRemote) ||
    !isFiniteNonNegInt(s.localLlmChunksProcessed) ||
    typeof s.clefUsed !== "boolean" ||
    !isFiniteNonNegInt(s.candidatesProduced) ||
    !isFiniteNonNegInt(s.elapsedMs)
  ) {
    return null;
  }
  if (
    s.clefFallbackReason !== undefined &&
    typeof s.clefFallbackReason !== "string"
  ) {
    return null;
  }

  if (!Array.isArray(obj.candidates)) {
    return null;
  }

  const validatedCandidates: StagedPinCandidate[] = [];
  for (const item of obj.candidates) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return null;
    }
    const c = item as Record<string, unknown>;
    if (
      typeof c.candidateId !== "string" ||
      c.candidateId.trim() === "" ||
      typeof c.chapter !== "string" ||
      c.chapter.trim() === "" ||
      !isStringArray(c.aliases) ||
      !isStringArray(c.tags) ||
      typeof c.anchorNote !== "string" ||
      typeof c.suggestedSensitivity !== "string" ||
      !VALID_SENSITIVITIES.has(c.suggestedSensitivity as PinSensitivityClass) ||
      typeof c.confidence !== "number" ||
      !Number.isFinite(c.confidence) ||
      c.confidence < 0 ||
      c.confidence > 1 ||
      !isStringArray(c.sourcePaths) ||
      typeof c.evidenceSnippet !== "string" ||
      typeof c.extractedBy !== "string" ||
      !VALID_EXTRACTORS.has(
        c.extractedBy as StagedPinCandidate["extractedBy"],
      ) ||
      typeof c.localOnly !== "boolean" ||
      typeof c.status !== "string" ||
      !VALID_STATUSES.has(c.status as StagedPinCandidate["status"])
    ) {
      return null;
    }

    if (c.startDate !== undefined && typeof c.startDate !== "string") {
      return null;
    }
    if (c.endDate !== undefined && typeof c.endDate !== "string") {
      return null;
    }

    validatedCandidates.push({
      candidateId: c.candidateId,
      chapter: c.chapter,
      ...(c.startDate !== undefined ? { startDate: c.startDate } : {}),
      ...(c.endDate !== undefined ? { endDate: c.endDate } : {}),
      aliases: [...c.aliases],
      tags: [...c.tags],
      anchorNote: c.anchorNote,
      suggestedSensitivity: c.suggestedSensitivity as PinSensitivityClass,
      confidence: c.confidence,
      sourcePaths: [...c.sourcePaths],
      evidenceSnippet: c.evidenceSnippet,
      extractedBy: c.extractedBy as StagedPinCandidate["extractedBy"],
      localOnly: c.localOnly,
      status: c.status as StagedPinCandidate["status"],
    });
  }

  return {
    version: INGEST_BUNDLE_VERSION,
    generatedAt: obj.generatedAt,
    stats: {
      filesScanned: s.filesScanned,
      chunksCreated: s.chunksCreated,
      chunksBlockedFromRemote: s.chunksBlockedFromRemote,
      localLlmChunksProcessed: s.localLlmChunksProcessed,
      clefUsed: s.clefUsed,
      ...(typeof s.clefFallbackReason === "string"
        ? { clefFallbackReason: s.clefFallbackReason }
        : {}),
      candidatesProduced: s.candidatesProduced,
      elapsedMs: s.elapsedMs,
    },
    candidates: validatedCandidates,
  };
}
