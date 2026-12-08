import test from "node:test";
import assert from "node:assert/strict";
import {
  generateChartKeypair,
} from "../vault/hollow-center-vault.ts";
import {
  MvmkSession,
  exportPinsToMarkdown,
  sealMvmkToHollowVault,
  unsealMvmkFromHollowVault,
} from "./pin-crypto.ts";
import { InMemoryPinStore } from "./pin-storage.ts";
import {
  ObsidianReadOnlyIndex,
  parseObsidianMarkdown,
} from "./obsidian-index.ts";
import {
  detectPersonalCue,
  expandQueryFromPins,
  extractCoarseFacets,
} from "./query-planner.ts";
import {
  createSampleMemoryPins,
  createSampleObsidianNotes,
} from "./sample-data.ts";
import type { MemoryPin } from "./types.ts";

test("Layer 1 per-pin AES-256-GCM encrypt/decrypt, AAD delimiter separation, dropRawKey, and zeroize", async () => {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const session = await MvmkSession.fromRawKey(raw);
  // Zeroing caller buffer must not corrupt session
  raw.fill(0);
  assert.equal(session.isLocked(), false);

  await assert.rejects(() => MvmkSession.fromRawKey(new Uint8Array(16)));

  const pins = createSampleMemoryPins();
  const pin = pins[0]!;
  const rec = await session.encryptPin("vault-alpha", pin);

  // Ciphertext must not contain plaintext chapter or anchorNote
  assert.equal(rec.ciphertextB64.includes(pin.chapter), false);
  assert.equal(rec.ciphertextB64.includes(pin.anchorNote.slice(0, 12)), false);

  const decrypted = await session.decryptPin(rec);
  assert.deepEqual(decrypted, pin);

  // AAD delimiter injection: ("a|b", "c") vs ("a", "b|c") MUST NOT share AAD
  const pinC: MemoryPin = { ...pin, id: "c" };
  const recDelim = await session.encryptPin("a|b", pinC);
  await assert.rejects(() =>
    session.decryptPin({ ...recDelim, memoryVaultId: "a", pinId: "b|c" }),
  );

  // Wrong key must reject
  const otherSession = await MvmkSession.createFresh();
  await assert.rejects(() => otherSession.decryptPin(rec));
  otherSession.zeroize();

  // Bad nonce length & wrong schemaVersion must reject
  await assert.rejects(() => session.decryptPin({ ...rec, nonceB64: "AAAA" }));
  await assert.rejects(() =>
    session.decryptPin({ ...rec, schemaVersion: "wrong-v0" as typeof rec.schemaVersion }),
  );

  // dropRawKey keeps AES-GCM working while barring raw key export
  session.dropRawKey();
  assert.equal(session.isLocked(), false);
  assert.throws(() => session.exportRawBytesCopy());
  assert.deepEqual(await session.decryptPin(rec), pin);

  // Zeroize locks session completely
  session.zeroize();
  assert.equal(session.isLocked(), true);
  await assert.rejects(() => session.decryptPin(rec));
});

test("Layer 2 Hollow Center 3-of-4 PQ roundtrip seals, recovers MVMK, and rejects 2-of-4 quorum", async () => {
  const charts = await Promise.all([1, 2, 3, 4].map((i) => generateChartKeypair(i, `Chart ${i}`)));
  const session = await MvmkSession.createFresh();
  const pin = createSampleMemoryPins()[0]!;
  const encryptedPin = await session.encryptPin("vault-pq", pin);

  const hollowEnvelope = await sealMvmkToHollowVault(
    session,
    charts.map((c) => c.public),
    charts,
    { dropRawKeyAfterSeal: true },
  );
  assert.throws(() => session.exportRawBytesCopy());

  // Wipe daily session completely
  session.zeroize();
  assert.equal(session.isLocked(), true);

  // Below-threshold 2-of-4 MUST reject
  await assert.rejects(() =>
    unsealMvmkFromHollowVault(hollowEnvelope, [charts[0]!, charts[1]!]),
  );

  // Recover MVMK from any 3 of 4 charts
  const recoveredSession = await unsealMvmkFromHollowVault(hollowEnvelope, [
    charts[0]!,
    charts[2]!,
    charts[3]!,
  ]);

  const decrypted = await recoveredSession.decryptPin(encryptedPin);
  assert.deepEqual(decrypted, pin);
  recoveredSession.zeroize();
});

test("InMemoryPinStore stores encrypted records and exportPinsToMarkdown renders clean Markdown", async () => {
  const store = new InMemoryPinStore();
  const session = await MvmkSession.createFresh();
  const pins = createSampleMemoryPins();

  for (const pin of pins) {
    const rec = await session.encryptPin("v1", pin);
    await store.putRecord(rec);
  }

  assert.equal((await store.getAllRecords("v1")).length, pins.length);
  await store.deleteRecord("v1", pins[0]!.id);
  assert.equal((await store.getAllRecords("v1")).length, pins.length - 1);

  const md = exportPinsToMarkdown(pins);
  assert.ok(md.includes(pins[0]!.chapter));
  session.zeroize();
});

