import { parseObsidianMarkdown } from "./obsidian-index.ts";
import type { MemoryPin, ObsidianNoteDoc } from "./types.ts";

/**
 * 6 realistic personal timeline pins spanning all 3 DEC-GATE-01 sensitivity classes:
 * - 3 `core-timeline`
 * - 2 `explicit-approve`
 * - 1 `vault-only-never-prompt` (proves hard exclusion from query expansion)
 */
export function createSampleMemoryPins(): MemoryPin[] {
  return [
    {
      id: "pin-austin-era",
      chapter: "Austin Era",
      startDate: "2021-06",
      endDate: "2023-04",
      aliases: ["Maya", "M. Chen", "Zilker", "Apollo"],
      tags: ["austin", "relocation", "startup", "music"],
      anchorNote:
        "Moved into the South Lamar duplex with two suitcases; late-night Apollo whiteboard sessions with Maya after acoustic sets near Zilker.",
      sensitivity: "core-timeline",
      updatedAt: "2026-01-12T10:15:00.000Z",
    },
    {
      id: "pin-interfractal-hopf",
      chapter: "Interfractal & Hopf Research",
      startDate: "2025-01",
      endDate: "2026-12",
      aliases: ["Hollow Center", "CDISS", "DEC-GATE-01", "Prism Desk"],
      tags: ["interfractal", "hopf", "topology", "local-first"],
      anchorNote:
        "Refining the Hopf fibration mental model and Hollow Center local-first trust boundaries; never let Tier 1 prose cross into Tier 2.",
      sensitivity: "core-timeline",
      updatedAt: "2026-03-04T18:30:00.000Z",
    },
    {
      id: "pin-pnw-sabbatical",
      chapter: "Pacific Northwest Sabbatical",
      startDate: "2019-05",
      endDate: "2020-02",
      aliases: ["Portland", "Rainier", "Analog Journal", "Cascadia"],
      tags: ["sabbatical", "pnw", "hiking", "writing"],
      anchorNote:
        "Nine months off screens between Hawthorne coffee shops and Mount Rainier trailheads; filled three linen notebooks by hand.",
      sensitivity: "core-timeline",
      updatedAt: "2025-11-20T09:00:00.000Z",
    },
    {
      id: "pin-medical-sleep",
      chapter: "Medical & Sleep Study",
      startDate: "2022-09",
      endDate: "2023-02",
      aliases: ["Dr. Patel", "Circadian", "Polysomnography"],
      tags: ["medical", "sleep", "health"],
      anchorNote:
        "Overnight sleep lab intake with Dr. Patel; shifted morning light protocol and stopped late-evening caffeine.",
      sensitivity: "explicit-approve",
      updatedAt: "2025-08-14T14:22:00.000Z",
    },
    {
      id: "pin-advisor-legal",
      chapter: "Advisor & Legal Notes",
      startDate: "2024-03",
      endDate: "2025-06",
      aliases: ["Benson LLP", "IP Filing", "Provisional Patent"],
      tags: ["legal", "advisor", "ip", "governance"],
      anchorNote:
        "Retained Benson LLP for clean-room IP review and provisional filing boundary memo before open-sourcing the protocol.",
      sensitivity: "explicit-approve",
      updatedAt: "2025-09-02T16:45:00.000Z",
    },
    {
      id: "pin-vault-only-custody",
      chapter: "Private Family Custody & Safe Locations",
      startDate: "2020-01",
      endDate: "2026-12",
      aliases: ["Safe Deposit 412", "Custody Binder", "Cobalt Lockbox"],
      tags: ["family", "custody", "private-vault"],
      anchorNote:
        "STRICTLY VAULT-ONLY: Cobalt Lockbox spare key and notarized family custody binder stored at branch 412. Must never appear in query expansion.",
      sensitivity: "vault-only-never-prompt",
      updatedAt: "2026-02-01T08:00:00.000Z",
    },
  ];
}

/**
 * 10 realistic read-only Obsidian Markdown notes parsed via `parseObsidianMarkdown`.
 * Includes dated Austin notes (2021–2022), a 2024-11 Austin retrospective (for Lane 2 recall),
 * an undated evergreen Hopf/Hollow Center note, plus Medical, IP Filing, Portland, and general research notes.
 */
