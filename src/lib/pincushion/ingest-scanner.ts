/**
 * Mnemonic Pincushion — Document & Transcript Ingestion Scanner (Phase 4)
 *
 * Pure, deterministic scanner that normalizes Markdown, plain text, WebVTT,
 * SubRip (SRT), and JSON transcript/chat exports, splits large documents on
 * paragraph/line boundaries with overlap, and runs fail-closed local
 * PII / secret / custody sensitivity classification.
 */

import type { PinSensitivityClass } from "./types.ts";
import type {
  DocumentChunk,
  IngestSourceFormat,
  RawIngestFile,
  StagedPinCandidate,
} from "./ingest-types.ts";

const EXCLUDED_SEGMENTS = new Set([".obsidian", ".git", "node_modules"]);

const ISO_DATE_REGEX =
  /\b(?:19|20)\d{2}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?(?=$|[^0-9])/g;

const INLINE_TAG_REGEX = /(?:^|[\s(\[])#([a-zA-Z][a-zA-Z0-9_/-]*)/g;

const NON_SPEAKER_KEYS = new Set([
  "http",
  "https",
  "mailto",
  "ftp",
  "date",
  "time",
  "title",
  "tags",
  "tag",
  "aliases",
  "alias",
  "created",
  "updated",
  "author",
  "source",
  "url",
  "uri",
  "id",
  "status",
  "type",
  "category",
  "subject",
  "note",
  "notes",
  "warning",
  "todo",
  "summary",
  "from",
  "to",
  "cc",
  "bcc",
  "file",
  "path",
  "chapter",
  "section",
  "location",
]);

const SENSITIVITY_RANK: Record<PinSensitivityClass, number> = {
  "core-timeline": 0,
  "explicit-approve": 1,
  "vault-only-never-prompt": 2,
};

function stricterSensitivity(
  a: PinSensitivityClass,
  b: PinSensitivityClass,
): PinSensitivityClass {
  return SENSITIVITY_RANK[a] >= SENSITIVITY_RANK[b] ? a : b;
}

function dedupeCaseInsensitive(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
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

function stableShortHash(input: string): string {
  // FNV-1a 32-bit hash for deterministic, browser+Node compatible IDs
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).padStart(6, "0");
}

/**
 * Detects supported ingest formats from a file path.
 * Returns `null` for unsupported extensions or paths inside `.obsidian/`, `.git/`, `node_modules/`.
 */
export function detectIngestFormat(path: string): IngestSourceFormat | null {
  if (typeof path !== "string" || path.trim().length === 0) {
    return null;
  }

  const normalized = path.replace(/\\/g, "/").trim();
  const segments = normalized.split("/").filter((s) => s.length > 0);
  for (const seg of segments) {
    if (EXCLUDED_SEGMENTS.has(seg.toLowerCase())) {
      return null;
    }
  }

  const filename = segments[segments.length - 1] ?? "";
  const dotIdx = filename.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === filename.length - 1) {
    return null;
  }

  const ext = filename.slice(dotIdx).toLowerCase();
  switch (ext) {
    case ".md":
    case ".markdown":
      return "markdown";
    case ".txt":
      return "text";
    case ".vtt":
      return "vtt";
    case ".srt":
      return "srt";
    case ".json":
      return "json";
    default:
      return null;
  }
}

function cleanSpeakerLabel(raw: string): string | null {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length > 48) return null;
  if (NON_SPEAKER_KEYS.has(cleaned.toLowerCase())) return null;
  // Reject pure numbers or timestamps
  if (/^\d+(?::\d+)*$/.test(cleaned)) return null;
  return cleaned;
}