test("DEC-GATE-01 adversarial privacy: default-OFF, fail-closed allowlist, zero anchorNote leakage, vault-only immune to approvedExplicitPinIds", () => {
  const pins = createSampleMemoryPins();
  const vaultOnlyPin = pins.find((p) => p.sensitivity === "vault-only-never-prompt")!;
  const explicitPin = pins.find((p) => p.sensitivity === "explicit-approve")!;

  // 1. Default-OFF
  const offPlan = expandQueryFromPins("when I moved to Austin", pins, {
    allowPincushion: false,
  });
  assert.equal(offPlan.usedPincushion, false);
  assert.equal(offPlan.chips.length, 0);
  assert.equal(offPlan.expandedTerms.length, 0);
  assert.equal(offPlan.personalCueDetected, true);

  // 2. Corrupted/unknown sensitivity fails CLOSED
  const corruptedPin = {
    ...pins[0]!,
    id: "corrupted-pin",
    sensitivity: "unknown-class" as MemoryPin["sensitivity"],
  };
  const facets = extractCoarseFacets([...pins, corruptedPin]);
  assert.equal(facets.some((f) => f.pinId === vaultOnlyPin.id), false);
  assert.equal(facets.some((f) => f.pinId === "corrupted-pin"), false);
  for (const f of facets) {
    assert.equal("anchorNote" in f, false);
  }

  // 3. Even passing vault-only ID inside approvedExplicitPinIds NEVER leaks it
  const vaultOnlyQuery = `${vaultOnlyPin.chapter} ${vaultOnlyPin.aliases.join(" ")} 2020`;
  const vaultOnlyPlan = expandQueryFromPins(vaultOnlyQuery, pins, {
    allowPincushion: true,
    approvedExplicitPinIds: [vaultOnlyPin.id],
  });
  assert.equal(vaultOnlyPlan.activeFacets.some((f) => f.pinId === vaultOnlyPin.id), false);
  assert.equal(vaultOnlyPlan.pendingApprovalFacets.some((f) => f.pinId === vaultOnlyPin.id), false);

  // 4. Query matching a unique token ONLY in anchorNote MUST NOT match or leak
  const anchorSecretPin: MemoryPin = {
    id: "pin-anchor-secret",
    chapter: "Ordinary Chapter",
    startDate: "2022-01",
    endDate: "2022-12",
    aliases: ["NormalAlias"],
    tags: ["general"],
    anchorNote: "TOPSECRET_XYZZY_TOKEN_9981 never leaks",
    sensitivity: "core-timeline",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  const anchorPlan = expandQueryFromPins("TOPSECRET_XYZZY_TOKEN_9981", [anchorSecretPin], {
    allowPincushion: true,
  });
  assert.equal(anchorPlan.activeFacets.length, 0);
  assert.equal(anchorPlan.expandedTerms.includes("TOPSECRET_XYZZY_TOKEN_9981"), false);

  // 5. 2-char non-stopword tag ("ip") matches explicit-approve pin and gates cleanly
  const ipPlan = expandQueryFromPins("ip filing notes", pins, {
    allowPincushion: true,
    approvedExplicitPinIds: [],
  });
  assert.ok(ipPlan.pendingApprovalFacets.some((f) => f.tags.includes("ip")));

  // 6. Explicit-approve gate + approval
  const explicitQuery = `${explicitPin.chapter} ${explicitPin.aliases[0] ?? ""}`;
  const gatedPlan = expandQueryFromPins(explicitQuery, pins, {
    allowPincushion: true,
    approvedExplicitPinIds: [],
  });
  assert.equal(gatedPlan.pendingApprovalFacets.some((f) => f.pinId === explicitPin.id), true);
  assert.equal(gatedPlan.activeFacets.some((f) => f.pinId === explicitPin.id), false);

  const approvedPlan = expandQueryFromPins(explicitQuery, pins, {
    allowPincushion: true,
    approvedExplicitPinIds: [explicitPin.id],
  });
  assert.equal(approvedPlan.activeFacets.some((f) => f.pinId === explicitPin.id), true);
});

test("Date windows: open-ended ongoing chapters, inverted dates, NaN padding, and month/day precision", () => {
  const ongoingPin: MemoryPin = {
    id: "pin-ongoing",
    chapter: "Ongoing Research",
    startDate: "2023-06",
    aliases: ["Quantum"],
    tags: ["research"],
    anchorNote: "private",
    sensitivity: "core-timeline",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  const ongoingPlan = expandQueryFromPins("Quantum", [ongoingPin], {
    allowPincushion: true,
    datePaddingYears: Number.NaN,
  });
  assert.ok(ongoingPlan.effectiveDateWindow !== null);
  assert.equal(ongoingPlan.effectiveDateWindow.startYear, 2023);
  assert.ok(ongoingPlan.effectiveDateWindow.endYear >= 2026);

  const invertedPin: MemoryPin = {
    id: "pin-inverted",
    chapter: "Inverted Chapter",
    startDate: "2024-05-01",
    endDate: "2021-03-15",
    aliases: ["SwapTest"],
    tags: [],
    anchorNote: "private",
    sensitivity: "core-timeline",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  const invPlan = expandQueryFromPins("SwapTest", [invertedPin], { allowPincushion: true });
  assert.ok(invPlan.effectiveDateWindow !== null);
  assert.ok(invPlan.effectiveDateWindow.startIso <= invPlan.effectiveDateWindow.endIso);

  // Month/day precision: 2023-05-10 must be OUTSIDE 2021-06..2023-04
  const idx = new ObsidianReadOnlyIndex();
  idx.addNote(
    parseObsidianMarkdown("May2023.md", "---\ndate: 2023-05-10\n---\nAustin retrospective note."),
  );
  idx.addNote(
    parseObsidianMarkdown("Aug2021.md", "---\ndate: 2021-08-14\n---\nAustin move note."),
  );
  const pins = createSampleMemoryPins();
  const res = idx.searchThreeLane("Austin", pins, { allowPincushion: true });
  const mayHit = [...res.hits, ...res.outsideWindowHits].find((h) => h.note.path === "May2023.md");
  const augHit = [...res.hits, ...res.outsideWindowHits].find((h) => h.note.path === "Aug2021.md");
  assert.equal(mayHit?.inDateWindow, false);
  assert.equal(augHit?.inDateWindow, true);
});

test("3-lane Obsidian RRF: retrospectives preserved, no Lane 2 duplication when OFF, overwrite re-index works, ISO timestamp parsed", () => {
  const pins = createSampleMemoryPins();
  const notes = createSampleObsidianNotes();
  const index = new ObsidianReadOnlyIndex();
  for (const n of notes) index.addNote(n);

  // When allowPincushion is false, Lane 2 must NOT duplicate Lane 3
  const offSearch = index.searchThreeLane("Austin", pins, { allowPincushion: false });
  assert.equal(offSearch.laneCounts["unscoped-entity"], 0);
  for (const h of offSearch.hits) {
    assert.equal(h.matchedLanes.includes("unscoped-entity"), false);
  }

  // When ON, 2024 retrospective is preserved and hits/outsideWindowHits do NOT duplicate paths
  const onSearch = index.searchThreeLane("when I moved to Austin", pins, {
    allowPincushion: true,
  });
  const hitPaths = new Set(onSearch.hits.map((h) => h.note.path));
  for (const oh of onSearch.outsideWindowHits) {
    assert.equal(hitPaths.has(oh.note.path), false, "outsideWindowHits must not duplicate hits");
  }
  const allReturned = [...onSearch.hits, ...onSearch.outsideWindowHits];
  assert.equal(
    allReturned.some((h) => h.note.frontmatterDates.some((d) => d.startsWith("2024"))),
    true,
  );

  // Overwriting a note at the same path removes old terms and indexes new terms
  const sizeBefore = index.size();
  index.addMarkdownFile("overwrite-test.md", "---\ndate: 2021-08-14T10:30:00Z\n---\nOldUniqueAlpha");
  assert.equal(index.size(), sizeBefore + 1);
  const parsedDoc = index.getAllNotes().find((n) => n.path === "overwrite-test.md")!;
  assert.ok(parsedDoc.frontmatterDates.includes("2021-08-14"));

  index.addMarkdownFile("overwrite-test.md", "---\ndate: 2021-08-14T10:30:00Z\n---\nNewUniqueBeta");
  assert.equal(index.size(), sizeBefore + 1);
  assert.equal(
    index.searchThreeLane("OldUniqueAlpha", pins, { allowPincushion: false }).hits.length,
    0,
  );
  assert.equal(
    index.searchThreeLane("NewUniqueBeta", pins, { allowPincushion: false }).hits.length,
    1,
  );
  assert.equal(detectPersonalCue("back in my Austin era"), true);

  // UTF-8 BOM + CR line endings parse YAML frontmatter cleanly
  const bomNote = parseObsidianMarkdown(
    "bom-note.md",
    "\uFEFF---\rtitle: BOM Note\rdate: 2020-05-01\rtags: [evergreen]\r---\r# Heading\rBody text.",
  );
  assert.equal(bomNote.title, "BOM Note");
  assert.ok(bomNote.frontmatterDates.includes("2020-05-01"));
  assert.ok(bomNote.tags.includes("evergreen"));
});
