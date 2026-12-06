import type { LocalLlmConfig, MemoryPin, PinSensitivityClass } from "./types.ts";

export const INGEST_BUNDLE_VERSION = "pincushion-ingest-v1" as const;

export type IngestSourceFormat = "markdown" | "text" | "vtt" | "srt" | "json";

export interface RawIngestFile {
  readonly path: string;
  readonly content: string;
  readonly mtimeMs?: number;
}

export interface DocumentChunk {
  readonly chunkId: string;
  readonly sourcePath: string;
  readonly format: IngestSourceFormat;
  readonly chunkIndex: number;
  readonly totalChunks: number;
  readonly text: string;
  readonly detectedDates: readonly string[];
  readonly detectedSpeakers: readonly string[];
  readonly detectedTags: readonly string[];
  /** True if local PII/secret/custody heuristics flagged this chunk as strictly local-only. */
  readonly localOnly: boolean;
  readonly localOnlyReasons: readonly string[];
  readonly suggestedSensitivity: PinSensitivityClass;
}

export interface StagedPinCandidate {
  readonly candidateId: string;
  readonly chapter: string;
  readonly startDate?: string;
  readonly endDate?: string;
  readonly aliases: readonly string[];
  readonly tags: readonly string[];
  readonly anchorNote: string;
  readonly suggestedSensitivity: PinSensitivityClass;
  readonly confidence: number; // 0..1
  readonly sourcePaths: readonly string[];
  readonly evidenceSnippet: string;
  readonly extractedBy: "deterministic" | "local-llm" | "clef-synthesizer";
  readonly localOnly: boolean;
  readonly status: "pending" | "approved" | "dismissed";
}

export interface ClefSynthesizerConfig {
  /** DEC-GATE-01: Must be explicitly true to enable Clef cross-document synthesis & deduplication. Default: false. */
  readonly enabled: boolean;
  /** Clef OpenAI-compatible or custom synthesis endpoint (defaults to local LAN http://localhost:3100/v1/chat/completions). */
  readonly endpoint: string;
  /** Optional session-only bearer/API key (never persisted to disk/localStorage). */
  readonly apiKey: string;
  readonly model: string;
  /** Explicit opt-in required if Clef endpoint is outside local LAN (remote endpoints still hard-block localOnly/vault-only chunks & apply PII redaction). */
  readonly allowRemoteEndpoint?: boolean;
  readonly timeoutMs?: number;
}

export interface IngestPipelineConfig {
  readonly localLlm: LocalLlmConfig;
  readonly clef: ClefSynthesizerConfig;
  /** Max characters per chunk (default 6000). */
  readonly maxChunkChars?: number;
  /** Max concurrent Local LLM chunk requests (default 3). */
  readonly concurrency?: number;
}

export interface IngestProgressEvent {
  readonly stage:
    | "scanning"
    | "local-llm"
    | "clef-synthesis"
    | "merging"
    | "done";
  readonly completed: number;
  readonly total: number;
  readonly message: string;
}

export interface IngestPipelineStats {
  readonly filesScanned: number;
  readonly chunksCreated: number;
  readonly chunksBlockedFromRemote: number;
  readonly localLlmChunksProcessed: number;
  readonly clefUsed: boolean;
  readonly clefFallbackReason?: string;
  readonly candidatesProduced: number;
  readonly elapsedMs: number;
}

export interface IngestStagingBundle {
  readonly version: typeof INGEST_BUNDLE_VERSION;
  readonly generatedAt: string;
  readonly stats: IngestPipelineStats;
  readonly candidates: readonly StagedPinCandidate[];
}

export function candidateToMemoryPin(
  candidate: StagedPinCandidate,
  overrideSensitivity?: PinSensitivityClass,
): MemoryPin {
  return {
    id: `pin-ingested-${candidate.candidateId}`,
    chapter: candidate.chapter,
    startDate: candidate.startDate,
    endDate: candidate.endDate,
    aliases: [...candidate.aliases],
    tags: [...candidate.tags],
    anchorNote: candidate.anchorNote,
    sensitivity: overrideSensitivity ?? candidate.suggestedSensitivity,
    updatedAt: new Date().toISOString(),
  };
}
