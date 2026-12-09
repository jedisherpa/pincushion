# 14 — When done

Run: `20261209T234312Z-rbm-pincushion-4a2f40`  
Next stage: Da Vinci briefing for `jedisherpa/pincushion`.

The briefing is done when a human can accept or reject each item below without re-reading the whole tree. Agents do not check these boxes.

## Decisions the briefing must record

1. **Session model.** Choose one: (A) the desk is a demo that may keep wiping `prism-desk-default-vault` and reseeding `createSampleMemoryPins()` on mount, or (B) the next implementation must stop calling `clearVault` on mount, reload ciphertext from `IndexedDbPinStore`, and unlock only through an explicit MVMK restore. Name which behavior `startFreshUnlockedSession` is allowed to keep (the “Reset” buttons may still call it).
2. **Custody UX.** Choose where chart secrets live. Today the desk holds `ChartKeypair`s in React state, downloads only the envelope, and seals with `dropRawKeyAfterSeal: false`. The CLI can write key files, optionally with `--passphrase` on argv. The briefing states whether the next build exports encrypted keyfiles from the desk, keeps recovery as an in-tab demo, or both, and whether `--passphrase` on the vault CLI stays.
3. **Security claim boundary.** Repeat, in the briefing’s own words, the limit already in `README.md` (`DEC-GATE-01`) and in `hollow-center-vault.ts`: passing unit tests and using ML-KEM-768, ML-DSA-65, X25519, Ed25519, AES-256-GCM, and Shamir do not constitute a cryptographic review. Name who would review before any production claim, or state that no such review is in scope.
4. **Ingest commit rule.** Confirm the next stage still refuses to write IndexedDB until a person approves a staged candidate, and still refuses CLI API-key flags. State whether `clef-default` (desk) and `clef-synth` (CLI) stay different or become one default.
5. **Obsidian write ban.** Confirm Tier 2 remains a read-only folder index and that neither the app nor the CLIs gain a write into `.obsidian/` or note bodies.

## Evidence the briefing must cite

- This run’s library check: `npm test` 36/36 pass and `npm run typecheck` exit 0 on Node `v22.23.5` at `c7c16379cab204417c04b0a59f4782f8c25dd87f`. Do not cite a Vite production build or a browser pass; this audit did not run them.
- The mount wipe: `startFreshUnlockedSession` in `src/components/pincushion/pincushion-desk.tsx`.
- The untested surfaces: desk component, `IndexedDbPinStore`, `scripts/hollow-vault-cli.mjs`, `scripts/pincushion-ingest-cli.mjs`.
- Missing project rails: no `LICENSE`, no `.github/` workflows, no deploy manifest.

## Out of scope for “done” on this stage

- Editing application source, `package.json`, the lockfile, or CI.
- Claiming the regex PII scanner is complete.
- Treating npm’s `found 0 vulnerabilities` line from `npm ci` as a penetration test.
- A visual redesign. Da Vinci may sketch one only after the five decisions above are written down.