function normalizeVttOrSrt(content: string): { text: string; speakers: string[] } {
  const lines = content.split("\n");
  const speakers: string[] = [];
  const outputLines: string[] = [];

  let inHeaderBlock = false;
  let inCueText = false;
  const timestampLineRegex =
    /^\s*(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}\s*-->\s*(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}(?:\s+.*)?$/;

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (i === 0 && /^WEBVTT\b/i.test(trimmed)) {
      continue;
    }

    if (!inCueText && /^(?:NOTE|STYLE|REGION)\b/i.test(trimmed)) {
      inHeaderBlock = true;
      continue;
    }

    if (inHeaderBlock) {
      if (trimmed === "") {
        inHeaderBlock = false;
      }
      continue;
    }

    if (trimmed === "") {
      inCueText = false;
      continue;
    }

    // Skip numeric cue indices (SRT/VTT) only outside active cue dialogue
    if (!inCueText && /^\d+$/.test(trimmed)) {
      continue;
    }

    // Skip timestamp lines and mark following lines as active cue dialogue
    if (timestampLineRegex.test(trimmed)) {
      inCueText = true;
      continue;
    }

    // Skip VTT metadata header lines like "Kind: captions" or "Language: en"
    if (
      outputLines.length === 0 &&
      /^(?:Kind|Language|X-TIMESTAMP-MAP)\s*:/i.test(trimmed)
    ) {
      continue;
    }

    let lineText = trimmed;

    // Extract WebVTT voice tag: <v Speaker Name>dialogue</v>
    const voiceMatch = lineText.match(/^<v(?:\.[^>\s]+)?\s+([^>]+)>([\s\S]*)$/i);
    if (voiceMatch) {
      const speaker = cleanSpeakerLabel(voiceMatch[1]);
      const rest = voiceMatch[2].replace(/<\/?[^>]+>/g, "").trim();
      if (speaker) {
        speakers.push(speaker);
        lineText = rest ? `${speaker}: ${rest}` : "";
      } else {
        lineText = rest;
      }
    } else {
      // Strip remaining inline VTT/SRT formatting tags (<i>, <b>, <c>, etc.)
      lineText = lineText.replace(/<\/?[^>]+>/g, "").trim();
      const colonMatch = lineText.match(
        /^([A-Z][A-Za-z0-9 ._-]{0,36}):\s+(.+)$/,
      );
      if (colonMatch) {
        const speaker = cleanSpeakerLabel(colonMatch[1]);
        if (speaker) {
          speakers.push(speaker);
        }
      }
    }

    if (lineText) {
      outputLines.push(lineText);
    }
  }

  return {
    text: outputLines.join("\n").trim(),
    speakers: dedupeCaseInsensitive(speakers),
  };
}

function extractTextFromJsonValue(value: unknown): string {
  if (typeof value === "string") {
    return value.trim();
  }
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      if (typeof item === "string") {
        const t = item.trim();
        if (t) parts.push(t);
      } else if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        if (typeof obj.text === "string" && obj.text.trim()) {
          parts.push(obj.text.trim());
        } else if (typeof obj.content === "string" && obj.content.trim()) {
          parts.push(obj.content.trim());
        }
      }
    }
    return parts.join(" ").trim();
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj.parts)) {
      return extractTextFromJsonValue(obj.parts);
    }
    if (typeof obj.text === "string") {
      return obj.text.trim();
    }
  }
  return "";
}

function extractTurnsFromJsonArray(
  items: readonly unknown[],
): { lines: string[]; speakers: string[] } | null {
  const lines: string[] = [];
  const speakers: string[] = [];

  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;

    const rawText =
      extractTextFromJsonValue(obj.text) ||
      extractTextFromJsonValue(obj.content) ||
      extractTextFromJsonValue(obj.message) ||
      extractTextFromJsonValue(obj.utterance) ||
      extractTextFromJsonValue(obj.transcript) ||
      extractTextFromJsonValue(obj.body);

    if (!rawText) continue;

    const rawSpeaker =
      (typeof obj.speaker === "string" && obj.speaker) ||
      (typeof obj.author === "string" && obj.author) ||
      (typeof obj.name === "string" && obj.name) ||
      (typeof obj.sender === "string" && obj.sender) ||
      (typeof obj.role === "string" && obj.role) ||
      (obj.author &&
      typeof obj.author === "object" &&
      typeof (obj.author as Record<string, unknown>).role === "string"
        ? String((obj.author as Record<string, unknown>).role)
        : "");

    const speaker = rawSpeaker ? cleanSpeakerLabel(rawSpeaker) : null;
    if (speaker) {
      speakers.push(speaker);
      lines.push(`${speaker}: ${rawText}`);
    } else {
      lines.push(rawText);
    }
  }

  return lines.length > 0 ? { lines, speakers } : null;
}

