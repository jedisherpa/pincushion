import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  classifyChunkSensitivity,
  detectIngestFormat,
  normalizeTranscriptOrDoc,
  redactForCloud,
  scanAndChunkDocuments,
} from "./ingest-scanner.ts";
import {
  mergeCandidatePins,
  parseIngestStagingBundle,
  runIngestPipeline,
} from "./ingest-orchestrator.ts";
import {
  INGEST_BUNDLE_VERSION,
  type IngestPipelineConfig,
  type RawIngestFile,
  type StagedPinCandidate,
} from "./ingest-types.ts";

describe("ingest-scanner: format detection & normalization", () => {
  it("detects supported formats and rejects excluded paths & unsupported extensions", () => {
    assert.equal(detectIngestFormat("Journal/2021-08-14-austin.md"), "markdown");
    assert.equal(detectIngestFormat("notes/intro.MARKDOWN"), "markdown");
    assert.equal(detectIngestFormat("transcripts/call.txt"), "text");
    assert.equal(detectIngestFormat("meetings/sync.vtt"), "vtt");
    assert.equal(detectIngestFormat("meetings/captions.srt"), "srt");
    assert.equal(detectIngestFormat("exports/chat.json"), "json");

    assert.equal(detectIngestFormat(".obsidian/workspace.json"), null);
    assert.equal(detectIngestFormat("vault/.obsidian/plugins/a.json"), null);
    assert.equal(detectIngestFormat(".git/COMMIT_EDITMSG.txt"), null);
    assert.equal(detectIngestFormat("node_modules/pkg/README.md"), null);
    assert.equal(detectIngestFormat("photos/trip.png"), null);
    assert.equal(detectIngestFormat("docs/archive.pdf"), null);
  });

  it("normalizes WebVTT and SRT transcripts, stripping cues/timestamps and extracting speakers", () => {
    const vtt = [
      "WEBVTT",
      "Kind: captions",
      "",
      "00:00:01.000 --> 00:00:04.200",
      "<v Maya Lin>We moved to Austin in 2021-08-14.</v>",
      "",
      "00:00:05.000 --> 00:00:08.500",
      "Alex: Right, right near Zilker Park #austin",
    ].join("\n");

    const vttRes = normalizeTranscriptOrDoc("vtt", vtt);
    assert.ok(!vttRes.text.includes("-->"));
    assert.ok(!vttRes.text.includes("WEBVTT"));
    assert.ok(vttRes.text.includes("Maya Lin: We moved to Austin in 2021-08-14."));
    assert.ok(vttRes.text.includes("Alex: Right, right near Zilker Park #austin"));
    assert.deepEqual(vttRes.speakers, ["Maya Lin", "Alex"]);

    const srt = [
      "1",
      "00:01:02,000 --> 00:01:05,500",
      "<i>Sam:</i> Let's ship Interfractal by 2025-03.",
      "",
      "2",
      "00:01:06,000 --> 00:01:09,000",
      "Jordan: Agreed!",
    ].join("\n");

    const srtRes = normalizeTranscriptOrDoc("srt", srt);
    assert.ok(!srtRes.text.includes("-->"));
    assert.ok(!srtRes.text.match(/^\d+$/m));
    assert.ok(srtRes.text.includes("Sam: Let's ship Interfractal by 2025-03."));
    assert.deepEqual(srtRes.speakers, ["Sam", "Jordan"]);
  });

  it("normalizes JSON chat/transcript exports and markdown/text transcripts", () => {
    const jsonChat = JSON.stringify({
      messages: [
        { speaker: "Maya", text: "Remember our 2022-05 workshop in Seattle?" },
        { role: "Alex", content: "Yes! Great memories #seattle" },
      ],
    });
    const jsonRes = normalizeTranscriptOrDoc("json", jsonChat);
    assert.ok(jsonRes.text.includes("Maya: Remember our 2022-05 workshop in Seattle?"));
    assert.ok(jsonRes.text.includes("Alex: Yes! Great memories #seattle"));
    assert.deepEqual(jsonRes.speakers, ["Maya", "Alex"]);

    const md = [
      "---",
      "title: Austin Retro",
      "date: 2021-09-01",
      "tags: [austin, move]",
      "---",
      "# Austin Move",
      "Maya: Packing boxes in August 2021.",
    ].join("\n");
    const mdRes = normalizeTranscriptOrDoc("markdown", md);
    assert.deepEqual(mdRes.speakers, ["Maya"]);

    const txt = "Chris: Quick check-in on 2023-04-10.\nDana: Sounds good.";
    const txtRes = normalizeTranscriptOrDoc("text", txt);
    assert.deepEqual(txtRes.speakers, ["Chris", "Dana"]);
  });

  it("splits large documents into overlapping chunks and extracts dates & tags", () => {
    const para = "Paragraph discussing 2022-06-15 Austin studio #music. ".repeat(12);
    const bigDoc = [para, para, para, para].join("\n\n");
    const chunks = scanAndChunkDocuments(
      [{ path: "notes/2022-06-15-studio.md", content: bigDoc }],
      600,
    );
    assert.ok(chunks.length >= 2, `expected multiple chunks, got ${chunks.length}`);
    assert.ok(chunks[0].detectedDates.includes("2022-06-15"));
    assert.ok(chunks[0].detectedTags.includes("music"));
    assert.equal(chunks[0].totalChunks, chunks.length);
  });

  it("preserves VTT/SRT cue dialogue starting with Note/Style/Region or pure numbers while stripping headers & cue indices", () => {
    const vtt = [
      "WEBVTT",
      "",
      "NOTE This file header comment must be stripped",
      "still part of header comment",
      "",
      "00:00:01.000 --> 00:00:04.000",
      "Note that we moved to Austin in 2021.",
      "Style matters in architectural notes.",
      "",
      "2",
      "00:00:05.000 --> 00:00:08.000",
      "42",
    ].join("\n");

    const res = normalizeTranscriptOrDoc("vtt", vtt);
    assert.ok(!res.text.includes("header comment"));
    assert.ok(res.text.includes("Note that we moved to Austin in 2021."));
    assert.ok(res.text.includes("Style matters in architectural notes."));
    assert.ok(res.text.includes("42"));
    assert.ok(!/^2$/m.test(res.text));
  });
});

