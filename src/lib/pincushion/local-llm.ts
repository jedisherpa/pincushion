/**
 * Phase 3: Strictly Local / LAN OpenAI-compatible LLM Query Rewriter.
 *
 * SECURITY INVARIANTS (DEC-GATE-01):
 * 1. ONLY loopback (localhost, 127.0.0.0/8, ::1), RFC1918 private IPv4
 *    (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16), mDNS *.local, and IPv6 ULA
 *    (fc00::/7) endpoints are permitted. Public hosts, cloud metadata IPs
 *    (169.254.169.254), 0.0.0.0, credentials-in-URL, and IPv4-mapped IPv6
 *    bypasses (::ffff:...) are hard-rejected before fetch is ever called.
 * 2. Fail-closed facet sanitization: ONLY `core-timeline` and `explicit-approve`
 *    facets pass through, stripped strictly to `{ chapter, startDate, endDate, aliases, tags }`.
 *    `anchorNote` and `vault-only-never-prompt` pins are NEVER serialized.
 * 3. Any network/timeout/parse failure degrades gracefully with `usedLocalLlm: false`.
 */

import type { CoarsePinFacet, LocalLlmConfig } from "./types.ts";

export interface LocalLanUrlCheck {
  readonly allowed: boolean;
  readonly reason?: string;
}

export interface LocalLlmRewriteResult {
  readonly usedLocalLlm: boolean;
  readonly extraTerms: readonly string[];
  readonly model?: string;
  readonly elapsedMs: number;
  readonly fallbackReason?: string;
}

interface SanitizedLlmFacet {
  readonly chapter: string;
  readonly startDate?: string;
  readonly endDate?: string;
  readonly aliases: readonly string[];
  readonly tags: readonly string[];
}

const DEFAULT_TIMEOUT_MS = 4000;
const MAX_TERMS = 8;
const MAX_TERM_LENGTH = 64;

const IPV4_REGEX = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const MDNS_LOCAL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.local$/;
const IPV6_ULA_REGEX = /^f[cd][0-9a-f]{2}:[0-9a-f:]*$/;

/**
 * Validates that a base URL points strictly to a local loopback or LAN address.
 */
export function isAllowedLocalLanUrl(rawUrl: string): LocalLanUrlCheck {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    return { allowed: false, reason: "URL must be a non-empty string" };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { allowed: false, reason: "Invalid URL syntax" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      allowed: false,
      reason: `Unsupported protocol "${parsed.protocol}"; only http: and https: are allowed`,
    };
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return {
      allowed: false,
      reason: "Credentials embedded in URL are not allowed",
    };
  }

  const rawHost = parsed.hostname.toLowerCase();
  if (!rawHost) {
    return { allowed: false, reason: "URL hostname is missing" };
  }

  // IPv6 literal in WHATWG URL is wrapped in brackets: "[::1]"
  if (rawHost.startsWith("[") && rawHost.endsWith("]")) {
    const ipv6 = rawHost.slice(1, -1);

    // Explicitly block IPv4-mapped IPv6 bypasses (e.g. ::ffff:8.8.8.8 -> ::ffff:808:808)
    if (ipv6.includes("::ffff:") || ipv6.startsWith("0:0:0:0:0:ffff:")) {
      return {
        allowed: false,
        reason: "IPv4-mapped IPv6 addresses are not allowed",
      };
    }

    if (ipv6 === "::1") {
      return { allowed: true };
    }

    if (IPV6_ULA_REGEX.test(ipv6)) {
      return { allowed: true };
    }

    return {
      allowed: false,
      reason: `IPv6 address "${rawHost}" is not loopback (::1) or ULA (fc00::/7)`,
    };
  }

  // Exact loopback hostname
  if (rawHost === "localhost") {
    return { allowed: true };
  }

  // IPv4 literal check
  const ipv4Match = IPV4_REGEX.exec(rawHost);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    const c = Number(ipv4Match[3]);
    const d = Number(ipv4Match[4]);

    if (a > 255 || b > 255 || c > 255 || d > 255) {
      return { allowed: false, reason: `Invalid IPv4 address "${rawHost}"` };
    }

    if (a === 0) {
      return {
        allowed: false,
        reason: `Unspecified address "${rawHost}" is not allowed`,
      };
    }

    if (a === 169 && b === 254) {
      return {
        allowed: false,
        reason: `Link-local / cloud metadata address "${rawHost}" is not allowed`,
      };
    }

    // Loopback 127.0.0.0/8
    if (a === 127) {
      return { allowed: true };
    }

    // RFC1918 10.0.0.0/8
    if (a === 10) {
      return { allowed: true };
    }

    // RFC1918 172.16.0.0/12 (172.16.x.x - 172.31.x.x)
    if (a === 172 && b >= 16 && b <= 31) {
      return { allowed: true };
    }

    // RFC1918 192.168.0.0/16
    if (a === 192 && b === 168) {
      return { allowed: true };
    }

    return {
      allowed: false,
      reason: `Public or non-RFC1918 IPv4 address "${rawHost}" is not allowed`,
    };
  }

  // mDNS single-label .local hostname (e.g. mac-studio.local)
  if (MDNS_LOCAL_REGEX.test(rawHost)) {
    return { allowed: true };
  }

  return {
    allowed: false,
    reason: `Public or non-LAN host "${rawHost}" is not allowed`,
  };
}

