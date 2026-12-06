# Prism Desk · Mnemonic Pincushion

Local-first, end-to-end encrypted personal timeline memory vault (**Tier 1**) that drives faster, more coherent, timeline-aware searches over a read-only **Obsidian** Markdown vault (**Tier 2**), backed by **Hollow Center 3-of-4 Post-Quantum Recovery** and a **Local LLM + Clef** multi-agent document & transcript ingestion pipeline.

> **Security Boundary (`DEC-GATE-01`):** Standardized post-quantum and symmetric primitives do not by themselves prove whole-system security or bug-free implementation. Treat this repository as an engineering prototype ready for integration, local testing, and external cryptographic review.

---

## Architecture (`DEC-GATE-01`)

1. **Layer 1 · Fast Daily Memory Layer (`src/lib/pincushion/pin-crypto.ts`, `pin-storage.ts`)**
   - Random 32-byte Memory Vault Master Key (`MVMK`) held in RAM only (`MvmkSession` with explicit `zeroize()` and `dropRawKey()`).
   - Every `MemoryPin` is encrypted individually with `AES-256-GCM` (`random_12B_nonce`, canonical `AAD = JSON([memoryVaultId, pinId, schemaVersion])`) and persisted ciphertext-only in IndexedDB.
   - One-click **Export Markdown** prevents lock-in.

2. **Layer 2 · Hollow Center 3-of-4 Post-Quantum Custody (`src/lib/vault/hollow-center-vault.ts`, `gf256-shamir.ts`)**
   - Seals `MVMK` inside a `hollow-center-v1` envelope split 3-of-4 over $\mathrm{GF}(2^8)$ Shamir Secret Sharing.
   - Hybrid PQ key establishment (`ML-KEM-768` + `X25519` via `HKDF-SHA256`) + pinned hybrid PQ audit signatures (`ML-DSA-65` + `Ed25519`).
   - Zero-dealer epoch rotation rotates shares without re-encrypting memories.

3. **Read-Only Obsidian 3-Lane RRF Search (`src/lib/pincushion/obsidian-index.ts`, `query-planner.ts`)**
   - Treats Obsidian strictly as a **passive, read-only `.md` directory** — never writes to `.obsidian/` or routes queries through Obsidian plugins.
   - Runs **3 parallel BM25 lanes** (`scoped` `1.3×`, `unscoped-entity`, `broad-raw`) fused via Reciprocal Rank Fusion (`k = 60`) with month/day interval precision so retrospectives and evergreen notes are never dropped.
   - **Default-OFF `+ Pincushion` toggle**, inline `Consult Once` gate, `Core-Timeline` / `Explicit-Approve` / `Vault-Only (Never Prompt)` classes, and removable **Context Lens** chips (`±1 yr`, `All time`, `Search full vault`).

4. **Local LAN LLM & Multi-Agent Local LLM + Clef Ingestion (`local-llm.ts`, `ingest-scanner.ts`, `ingest-orchestrator.ts`)**
   - Local LAN LLM enforces strict loopback / RFC1918 / `.local` allowlist with `redirect: "error"` and `credentials: "omit"` — hard-blocking public cloud egress.
   - 4-stage ingestion pipeline processes `.md`, `.txt`, `.vtt`, `.srt`, and `.json` folders:
     - **Stage 1:** Local deterministic scanner & PII/custody guard (`localOnly` flagging).
     - **Stage 2:** Concurrent Local LAN LLM extraction (handles all chunks locally).
     - **Stage 3:** Optional **Clef Synthesizer** (LAN-first; remote endpoints require `https://` + explicit opt-in, hard-block `localOnly`/`vault-only` candidates, and redact PII including `sourcePaths`).
     - **Stage 4:** Human **Staged Candidate Review Queue** — nothing commits to IndexedDB until explicitly approved and encrypted.

---

## Quick Start (Node.js 22+)

```bash
# 1. Install dependencies
npm install

# 2. Run all 36 cryptographic, DEC-GATE-01, LAN egress, RRF & ingestion tests
npm test

# 3. Typecheck & build
npm run typecheck
npm run build

# 4. Run the local web app
npm run dev
```

### Batch-Ingest a Large Folder of Documents & Transcripts (CLI)

```bash
# Deterministic + Local LAN LLM + local Clef synthesis
npm run ingest -- \
  --dir ~/Documents/transcripts \
  --out staged-pins.json \
  --local-url http://localhost:11434/v1 \
  --local-model llama3.2:3b \
  --allow-clef \
  --clef-url http://localhost:3100/v1/chat/completions
```

Pass `CLEF_API_KEY` via environment variable only (CLI key flags are rejected to protect shell history). Import the resulting `staged-pins.json` into the **Ingest** tab of the web app to review and encrypt approved pins.
