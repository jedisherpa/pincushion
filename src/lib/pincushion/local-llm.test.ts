import test from "node:test";
import assert from "node:assert/strict";
import {
  isAllowedLocalLanUrl,
  rewriteQueryWithLocalLlm,
} from "./local-llm.ts";
import type { CoarsePinFacet, LocalLlmConfig, MemoryPin } from "./types.ts";

test("isAllowedLocalLanUrl allows loopback, RFC1918, mDNS .local, and IPv6 ULA endpoints", () => {
  const allowedUrls = [
    "http://localhost:11434/v1",
    "http://127.0.0.1:1234/v1",
    "http://127.42.0.1:8080/v1",
    "http://[::1]:11434/v1",
    "http://192.168.1.50:11434/v1",
    "http://10.0.0.42:8000/v1",
    "http://172.16.5.10:11434/v1",
    "http://172.31.255.254:11434/v1",
    "http://mac-studio.local:11434/v1",
    "https://ollama.local/v1",
    "http://[fd12:3456:789a::1]:11434/v1",
    "http://[fc00::1]:11434/v1",
  ];

  for (const url of allowedUrls) {
    const result = isAllowedLocalLanUrl(url);
    assert.equal(
      result.allowed,
      true,
      `Expected URL to be allowed: ${url} (reason: ${result.reason ?? "none"})`,
    );
  }
});

test("isAllowedLocalLanUrl rejects public domains, cloud metadata, 0.0.0.0, non-RFC1918, credentials, non-http, and IPv4-mapped IPv6", () => {
  const rejectedUrls = [
    "https://api.openai.com/v1",
    "https://api.anthropic.com/v1",
    "https://example.com/v1",
    "http://169.254.169.254/latest",
    "http://172.32.0.1:11434/v1",
    "http://172.15.255.255:11434/v1",
    "http://0.0.0.0:11434/v1",
    "file:///etc/passwd",
    "http://user:pass@localhost:11434/v1",
    "http://token@127.0.0.1:11434/v1",
    "http://[::ffff:8.8.8.8]:11434/v1",
    "http://[::ffff:127.0.0.1]:11434/v1",
    "http://api.openai.com.local:11434/v1",
    "http://localhost.evil.com:11434/v1",
    "not-a-valid-url",
    "",
  ];

  for (const url of rejectedUrls) {
    const result = isAllowedLocalLanUrl(url);
    assert.equal(
      result.allowed,
      false,
      `Expected URL to be rejected: ${url}`,
    );
    assert.ok(
      typeof result.reason === "string" && result.reason.length > 0,
      `Expected rejection reason for: ${url}`,
    );
  }
});

test("rewriteQueryWithLocalLlm returns immediately when disabled without calling fetch", async () => {
  let fetchCalled = false;
  const mockFetch: typeof fetch = async () => {
    fetchCalled = true;
    throw new Error("should not be called");
  };

  const config: LocalLlmConfig = {
    enabled: false,
    baseUrl: "http://localhost:11434/v1",
    model: "llama3.2",
  };

  const res = await rewriteQueryWithLocalLlm("austin lease", [], config, mockFetch);
  assert.equal(fetchCalled, false);
  assert.equal(res.usedLocalLlm, false);
  assert.deepEqual(res.extraTerms, []);
  assert.equal(res.elapsedMs, 0);
});

test("rewriteQueryWithLocalLlm NEVER calls fetch for a public URL", async () => {
  let fetchCalled = false;
  const mockFetch: typeof fetch = async () => {
    fetchCalled = true;
    throw new Error("should not be called");
  };

  const config: LocalLlmConfig = {
    enabled: true,
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
  };

  const res = await rewriteQueryWithLocalLlm("austin lease", [], config, mockFetch);
  assert.equal(fetchCalled, false);
  assert.equal(res.usedLocalLlm, false);
  assert.deepEqual(res.extraTerms, []);
  assert.ok(res.fallbackReason && res.fallbackReason.length > 0);
});