/**
 * Fail-closed projection: keeps ONLY `core-timeline` and `explicit-approve`
 * facets and strips every field outside `{ chapter, startDate, endDate, aliases, tags }`.
 */
function sanitizeFacetsForLocalLlm(
  approvedFacets: readonly CoarsePinFacet[],
): SanitizedLlmFacet[] {
  const sanitized: SanitizedLlmFacet[] = [];

  for (const facet of approvedFacets) {
    if (!facet || typeof facet !== "object") continue;

    // Runtime guard even if a caller passes a MemoryPin cast as CoarsePinFacet
    const sensitivity = (facet as { sensitivity?: unknown }).sensitivity;
    if (sensitivity !== "core-timeline" && sensitivity !== "explicit-approve") {
      continue;
    }

    const chapter =
      typeof facet.chapter === "string" ? facet.chapter.trim() : "";
    const startDate =
      typeof facet.startDate === "string" && facet.startDate.trim().length > 0
        ? facet.startDate.trim()
        : undefined;
    const endDate =
      typeof facet.endDate === "string" && facet.endDate.trim().length > 0
        ? facet.endDate.trim()
        : undefined;
    const aliases = Array.isArray(facet.aliases)
      ? facet.aliases
          .filter((a): a is string => typeof a === "string")
          .map((a) => a.trim())
          .filter((a) => a.length > 0)
      : [];
    const tags = Array.isArray(facet.tags)
      ? facet.tags
          .filter((t): t is string => typeof t === "string")
          .map((t) => t.trim())
          .filter((t) => t.length > 0)
      : [];

    sanitized.push({
      chapter,
      ...(startDate !== undefined ? { startDate } : {}),
      ...(endDate !== undefined ? { endDate } : {}),
      aliases,
      tags,
    });
  }

  return sanitized;
}

/**
 * Parses a JSON array of 1–8 clean short search terms from an LLM assistant
 * message, handling optional markdown code fences and deduplicating terms.
 */
function parseExtraTermsFromAssistantContent(
  content: string,
): readonly string[] | null {
  let text = content.trim();
  if (!text) return null;

  // Strip optional markdown code fences (```json ... ``` or ``` ... ```)
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch && fenceMatch[1]) {
    text = fenceMatch[1].trim();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Fallback: extract the first top-level JSON array substring if prose surrounded it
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

  if (!Array.isArray(parsed)) {
    return null;
  }

  const seen = new Set<string>();
  const terms: string[] = [];

  for (const item of parsed) {
    if (typeof item !== "string") continue;
    const cleaned = item.replace(/\s+/g, " ").trim();
    if (!cleaned || cleaned.length > MAX_TERM_LENGTH) continue;

    const dedupeKey = cleaned.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    terms.push(cleaned);

    if (terms.length >= MAX_TERMS) break;
  }

  return terms.length > 0 ? terms : null;
}

/**
 * Calls a strictly local / LAN OpenAI-compatible chat completions endpoint
 * (Ollama, LM Studio, llama.cpp) to propose 1–8 short search expansion terms
 * from the raw query and sanitized coarse facets.
 */