function normalizeJsonDoc(content: string): { text: string; speakers: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { text: content.trim(), speakers: [] };
  }

  if (Array.isArray(parsed)) {
    const extracted = extractTurnsFromJsonArray(parsed);
    if (extracted) {
      return {
        text: extracted.lines.join("\n").trim(),
        speakers: dedupeCaseInsensitive(extracted.speakers),
      };
    }
    const stringItems = parsed
      .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      .map((x) => x.trim());
    if (stringItems.length > 0) {
      return { text: stringItems.join("\n"), speakers: [] };
    }
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    const arrayKeys = [
      "messages",
      "utterances",
      "segments",
      "transcript",
      "entries",
      "conversation",
      "turns",
      "items",
    ];
    for (const key of arrayKeys) {
      const candidate = obj[key];
      if (Array.isArray(candidate)) {
        const extracted = extractTurnsFromJsonArray(candidate);
        if (extracted) {
          return {
            text: extracted.lines.join("\n").trim(),
            speakers: dedupeCaseInsensitive(extracted.speakers),
          };
        }
      }
    }

    // Single-string transcript/content fallback
    for (const key of ["transcript", "text", "content", "body"]) {
      if (typeof obj[key] === "string" && (obj[key] as string).trim()) {
        return normalizeMarkdownOrText(obj[key] as string);
      }
    }
  }

  return {
    text: JSON.stringify(parsed, null, 2).trim(),
    speakers: [],
  };
}

function extractSpeakersFromTextLines(text: string): string[] {
  const speakers: string[] = [];
  // Skip YAML frontmatter if present
  const body = text.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, "");
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^([A-Z][A-Za-z0-9 ._-]{0,32}):\s+\S/);
    if (match) {
      const speaker = cleanSpeakerLabel(match[1]);
      if (speaker) {
        speakers.push(speaker);
      }
    }
  }
  return dedupeCaseInsensitive(speakers);
}

function normalizeMarkdownOrText(content: string): {
  text: string;
  speakers: string[];
} {
  const text = content.trim();
  const speakers = extractSpeakersFromTextLines(text);
  return { text, speakers };
}

/**
 * Normalizes a transcript or document into clean text + detected speakers.
 */
export function normalizeTranscriptOrDoc(
  format: IngestSourceFormat,
  content: string,
): { text: string; speakers: string[] } {
  const cleaned = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!cleaned.trim()) {
    return { text: "", speakers: [] };
  }

  switch (format) {
    case "vtt":
    case "srt":
      return normalizeVttOrSrt(cleaned);
    case "json":
      return normalizeJsonDoc(cleaned);
    case "markdown":
    case "text":
      return normalizeMarkdownOrText(cleaned);
  }
}

/**
 * Standard Luhn algorithm check for 13–19 digit payment card candidates.
 */
function passesLuhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19 || !/^\d+$/.test(digits)) {
    return false;
  }
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

function containsPaymentCardNumber(text: string): boolean {
  // Grouped 4x4 card pattern (e.g. 4111-1111-1111-1111 or 4532 1488 0343 6467)
  if (/\b(?:\d{4}[-\s]){3}\d{4}\b/.test(text)) {
    return true;
  }
  // Any 13-19 digit sequence (possibly separated by single spaces/hyphens) that passes Luhn
  const matches = text.matchAll(/\b(?:\d[ -]?){13,19}\b/g);
  for (const m of matches) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) {
      return true;
    }
  }
  return false;
}