describe("ingest-scanner: PII / secret / custody classifier & cloud redaction", () => {
  it("hard-flags SSN, private keys, seed phrases, and payment cards as vault-only-never-prompt", () => {
    const ssn = classifyChunkSensitivity("My SSN is 123-45-6789 for onboarding.", "notes/hr.txt");
    assert.equal(ssn.localOnly, true);
    assert.equal(ssn.suggestedSensitivity, "vault-only-never-prompt");

    const privKey = classifyChunkSensitivity(
      "-----BEGIN OPENSSH PRIVATE KEY-----\nabc123\n-----END OPENSSH PRIVATE KEY-----",
      "keys/ssh.txt",
    );
    assert.equal(privKey.localOnly, true);
    assert.equal(privKey.suggestedSensitivity, "vault-only-never-prompt");

    const seed = classifyChunkSensitivity(
      "Hardware wallet seed phrase: alpha bravo charlie delta...",
      "crypto/backup.md",
    );
    assert.equal(seed.localOnly, true);
    assert.equal(seed.suggestedSensitivity, "vault-only-never-prompt");
  });

  it("flags medical and legal markers as explicit-approve with localOnly: true", () => {
    const med = classifyChunkSensitivity(
      "Doctor updated my medical diagnosis and prescription dosage on 2024-02-10.",
      "health/visit.md",
    );
    assert.equal(med.localOnly, true);
    assert.equal(med.suggestedSensitivity, "explicit-approve");

    const legal = classifyChunkSensitivity(
      "Reviewed the NDA and settlement agreement with our attorney.",
      "work/legal-review.md",
    );
    assert.equal(legal.localOnly, true);
    assert.equal(legal.suggestedSensitivity, "explicit-approve");
  });

  it("keeps ordinary timeline notes as core-timeline and localOnly: false", () => {
    const normal = classifyChunkSensitivity(
      "Moved to Austin in August 2021 with Maya. Explored Lady Bird Lake #austin.",
      "journal/2021-08-14-austin.md",
    );
    assert.equal(normal.localOnly, false);
    assert.equal(normal.suggestedSensitivity, "core-timeline");
  });

  it("redacts emails, phone numbers, SSNs, long IDs, and private keys for remote egress", () => {
    const raw = [
      "Contact maya@example.com or 512-555-0199.",
      "SSN 123-45-6789 and account 987654321012.",
      "-----BEGIN RSA PRIVATE KEY-----\nSECRETKEYDATA\n-----END RSA PRIVATE KEY-----",
    ].join("\n");
    const redacted = redactForCloud(raw);
    assert.ok(!redacted.includes("maya@example.com"));
    assert.ok(!redacted.includes("512-555-0199"));
    assert.ok(!redacted.includes("123-45-6789"));
    assert.ok(!redacted.includes("987654321012"));
    assert.ok(!redacted.includes("SECRETKEYDATA"));
    assert.ok(redacted.includes("[REDACTED_EMAIL]"));
    assert.ok(redacted.includes("[REDACTED_PHONE]"));
    assert.ok(redacted.includes("[REDACTED_SSN]"));
    assert.ok(redacted.includes("[REDACTED_ID]"));
    assert.ok(redacted.includes("[REDACTED_PRIVATE_KEY]"));
  });

  it("redacts OS user-home paths, Amex 4-6-5 cards, and API token prefixes and flags tokens vault-only", () => {
    const tokenText = "Leaked key sk-proj-abcdefghijklmnopqrstuvwxyz123456 in /Users/alice/Vault/note.md";
    const sens = classifyChunkSensitivity(tokenText, "/Users/alice/Vault/note.md");
    assert.equal(sens.localOnly, true);
    assert.equal(sens.suggestedSensitivity, "vault-only-never-prompt");

    const raw = [
      "Mac path: /Users/alice/Documents/Obsidian/journal.md",
      "Linux path: /home/bob/notes/sync.txt",
      "Windows path: C:\\Users\\Charlie\\Desktop\\notes.md",
      "Amex: 3782-822463-10005",
      "Token: ghp_1234567890abcdefghijklmnop",
    ].join("\n");
    const redacted = redactForCloud(raw);
    assert.ok(!redacted.includes("alice"));
    assert.ok(!redacted.includes("bob"));
    assert.ok(!redacted.includes("Charlie"));
    assert.ok(!redacted.includes("3782-822463-10005"));
    assert.ok(!redacted.includes("ghp_1234567890abcdefghijklmnop"));
    assert.ok(redacted.includes("/Users/[REDACTED_USER]/Documents/Obsidian/journal.md"));
    assert.ok(redacted.includes("/home/[REDACTED_USER]/notes/sync.txt"));
    assert.ok(redacted.includes("C:\\Users\\[REDACTED_USER]\\Desktop\\notes.md"));
    assert.ok(redacted.includes("[REDACTED_CARD]"));
    assert.ok(redacted.includes("[REDACTED_TOKEN]"));
  });
});