test("rewriteQueryWithLocalLlm strips anchorNote and vault-only-never-prompt fail-closed and parses clean JSON array", async () => {
  let capturedUrl = "";
  let capturedBody = "";

  const mockFetch: typeof fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedBody = String(init?.body ?? "");
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify([
                "South Congress",
                "moving truck",
                "south congress", // duplicate case-insensitive
                "relocation",
              ]),
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  // Intentionally smuggle full MemoryPin objects (with anchorNote & vault-only-never-prompt)
  const smuggledFacets: unknown[] = [
    {
      id: "pin-core",
      pinId: "pin-core",
      chapter: "Austin Move",
      startDate: "2021-07-01",
      endDate: "2021-10-31",
      aliases: ["ATX", "South Congress"],
      tags: ["relocation", "housing"],
      anchorNote: "TOP_SECRET_ANCHOR_PROSE_MUST_NOT_LEAK",
      sensitivity: "core-timeline",
      updatedAt: "2025-01-01T00:00:00Z",
    },
    {
      id: "pin-vault",
      pinId: "pin-vault",
      chapter: "Private Medical Chapter",
      startDate: "2022-01-01",
      endDate: "2022-02-01",
      aliases: ["Dr. Secret"],
      tags: ["health"],
      anchorNote: "VAULT_ONLY_PRIVATE_DIAGNOSIS",
      sensitivity: "vault-only-never-prompt",
      updatedAt: "2025-01-01T00:00:00Z",
    } satisfies MemoryPin & { pinId: string },
    {
      pinId: "pin-explicit",
      chapter: "Interfractal Build",
      aliases: ["Prism Desk"],
      tags: ["crypto"],
      sensitivity: "explicit-approve",
    } satisfies CoarsePinFacet,
  ];

  const config: LocalLlmConfig = {
    enabled: true,
    baseUrl: "http://192.168.1.50:11434/v1/",
    model: "qwen2.5:7b",
  };

  const res = await rewriteQueryWithLocalLlm(
    "austin apartment",
    smuggledFacets as readonly CoarsePinFacet[],
    config,
    mockFetch,
  );

  assert.equal(capturedUrl, "http://192.168.1.50:11434/v1/chat/completions");
  assert.equal(capturedBody.includes("TOP_SECRET_ANCHOR_PROSE_MUST_NOT_LEAK"), false);
  assert.equal(capturedBody.includes("anchorNote"), false);
  assert.equal(capturedBody.includes("vault-only-never-prompt"), false);
  assert.equal(capturedBody.includes("Private Medical Chapter"), false);
  assert.equal(capturedBody.includes("VAULT_ONLY_PRIVATE_DIAGNOSIS"), false);
  assert.equal(capturedBody.includes("Dr. Secret"), false);

  // Coarse approved facets MUST be present
  assert.equal(capturedBody.includes("Austin Move"), true);
  assert.equal(capturedBody.includes("South Congress"), true);
  assert.equal(capturedBody.includes("Interfractal Build"), true);

  assert.equal(res.usedLocalLlm, true);
  assert.equal(res.model, "qwen2.5:7b");
  assert.deepEqual(res.extraTerms, [
    "South Congress",
    "moving truck",
    "relocation",
  ]);
});

test("rewriteQueryWithLocalLlm parses fenced JSON array and caps at 8 terms", async () => {
  const mockFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content:
                'Here are the terms:\n```json\n["t1","t2","t3","t4","t5","t6","t7","t8","t9","t10"]\n```',
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );

  const config: LocalLlmConfig = {
    enabled: true,
    baseUrl: "http://localhost:11434/v1",
    model: "llama3.2",
  };

  const res = await rewriteQueryWithLocalLlm("test query", [], config, mockFetch);
  assert.equal(res.usedLocalLlm, true);
  assert.equal(res.extraTerms.length, 8);
  assert.deepEqual(res.extraTerms, [
    "t1",
    "t2",
    "t3",
    "t4",
    "t5",
    "t6",
    "t7",
    "t8",
  ]);
});

test("rewriteQueryWithLocalLlm gracefully falls back on timeout, HTTP error, and invalid JSON", async () => {
  // 1. Timeout via AbortController
  const slowFetch: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        const err = new Error("The operation was aborted.");
        err.name = "AbortError";
        reject(err);
      });
    });

  const timeoutRes = await rewriteQueryWithLocalLlm(
    "slow query",
    [],
    {
      enabled: true,
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "llama3.2",
      timeoutMs: 25,
    },
    slowFetch,
  );
  assert.equal(timeoutRes.usedLocalLlm, false);
  assert.deepEqual(timeoutRes.extraTerms, []);
  assert.match(timeoutRes.fallbackReason ?? "", /timed out/i);

  // 2. Non-2xx HTTP status
  const errorFetch: typeof fetch = async () =>
    new Response("Internal Server Error", { status: 500 });

  const httpRes = await rewriteQueryWithLocalLlm(
    "error query",
    [],
    {
      enabled: true,
      baseUrl: "http://localhost:11434/v1",
      model: "llama3.2",
    },
    errorFetch,
  );
  assert.equal(httpRes.usedLocalLlm, false);
  assert.deepEqual(httpRes.extraTerms, []);
  assert.match(httpRes.fallbackReason ?? "", /500/);

  // 3. Invalid JSON assistant output
  const badJsonFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content: "Sorry, I cannot output JSON." } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );

  const badJsonRes = await rewriteQueryWithLocalLlm(
    "bad json query",
    [],
    {
      enabled: true,
      baseUrl: "http://mac-studio.local:11434/v1",
      model: "llama3.2",
    },
    badJsonFetch,
  );
  assert.equal(badJsonRes.usedLocalLlm, false);
  assert.deepEqual(badJsonRes.extraTerms, []);
  assert.ok(badJsonRes.fallbackReason && badJsonRes.fallbackReason.length > 0);
});

test("rewriteQueryWithLocalLlm enforces redirect:error, credentials:omit, and rejects trailing-dot/hex public IPs", async () => {
  assert.equal(isAllowedLocalLanUrl("http://localhost.:11434/v1").allowed, false);
  assert.equal(isAllowedLocalLanUrl("http://0x08080808:11434/v1").allowed, false);

  let capturedInit: RequestInit | undefined;
  const mockFetch: typeof fetch = async (_input, init) => {
    capturedInit = init;
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '["austin"]' } }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  const res = await rewriteQueryWithLocalLlm(
    "test",
    [],
    { enabled: true, baseUrl: "http://127.0.0.1:11434/v1", model: "llama3.2" },
    mockFetch,
  );
  assert.equal(res.usedLocalLlm, true);
  assert.equal(capturedInit?.redirect, "error");
  assert.equal(capturedInit?.credentials, "omit");
});