export function createSampleObsidianNotes(): ObsidianNoteDoc[] {
  const rawFiles: readonly { path: string; mtimeMs: number; markdown: string }[] = [
    {
      path: "Journal/2021-08-14-austin-landing.md",
      mtimeMs: Date.UTC(2021, 7, 14),
      markdown: `---
title: Austin Landing & First Week at Zilker
date: 2021-08-14
tags: [austin, relocation]
aliases: ["South Lamar Move", "First Week Austin"]
---

# Austin Landing & First Week at Zilker

Unpacked the studio boxes before noon and met [[Maya Chen|Maya]] near Zilker Park for cold brew. We sketched the early [[Apollo Prototype]] milestones on index cards while watching the bats cross Congress Avenue.

The summer heat is intense, but the local #music scene already feels like home.
`,
    },
    {
      path: "Projects/2022-02-19-apollo-sprint.md",
      mtimeMs: Date.UTC(2022, 1, 19),
      markdown: `---
title: Apollo Sprint Review with M. Chen
date: 2022-02-19
tags:
  - austin
  - startup
  - apollo
aliases: [Apollo Milestone 2]
---

Reviewed the telemetry pipeline with M. Chen after the February freeze cleared. Apollo latency dropped below 40ms once we moved indexing out of the main thread.

Action items linked in [[Apollo Architecture]] and [[Maya Chen]]. #engineering
`,
    },
    {
      path: "Journal/2024-11-03-austin-retrospective.md",
      mtimeMs: Date.UTC(2024, 10, 3),
      markdown: `---
title: Three Years Later — Austin Move Retrospective
date: 2024-11-03
tags: [retrospective, austin, lessons]
aliases: ["Austin Lookback"]
---

Looking back at the 2021 Austin move from late 2024, the biggest inflection point wasn't the office lease—it was the Saturday morning walks around Zilker with Maya where we cut half the scope from Apollo.

Good reminder that dated notes from 2021 only tell half the story; reflections written years later carry the real synthesis. [[Maya Chen]]
`,
    },
    {
      path: "Architecture/hopf-hollow-center.md",
      mtimeMs: 0,
      markdown: `---
title: Hopf Fibration & Hollow Center Architecture
tags: [interfractal, hopf, topology, local-first]
aliases: ["Hollow Center", "CDISS Notes", "DEC-GATE-01"]
---

# Hopf Fibration & Hollow Center Architecture

Evergreen design note (intentionally undated). The **Hollow Center** invariant separates encrypted Tier 1 mnemonic anchors from read-only Tier 2 vault documents under [[DEC-GATE-01]].

In [[Prism Desk]], CDISS projections preserve structure without leaking raw personal prose across trust boundaries.
`,
    },
    {
      path: "Research/2025-09-12-prism-desk-spec.md",
      mtimeMs: Date.UTC(2025, 8, 12),
      markdown: `---
title: Prism Desk Three-Lane Retrieval Spec
date: 2025-09-12
tags: [interfractal, local-first, retrieval]
aliases: ["Prism Desk RRF"]
---

Benchmarked Reciprocal Rank Fusion (k=60) across scoped, unscoped-entity, and broad-raw BM25 lanes. Keeping Lane 2 unscoped prevents retrospective notes and evergreen topology docs from being dropped when a user filters by chapter dates.

Cross-reference: [[Hopf Fibration & Hollow Center Architecture|Hollow Center]].
`,
    },
    {
      path: "Health/2022-10-28-sleep-clinic-intake.md",
      mtimeMs: Date.UTC(2022, 9, 28),
      markdown: `---
title: Sleep Clinic Intake — Dr. Patel
date: 2022-10-28
tags: [medical, sleep, health]
aliases: ["Circadian Intake"]
---

Met with Dr. Patel at the sleep clinic to schedule the overnight polysomnography study. Recommended a 14-day circadian log, 20 minutes of outdoor morning light, and zero screens after 10pm.

Follow-up lab notes tracked in [[Circadian Protocol]].
`,
    },
    {
      path: "Legal/2024-07-15-benson-ip-filing.md",
      mtimeMs: Date.UTC(2024, 6, 15),
      markdown: `---
title: Benson LLP — Provisional IP Filing Checklist
date: 2024-07-15
tags: [legal, ip, governance]
aliases: ["IP Filing Memo", "Provisional Patent"]
---

Call with Benson LLP regarding the provisional patent boundary and prior-art disclosure timeline. Confirmed that clean-room protocol specifications remain unaffected by earlier consulting agreements.

See [[Governance Charter]] and [[DEC-GATE-01]].
`,
    },
    {
      path: "Travel/2019-08-22-rainier-analog-journal.md",
      mtimeMs: Date.UTC(2019, 7, 22),
      markdown: `---
title: Mount Rainier Trailhead & Portland Analog Journal
date: 2019-08-22
tags: [pnw, sabbatical, hiking, writing]
aliases: ["Cascadia Notes"]
---

Drove up from Portland before sunrise and spent six hours along the Rainier ridge trail. Transcribed three pages from the Analog Journal about slow reading, offline notebooks, and why physical index cards beat nested folders.

Linked: [[Cascadia Reading List]].
`,
    },
    {
      path: "Reading/2023-05-10-distributed-memory-notes.md",
      mtimeMs: Date.UTC(2023, 4, 10),
      markdown: `---
title: Distributed Personal Memory & BM25 Field Boosting
date: 2023-05-10
tags: [research, pkm, retrieval]
aliases: ["BM25 Reading Notes"]
---

Summary of classic Okapi BM25 ranking (k1=1.2, b=0.75) applied to personal Markdown vaults. Boosting titles and frontmatter aliases improves precision on short autobiographical queries without requiring heavy vector embeddings.
`,
    },
    {
      path: "Essays/2025-02-18-local-first-manifesto.md",
      mtimeMs: Date.UTC(2025, 1, 18),
      markdown: `---
title: Local-First Context Lenses & Consentful Recall
date: 2025-02-18
tags: [local-first, privacy, design]
aliases: ["Show Your Work UI"]
---

A search bar should never silently inject private life context behind the user's back. Explicit removable chips ("Show Your Work") and one-click All Time overrides keep human agency intact during autobiographical retrieval.
`,
    },
  ];

  return rawFiles.map((file) =>
    parseObsidianMarkdown(file.path, file.markdown, file.mtimeMs)
  );
}