describe("ingest-orchestrator: Adversarial Remote Clef Egress, Local LAN LLM & Merging", () => {
  it("NEVER leaks vault-only bytes to remote Clef while preserving the vault-only candidate locally", async () => {
    const SECRET_SSN = "987-65-4321";
    const SECRET_COMBO = "SAFE-COMBO-77-42-19";
    const files: RawIngestFile[] = [
      {
        path: "transcripts/2021-08-austin.vtt",
        content: [
          "WEBVTT",
          "",
          "00:00:01.000 --> 00:00:05.000",
          "<v Maya>We moved to Austin in 2021-08-14! Email me at maya@austin.org or 512-555-0142 #austin</v>",
        ].join("\n"),
      },
      {
        path: "vault-only/private-safe.txt",
        content: `Home safe combination: ${SECRET_COMBO}. Owner SSN: ${SECRET_SSN}.`,
      },
    ];

    const capturedClefBodies: string[] = [];
    const capturedClefInits: RequestInit[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      assert.equal(url, "https://clef.example.com/v1/chat/completions");
      capturedClefBodies.push(String(init?.body ?? ""));
      capturedClefInits.push(init ?? {});

      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify([
                  {
                    chapter: "Austin Move",
                    startDate: "2021-08-14",
                    endDate: "2021-08-14",
                    aliases: ["Maya"],
                    tags: ["austin"],
                    anchorNote: "Relocated to Austin in August 2021.",
                    suggestedSensitivity: "core-timeline",
                    sourcePaths: ["transcripts/2021-08-austin.vtt"],
                    evidenceSnippet: "We moved to Austin in 2021-08-14!",
                    confidence: 0.91,
                  },
                ]),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const config: IngestPipelineConfig = {
      localLlm: {
        enabled: false,
        baseUrl: "http://localhost:11434/v1",
        model: "llama3.2:3b",
      },
      clef: {
        enabled: true,
        endpoint: "https://clef.example.com/v1/chat/completions",
        apiKey: "test-clef-key",
        model: "clef-synth",
        allowRemoteEndpoint: true,
      },
    };

    const bundle = await runIngestPipeline(files, config, {
      fetchImpl: mockFetch,
    });

    assert.equal(bundle.stats.clefUsed, true);
    assert.equal(bundle.stats.chunksBlockedFromRemote, 1);
    assert.equal(capturedClefBodies.length, 1);

    // Verify fetch security flags
    assert.equal(capturedClefInits[0].redirect, "error");
    assert.equal(capturedClefInits[0].credentials, "omit");

    // ADVERSARIAL ASSERTION: ZERO bytes from vault-only file reached remote Clef!
    const sentPayload = capturedClefBodies[0];
    assert.ok(!sentPayload.includes(SECRET_SSN), "SSN leaked to remote Clef!");
    assert.ok(!sentPayload.includes(SECRET_COMBO), "Safe combo leaked to remote Clef!");
    assert.ok(!sentPayload.includes("private-safe.txt"), "Vault-only path leaked to remote Clef!");
    // Also verify PII redaction on the Austin transcript candidate
    assert.ok(!sentPayload.includes("maya@austin.org"), "Email was not redacted!");
    assert.ok(!sentPayload.includes("512-555-0142"), "Phone was not redacted!");

    // Final merged bundle STILL contains BOTH the synthesized Austin candidate AND the untouched vault-only candidate
    const austin = bundle.candidates.find((c) => c.chapter === "Austin Move");
    const vaultPin = bundle.candidates.find((c) =>
      c.sourcePaths.includes("vault-only/private-safe.txt"),
    );

    assert.ok(austin, "Austin Move candidate should exist");
    assert.equal(austin.extractedBy, "clef-synthesizer");
    assert.equal(austin.localOnly, false);

    assert.ok(vaultPin, "Vault-only candidate must remain in final merged bundle");
    assert.equal(vaultPin.localOnly, true);
    assert.equal(vaultPin.suggestedSensitivity, "vault-only-never-prompt");
  });

  it("blocks remote Clef endpoint when allowRemoteEndpoint is false", async () => {
    let fetchCalled = false;
    const mockFetch: typeof fetch = async () => {
      fetchCalled = true;
      return new Response("{}", { status: 200 });
    };

    const bundle = await runIngestPipeline(
      [{ path: "notes/austin.md", content: "# Austin\nMoved in 2021-08." }],
      {
        localLlm: {
          enabled: false,
          baseUrl: "http://localhost:11434/v1",
          model: "llama3.2:3b",
        },
        clef: {
          enabled: true,
          endpoint: "https://clef.example.com/v1/chat/completions",
          apiKey: "test-key",
          model: "clef-synth",
          allowRemoteEndpoint: false,
        },
      },
      { fetchImpl: mockFetch },
    );

    assert.equal(fetchCalled, false);
    assert.equal(bundle.stats.clefUsed, false);
    assert.ok(bundle.stats.clefFallbackReason?.includes("allowRemoteEndpoint"));
  });

  it("extracts with Local LAN LLM using redirect:error & credentials:omit, and falls back gracefully when offline", async () => {
    const seenInits: RequestInit[] = [];
    const mockLocalFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      assert.equal(url, "http://localhost:11434/v1/chat/completions");
      seenInits.push(init ?? {});
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify([
                  {
                    chapter: "Interfractal Build",
                    startDate: "2025-01",
                    endDate: "2025-06",
                    aliases: ["Prism Desk"],
                    tags: ["interfractal"],
                    anchorNote: "Built Mnemonic Pincushion local-first search.",
                    suggestedSensitivity: "core-timeline",
                    evidenceSnippet: "Working on Interfractal in early 2025.",
                  },
                ]),
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const files: RawIngestFile[] = [
      {
        path: "projects/2025-interfractal.md",
        content: "# Interfractal\nWorking on Interfractal in 2025-01 through 2025-06.",
      },
    ];

    const onlineBundle = await runIngestPipeline(
      files,
      {
        localLlm: {
          enabled: true,
          baseUrl: "http://localhost:11434/v1",
          model: "llama3.2:3b",
        },
        clef: {
          enabled: false,
          endpoint: "http://localhost:3100/v1/chat/completions",
          apiKey: "",
          model: "clef-synth",
        },
      },
      { fetchImpl: mockLocalFetch },
    );

    assert.equal(seenInits.length, 1);
    assert.equal(seenInits[0].redirect, "error");
    assert.equal(seenInits[0].credentials, "omit");
    assert.equal(onlineBundle.stats.localLlmChunksProcessed, 1);
    assert.equal(onlineBundle.candidates[0].extractedBy, "local-llm");
    assert.equal(onlineBundle.candidates[0].chapter, "Interfractal Build");

    // Offline fallback test
    const offlineFetch: typeof fetch = async () => {
      throw new Error("ECONNREFUSED");
    };
    const offlineBundle = await runIngestPipeline(
      files,
      {
        localLlm: {
          enabled: true,
          baseUrl: "http://localhost:11434/v1",
          model: "llama3.2:3b",
        },
        clef: {
          enabled: false,
          endpoint: "http://localhost:3100/v1/chat/completions",
          apiKey: "",
          model: "clef-synth",
        },
      },
      { fetchImpl: offlineFetch },
    );

    assert.equal(offlineBundle.stats.localLlmChunksProcessed, 0);
    assert.equal(offlineBundle.candidates.length, 1);
    assert.equal(offlineBundle.candidates[0].extractedBy, "deterministic");
  });

  it("mergeCandidatePins never downgrades sensitivity and merges aliases, tags, and date spans", () => {
    const a: StagedPinCandidate = {
      candidateId: "c1",
      chapter: "Home Vault",
      startDate: "2022-03-01",
      endDate: "2022-05-01",
      aliases: ["M"],
      tags: ["vault"],
      anchorNote: "Vault pin note",
      suggestedSensitivity: "vault-only-never-prompt",
      confidence: 0.7,
      sourcePaths: ["vault/safe.txt"],
      evidenceSnippet: "Safe snippet",
      extractedBy: "deterministic",
      localOnly: true,
      status: "pending",
    };

    const b: StagedPinCandidate = {
      candidateId: "c2",
      chapter: "home vault!",
      startDate: "2021-01-01",
      endDate: "2023-12-31",
      aliases: ["Maya"],
      tags: ["personal"],
      anchorNote: "More detailed note from Clef",
      suggestedSensitivity: "core-timeline",
      confidence: 0.9,
      sourcePaths: ["notes/home.md"],
      evidenceSnippet: "Home snippet",
      extractedBy: "clef-synthesizer",
      localOnly: false,
      status: "pending",
    };

    const merged = mergeCandidatePins([a, b]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].suggestedSensitivity, "vault-only-never-prompt");
    assert.equal(merged[0].localOnly, true);
    assert.equal(merged[0].startDate, "2021-01-01");
    assert.equal(merged[0].endDate, "2023-12-31");
    assert.deepEqual(merged[0].aliases, ["M", "Maya"]);
    assert.deepEqual(merged[0].tags, ["vault", "personal"]);
    assert.deepEqual(merged[0].sourcePaths, ["vault/safe.txt", "notes/home.md"]);
  });

  it("parseIngestStagingBundle roundtrips valid bundles and rejects malformed payloads", async () => {
    const bundle = await runIngestPipeline(
      [{ path: "journal/2021-08-14-austin.md", content: "# Austin Move\nMoved on 2021-08-14 #austin" }],
      {
        localLlm: {
          enabled: false,
          baseUrl: "http://localhost:11434/v1",
          model: "llama3.2:3b",
        },
        clef: {
          enabled: false,
          endpoint: "http://localhost:3100/v1/chat/completions",
          apiKey: "",
          model: "clef-synth",
        },
      },
    );

    const serialized = JSON.stringify(bundle);
    const parsed = parseIngestStagingBundle(serialized);
    assert.ok(parsed !== null);
    assert.equal(parsed.version, INGEST_BUNDLE_VERSION);
    assert.equal(parsed.candidates.length, bundle.candidates.length);
    assert.equal(parsed.candidates[0].chapter, bundle.candidates[0].chapter);

    // Invalid cases
    assert.equal(parseIngestStagingBundle("not json"), null);
    assert.equal(parseIngestStagingBundle(JSON.stringify({ version: "wrong" })), null);
    assert.equal(
      parseIngestStagingBundle(
        JSON.stringify({ ...bundle, candidates: [{ chapter: "missing fields" }] }),
      ),
      null,
    );
  });

  it("redacts home sourcePaths sent to remote Clef, blocks IPv6 ::/fe80::10/multicast, and aborts in-flight runs via signal", async () => {
    // 1. IPv6 :: / fe81::1 / ff02::1 blocked even with allowRemoteEndpoint: true
    for (const badUrl of [
      "https://[::]/v1/chat/completions",
      "https://[fe81::1]/v1/chat/completions",
      "https://[ff02::1]/v1/chat/completions",
    ]) {
      let called = false;
      const b = await runIngestPipeline(
        [{ path: "notes/a.md", content: "# A\nMoved 2021-01-01" }],
        {
          localLlm: { enabled: false, baseUrl: "http://localhost:11434/v1", model: "llama3.2" },
          clef: { enabled: true, endpoint: badUrl, apiKey: "", model: "clef", allowRemoteEndpoint: true },
        },
        {
          fetchImpl: async () => {
            called = true;
            return new Response("{}", { status: 200 });
          },
        },
      );
      assert.equal(called, false, `Expected ${badUrl} to be rejected before fetch`);
      assert.equal(b.stats.clefUsed, false);
    }

    // 2. Redacted sourcePaths sent to remote Clef preserve sensitivity floor
    let sentBody = "";
    const pathBundle = await runIngestPipeline(
      [{ path: "/Users/paul/Obsidian/2021-austin.md", content: "# Austin\nMoved in 2021-06." }],
      {
        localLlm: { enabled: false, baseUrl: "http://localhost:11434/v1", model: "llama3.2" },
        clef: {
          enabled: true,
          endpoint: "https://clef.example.com/v1/chat/completions",
          apiKey: "",
          model: "clef-synth",
          allowRemoteEndpoint: true,
        },
      },
      {
        fetchImpl: async (_input, init) => {
          sentBody = String(init?.body ?? "");
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify([
                      {
                        chapter: "Austin",
                        startDate: "2021-06",
                        aliases: [],
                        tags: [],
                        anchorNote: "Moved in June 2021.",
                        suggestedSensitivity: "core-timeline",
                        sourcePaths: ["/Users/[REDACTED_USER]/Obsidian/2021-austin.md"],
                        evidenceSnippet: "Moved in 2021-06.",
                      },
                    ]),
                  },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        },
      },
    );
    assert.ok(!sentBody.includes("/Users/paul/"), "Username leaked in sourcePaths!");
    assert.ok(sentBody.includes("/Users/[REDACTED_USER]/"));
    assert.equal(pathBundle.stats.clefUsed, true);

    // 3. AbortController cancels in-flight Local LAN LLM pipeline immediately
    const abortCtrl = new AbortController();
    let fetchAborted = false;
    const slowFetch: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          fetchAborted = true;
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
        setTimeout(() => abortCtrl.abort(), 15);
      });

    await assert.rejects(
      () =>
        runIngestPipeline(
          [{ path: "notes/a.md", content: "# Note\nContent 2024-01-01" }],
          {
            localLlm: { enabled: true, baseUrl: "http://localhost:11434/v1", model: "llama3.2", timeoutMs: 5000 },
            clef: { enabled: false, endpoint: "http://localhost:3100/v1/chat/completions", apiKey: "", model: "clef" },
          },
          { fetchImpl: slowFetch, signal: abortCtrl.signal },
        ),
      (err: unknown) => err instanceof Error && err.name === "AbortError",
    );
    assert.equal(fetchAborted, true);
  });
});