const VAULT_ONLY_TEXT_RULES: ReadonlyArray<{
  readonly label: string;
  readonly regex: RegExp;
}> = [
  { label: "SSN pattern detected", regex: /\b\d{3}-\d{2}-\d{4}\b/ },
  {
    label: "Private key block detected",
    regex: /BEGIN\s+[A-Z0-9 ]*PRIVATE KEY/i,
  },
  {
    label: "Seed phrase / BIP-39 / recovery key marker",
    regex:
      /\b(?:bip-?39|seed\s+phrase|mnemonic\s+phrase|recovery\s+(?:key|phrase|codes?)|backup\s+phrase|hardware\s+wallet\s+seed)\b/i,
  },
  {
    label: "Safe combination / physical vault marker",
    regex: /\b(?:safe\s+combo|safe\s+combination|vault\s+combination|lockbox\s+code)\b/i,
  },
  {
    label: "Bank routing / account credential marker",
    regex:
      /\b(?:bank\s+routing|routing\s+number|aba\s+routing|swift\s+code|iban\b|checking\s+account\s+#?\d)\b/i,
  },
  {
    label: "Password / master secret marker",
    regex:
      /\b(?:master\s+password|vault\s+password|password\s*[:=]\s*\S|passphrase\s*[:=]\s*\S|api[_-]?key\s*[:=]\s*\S|secret[_-]?key\s*[:=]\s*\S)\b/i,
  },
  {
    label: "API / cloud secret token prefix detected",
    regex:
      /\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/,
  },
];

const VAULT_ONLY_PATH_REGEX =
  /(?:^|[/\\])(?:vault-only|secrets?|passwords?|private-keys?|recovery-keys?|safe-combo)(?:[/\\._-]|$)/i;

const EXPLICIT_APPROVE_RULES: ReadonlyArray<{
  readonly label: string;
  readonly regex: RegExp;
}> = [
  {
    label: "Medical / health PII marker",
    regex:
      /\b(?:diagnosis|prescription|patient\s+(?:id|name|record|chart)|medical\s+record|therapist|psychiatrist|medication|dosage|lab\s+results?|blood\s+test|hipaa|oncology|clinic\s+visit|hospitalization)\b/i,
  },
  {
    label: "Legal / NDA / tax marker",
    regex:
      /\b(?:attorney|lawyer|legal\s+counsel|non-disclosure|\bnda\b|subpoena|litigation|lawsuit|settlement\s+agreement|tax\s+return|\bw-?2\b|\b1099\b|\birs\b|\bein\b|custody\s+agreement|divorce\s+decree)\b/i,
  },
];

/**
 * Classifies chunk sensitivity using deterministic local PII/secret/custody heuristics.
 * Hard-flags secrets, SSNs, cards, and private keys as `vault-only-never-prompt` (`localOnly: true`).
 * Flags medical/legal/tax PII as `explicit-approve` (`localOnly: true` for cloud safety).
 */
export function classifyChunkSensitivity(
  text: string,
  sourcePath: string,
): {
  localOnly: boolean;
  reasons: string[];
  suggestedSensitivity: PinSensitivityClass;
} {
  const reasons: string[] = [];
  let isVaultOnly = false;
  let isExplicitApprove = false;

  if (VAULT_ONLY_PATH_REGEX.test(sourcePath)) {
    isVaultOnly = true;
    reasons.push("Sensitive vault-only path marker");
  }

  for (const rule of VAULT_ONLY_TEXT_RULES) {
    if (rule.regex.test(text)) {
      isVaultOnly = true;
      reasons.push(rule.label);
    }
  }

  if (containsPaymentCardNumber(text)) {
    isVaultOnly = true;
    reasons.push("Credit/debit card number pattern detected");
  }

  for (const rule of EXPLICIT_APPROVE_RULES) {
    if (rule.regex.test(text)) {
      isExplicitApprove = true;
      reasons.push(rule.label);
    }
  }

  if (isVaultOnly) {
    return {
      localOnly: true,
      reasons,
      suggestedSensitivity: "vault-only-never-prompt",
    };
  }

  if (isExplicitApprove) {
    return {
      localOnly: true,
      reasons,
      suggestedSensitivity: "explicit-approve",
    };
  }

  return {
    localOnly: false,
    reasons: [],
    suggestedSensitivity: "core-timeline",
  };
}

/**
 * Redacts emails, phone numbers, SSNs, payment cards, long numeric IDs,
 * and private-key blocks before any optional cloud synthesis call.
 */
export function redactForCloud(text: string): string {
  if (!text) return "";

  let redacted = text;

  // 1. Private-key blocks (closed or unclosed)
  redacted = redacted.replace(
    /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END\s+[A-Z0-9 ]*PRIVATE KEY-----/gi,
    "[REDACTED_PRIVATE_KEY]",
  );
  redacted = redacted.replace(
    /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----[\s\S]*/gi,
    "[REDACTED_PRIVATE_KEY]",
  );

  // 2. SSNs
  redacted = redacted.replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[REDACTED_SSN]");

  // 3. Grouped payment card numbers (4x4 and Amex 4-6-5)
  redacted = redacted.replace(
    /\b(?:(?:\d{4}[-\s]){3}\d{4}|\d{4}[-\s]\d{6}[-\s]\d{5})\b/g,
    "[REDACTED_CARD]",
  );

  // 4. API / cloud secret tokens
  redacted = redacted.replace(
    /\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g,
    "[REDACTED_TOKEN]",
  );

  // 5. OS user-home directory paths (/Users/<user>, /home/<user>, C:\Users\<user>)
  redacted = redacted.replace(
    /(\/(?:Users|home))\/[^/\s"'`<>]+/g,
    "$1/[REDACTED_USER]",
  );
  redacted = redacted.replace(
    /([A-Za-z]:\\Users)\\[^\\\s"'`<>]+/gi,
    "$1\\[REDACTED_USER]",
  );

  // 6. Email addresses
  redacted = redacted.replace(
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    "[REDACTED_EMAIL]",
  );

  // 7. Phone numbers (US & common international formats)
  redacted = redacted.replace(
    /(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\b\d{3})[-.\s]\d{3}[-.\s]\d{4}\b/g,
    "[REDACTED_PHONE]",
  );

  // 8. Long numeric IDs (9+ consecutive digits)
  redacted = redacted.replace(/\b\d{9,}\b/g, "[REDACTED_ID]");

  return redacted;
}

function splitTextIntoChunks(text: string, maxChunkChars: number): string[] {
  const limit = Math.max(200, Math.floor(maxChunkChars));
  if (text.length <= limit) {
    return [text];
  }

  const overlap = Math.min(200, Math.floor(limit * 0.2));
  const chunks: string[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const remaining = text.length - cursor;
    if (remaining <= limit) {
      const tail = text.slice(cursor).trim();
      if (tail) chunks.push(tail);
      break;
    }

    const windowEnd = cursor + limit;
    const minBreak = cursor + Math.floor(limit * 0.5);
    const slice = text.slice(cursor, windowEnd);

    // Prefer paragraph boundary (\n\n), then line boundary (\n), then space
    let splitOffset = slice.lastIndexOf("\n\n");
    if (splitOffset < minBreak - cursor) {
      splitOffset = slice.lastIndexOf("\n");
    }
    if (splitOffset < minBreak - cursor) {
      splitOffset = slice.lastIndexOf(" ");
    }
    if (splitOffset <= 0) {
      splitOffset = limit;
    }

    const piece = text.slice(cursor, cursor + splitOffset).trim();
    if (piece) {
      chunks.push(piece);
    }

    const nextCursor = cursor + splitOffset - overlap;
    cursor = nextCursor > cursor ? nextCursor : cursor + splitOffset;
  }

  return chunks;
}

function extractDates(text: string, sourcePath: string): string[] {
  const filename = sourcePath.split(/[/\\]/).pop() ?? sourcePath;
  const fromPath = Array.from(filename.matchAll(ISO_DATE_REGEX), (m) => m[0]);
  const fromText = Array.from(text.matchAll(ISO_DATE_REGEX), (m) => m[0]);
  return dedupeCaseInsensitive([...fromPath, ...fromText]).sort();
}

function extractTags(text: string): string[] {
  const tags: string[] = [];
  for (const m of text.matchAll(INLINE_TAG_REGEX)) {
    if (m[1]) tags.push(m[1]);
  }
  // Also inspect YAML frontmatter tags if present
  const fmMatch = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (fmMatch) {
    const fmTagsMatch = fmMatch[1].match(/^tags?\s*:\s*\[([^\]]+)\]/im);
    if (fmTagsMatch) {
      for (const item of fmTagsMatch[1].split(",")) {
        const cleaned = item.replace(/['"#]/g, "").trim();
        if (cleaned) tags.push(cleaned);
      }
    }
  }
  return dedupeCaseInsensitive(tags);
}

/**
 * Scans raw files, normalizes supported formats, splits into overlapping chunks,
 * extracts dates/speakers/tags, and runs local sensitivity classification per chunk.
 */
export function scanAndChunkDocuments(
  files: readonly RawIngestFile[],
  maxChunkChars = 6000,
): DocumentChunk[] {
  const chunks: DocumentChunk[] = [];

  for (let fileIdx = 0; fileIdx < files.length; fileIdx += 1) {
    const file = files[fileIdx];
    const format = detectIngestFormat(file.path);
    if (!format) continue;

    const normalized = normalizeTranscriptOrDoc(format, file.content);
    if (!normalized.text) continue;

    const textParts = splitTextIntoChunks(normalized.text, maxChunkChars);
    const totalChunks = textParts.length;

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
      const chunkText = textParts[chunkIndex];
      const detectedDates = extractDates(chunkText, file.path);
      const detectedTags = extractTags(chunkText);

      // Filter doc speakers to those appearing in this chunk (or keep all if single chunk)
      const chunkSpeakers =
        totalChunks === 1
          ? normalized.speakers
          : normalized.speakers.filter((sp) =>
              chunkText.toLowerCase().includes(sp.toLowerCase()),
            );

      const sensitivity = classifyChunkSensitivity(chunkText, file.path);
      const chunkId = `chunk-${fileIdx}-${chunkIndex}-${stableShortHash(
        `${file.path}:${chunkIndex}:${chunkText.slice(0, 80)}`,
      )}`;

      chunks.push({
        chunkId,
        sourcePath: file.path,
        format,
        chunkIndex,
        totalChunks,
        text: chunkText,
        detectedDates,
        detectedSpeakers: chunkSpeakers,
        detectedTags,
        localOnly: sensitivity.localOnly,
        localOnlyReasons: sensitivity.reasons,
        suggestedSensitivity: sensitivity.suggestedSensitivity,
      });
    }
  }

  return chunks;
}

function titleCase(raw: string): string {
  return raw
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function deriveChapterTitle(sourcePath: string, firstChunkText: string): string {
  // Prefer H1 heading in markdown if present
  const body = firstChunkText.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, "");
  const h1Match = body.match(/^#\s+(.+)$/m);
  if (h1Match?.[1]) {
    const heading = h1Match[1].trim();
    if (heading.length >= 2 && heading.length <= 80) {
      return heading;
    }
  }

  const normalized = sourcePath.replace(/\\/g, "/");
  const filename = normalized.split("/").pop() ?? normalized;
  const stem = filename
    .replace(/\.[^.]+$/, "")
    .replace(/^(?:19|20)\d{2}(?:[-_]\d{2}(?:[-_]\d{2})?)?[-_\s]*/, "")
    .replace(/[-_]+/g, " ")
    .trim();

  if (stem.length >= 2) {
    return titleCase(stem);
  }

  const parts = normalized.split("/").filter(Boolean);
  if (parts.length >= 2) {
    return titleCase(parts[parts.length - 2].replace(/[-_]+/g, " "));
  }

  return "Untitled Chapter";
}

function dateSortKeyStart(dateStr: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  if (/^\d{4}-\d{2}$/.test(dateStr)) return `${dateStr}-01`;
  if (/^\d{4}$/.test(dateStr)) return `${dateStr}-01-01`;
  return dateStr;
}

function dateSortKeyEnd(dateStr: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  if (/^\d{4}-\d{2}$/.test(dateStr)) return `${dateStr}-31`;
  if (/^\d{4}$/.test(dateStr)) return `${dateStr}-12-31`;
  return dateStr;
}

function buildCleanSnippet(text: string, maxLen = 220): string {
  const flat = text
    .replace(/^---\n[\s\S]*?\n---(?:\n|$)/, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (flat.length <= maxLen) return flat;
  return `${flat.slice(0, maxLen).trimEnd()}…`;
}

/**
 * Produces baseline StagedPinCandidates deterministically from scanned chunks,
 * grouped by source file & year range, so the pipeline works with zero LLMs online.
 */
export function extractDeterministicCandidates(
  chunks: readonly DocumentChunk[],
): StagedPinCandidate[] {
  if (chunks.length === 0) return [];

  const groups = new Map<string, DocumentChunk[]>();
  for (const chunk of chunks) {
    const years = chunk.detectedDates
      .map((d) => d.slice(0, 4))
      .filter((y) => /^\d{4}$/.test(y))
      .sort();
    const yearKey =
      years.length > 0
        ? years[0] === years[years.length - 1]
          ? years[0]
          : `${years[0]}-${years[years.length - 1]}`
        : "undated";
    const groupKey = `${chunk.sourcePath}::${yearKey}`;
    let list = groups.get(groupKey);
    if (!list) {
      list = [];
      groups.set(groupKey, list);
    }
    list.push(chunk);
  }

  const candidates: StagedPinCandidate[] = [];

  for (const [groupKey, groupChunks] of groups) {
    const first = groupChunks[0];
    const chapter = deriveChapterTitle(first.sourcePath, first.text);

    const allDates = dedupeCaseInsensitive(
      groupChunks.flatMap((c) => c.detectedDates),
    );
    let startDate: string | undefined;
    let endDate: string | undefined;
    if (allDates.length > 0) {
      const sortedStart = [...allDates].sort((a, b) =>
        dateSortKeyStart(a).localeCompare(dateSortKeyStart(b)),
      );
      const sortedEnd = [...allDates].sort((a, b) =>
        dateSortKeyEnd(a).localeCompare(dateSortKeyEnd(b)),
      );
      startDate = sortedStart[0];
      endDate = sortedEnd[sortedEnd.length - 1];
    }

    const aliases = dedupeCaseInsensitive(
      groupChunks.flatMap((c) => c.detectedSpeakers),
    ).slice(0, 12);

    const folderSegments = first.sourcePath
      .replace(/\\/g, "/")
      .split("/")
      .slice(0, -1)
      .filter((s) => s.length > 1 && !s.startsWith("."));

    const tags = dedupeCaseInsensitive([
      ...groupChunks.flatMap((c) => c.detectedTags),
      ...folderSegments.map((s) => s.toLowerCase()),
    ]).slice(0, 12);

    let suggestedSensitivity: PinSensitivityClass = "core-timeline";
    let localOnly = false;
    for (const c of groupChunks) {
      suggestedSensitivity = stricterSensitivity(
        suggestedSensitivity,
        c.suggestedSensitivity,
      );
      if (c.localOnly || c.suggestedSensitivity === "vault-only-never-prompt") {
        localOnly = true;
      }
    }

    const evidenceSnippet = buildCleanSnippet(first.text, 200);
    const anchorNote = buildCleanSnippet(first.text, 280);
    const sourcePaths = dedupeCaseInsensitive(
      groupChunks.map((c) => c.sourcePath),
    );

    const confidence =
      0.5 +
      (startDate ? 0.1 : 0) +
      (aliases.length > 0 ? 0.05 : 0) +
      (tags.length > 0 ? 0.05 : 0);

    candidates.push({
      candidateId: `det-${stableShortHash(`${groupKey}:${chapter}`)}`,
      chapter,
      ...(startDate ? { startDate } : {}),
      ...(endDate ? { endDate } : {}),
      aliases,
      tags,
      anchorNote,
      suggestedSensitivity,
      confidence: Math.min(0.85, Number(confidence.toFixed(2))),
      sourcePaths,
      evidenceSnippet,
      extractedBy: "deterministic",
      localOnly,
      status: "pending",
    });
  }

  return candidates;
}