export async function rewriteQueryWithLocalLlm(
  rawQuery: string,
  approvedFacets: readonly CoarsePinFacet[],
  config: LocalLlmConfig,
  fetchImpl?: typeof fetch,
): Promise<LocalLlmRewriteResult> {
  if (!config.enabled) {
    return {
      usedLocalLlm: false,
      extraTerms: [],
      elapsedMs: 0,
    };
  }

  const urlCheck = isAllowedLocalLanUrl(config.baseUrl);
  if (!urlCheck.allowed) {
    return {
      usedLocalLlm: false,
      extraTerms: [],
      elapsedMs: 0,
      fallbackReason: urlCheck.reason ?? "Disallowed local LLM baseUrl",
    };
  }

  const trimmedQuery = rawQuery.trim();
  if (!trimmedQuery) {
    return {
      usedLocalLlm: false,
      extraTerms: [],
      elapsedMs: 0,
      fallbackReason: "Empty query",
    };
  }

  const resolvedFetch = fetchImpl ?? globalThis.fetch;
  if (typeof resolvedFetch !== "function") {
    return {
      usedLocalLlm: false,
      extraTerms: [],
      elapsedMs: 0,
      fallbackReason: "Fetch API is unavailable in this environment",
    };
  }

  const sanitizedFacets = sanitizeFacetsForLocalLlm(approvedFacets);
  const endpoint = `${config.baseUrl.trim().replace(/\/+$/, "")}/chat/completions`;
  const timeoutMs =
    typeof config.timeoutMs === "number" &&
    Number.isFinite(config.timeoutMs) &&
    config.timeoutMs > 0
      ? config.timeoutMs
      : DEFAULT_TIMEOUT_MS;

  const controller = new AbortController();
  const startedAt = performance.now();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (typeof config.apiKey === "string" && config.apiKey.trim().length > 0) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  const payload = {
    model: config.model,
    temperature: 0.2,
    max_tokens: 160,
    messages: [
      {
        role: "system",
        content:
          'You expand personal note search queries into 1 to 8 short, concrete search terms (synonyms, related phrases, or entity variants) using ONLY the provided coarse timeline facets. Respond ONLY with a JSON array of strings, e.g. ["term 1", "term 2"]. No prose.',
      },
      {
        role: "user",
        content: JSON.stringify({
          query: trimmedQuery,
          facets: sanitizedFacets,
        }),
      },
    ],
  };

  try {
    const response = await resolvedFetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
      redirect: "error",
      credentials: "omit",
    });

    const elapsedMs = Math.max(0, Math.round(performance.now() - startedAt));

    if (!response.ok) {
      return {
        usedLocalLlm: false,
        extraTerms: [],
        elapsedMs,
        fallbackReason: `Local LLM returned HTTP ${response.status}`,
      };
    }

    let responseJson: unknown;
    try {
      responseJson = await response.json();
    } catch {
      return {
        usedLocalLlm: false,
        extraTerms: [],
        elapsedMs,
        fallbackReason: "Local LLM returned invalid JSON response",
      };
    }

    const assistantContent = (
      responseJson as {
        choices?: Array<{ message?: { content?: unknown } }>;
      }
    )?.choices?.[0]?.message?.content;

    if (typeof assistantContent !== "string") {
      return {
        usedLocalLlm: false,
        extraTerms: [],
        elapsedMs,
        fallbackReason: "Local LLM response missing assistant message content",
      };
    }

    const extraTerms = parseExtraTermsFromAssistantContent(assistantContent);
    if (!extraTerms) {
      return {
        usedLocalLlm: false,
        extraTerms: [],
        elapsedMs,
        fallbackReason: "Local LLM did not return a valid JSON array of terms",
      };
    }

    return {
      usedLocalLlm: true,
      extraTerms,
      model: config.model,
      elapsedMs,
    };
  } catch (err) {
    const elapsedMs = Math.max(0, Math.round(performance.now() - startedAt));
    const isAbort =
      controller.signal.aborted ||
      (err instanceof Error && err.name === "AbortError");

    return {
      usedLocalLlm: false,
      extraTerms: [],
      elapsedMs,
      fallbackReason: isAbort
        ? `Local LLM request timed out after ${timeoutMs}ms`
        : err instanceof Error
          ? err.message
          : "Local LLM request failed",
    };
  } finally {
    clearTimeout(timer);
  }
}
