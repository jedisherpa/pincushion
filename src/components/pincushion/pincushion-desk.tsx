import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Database,
  Download,
  FileText,
  FileUp,
  FolderOpen,
  KeyRound,
  Layers,
  Lock,
  Pencil,
  Pin,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  parseIngestStagingBundle,
  runIngestPipeline,
} from "@/lib/pincushion/ingest-orchestrator.ts";
import {
  candidateToMemoryPin,
  type IngestPipelineStats,
  type IngestProgressEvent,
  type RawIngestFile,
  type StagedPinCandidate,
} from "@/lib/pincushion/ingest-types.ts";
import {
  isAllowedLocalLanUrl,
  rewriteQueryWithLocalLlm,
} from "@/lib/pincushion/local-llm.ts";
import {
  ObsidianReadOnlyIndex,
  parseObsidianMarkdown,
} from "@/lib/pincushion/obsidian-index.ts";
import {
  exportPinsToMarkdown,
  MvmkSession,
  sealMvmkToHollowVault,
  unsealMvmkFromHollowVault,
} from "@/lib/pincushion/pin-crypto.ts";
import {
  createDefaultPinStore,
  type PinRecordStore,
} from "@/lib/pincushion/pin-storage.ts";
import {
  createSampleMemoryPins,
  createSampleObsidianNotes,
} from "@/lib/pincushion/sample-data.ts";
import type {
  FusedSearchHit,
  LocalLlmConfig,
  MemoryPin,
  ObsidianNoteDoc,
  PinSensitivityClass,
  SearchLaneId,
} from "@/lib/pincushion/types.ts";
import {
  generateChartKeypair,
  type ChartKeypair,
  type HollowCenterVault,
} from "@/lib/vault/hollow-center-vault.ts";

const MEMORY_VAULT_ID = "prism-desk-default-vault";

const INGEST_CLI_COMMAND =
  "npm run pincushion:ingest -- --dir ~/Documents/transcripts --out staged-pins.json --allow-clef --clef-url http://localhost:3100/v1/chat/completions";

const INGEST_ALLOWED_EXTENSIONS = [
  ".md",
  ".markdown",
  ".txt",
  ".vtt",
  ".srt",
  ".json",
] as const;

const EXAMPLE_QUERIES = [
  "when I moved to Austin",
  "Hopf hollow center",
  "ip filing notes",
  "Portland sabbatical",
] as const;

const CHART_LABELS = [
  { id: 1, label: "Chart 1 · North" },
  { id: 2, label: "Chart 2 · East" },
  { id: 3, label: "Chart 3 · South" },
  { id: 4, label: "Chart 4 · West" },
] as const;

type ActiveTab = "search" | "pins" | "ingest" | "lan-pq";

interface LlmRunStatus {
  readonly state: "idle" | "running" | "applied" | "fallback";
  readonly extraTerms: readonly string[];
  readonly model?: string;
  readonly elapsedMs?: number;
  readonly message?: string;
}

interface PqRecoveryProof {
  readonly verifiedAt: string;
  readonly elapsedMs: number;
  readonly decryptedCount: number;
  readonly totalRecords: number;
  readonly quorumLabels: readonly string[];
}

function downloadTextFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function parseCommaList(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function formatSensitivityLabel(sensitivity: PinSensitivityClass): string {
  switch (sensitivity) {
    case "core-timeline":
      return "Core-Timeline";
    case "explicit-approve":
      return "Explicit-Approve";
    case "vault-only-never-prompt":
      return "Vault-Only (Never Prompt)";
  }
}

function sensitivityBadgeClass(sensitivity: PinSensitivityClass): string {
  switch (sensitivity) {
    case "core-timeline":
      return "border-emerald-500/30 bg-emerald-500/10 text-emerald-300";
    case "explicit-approve":
      return "border-amber-500/35 bg-amber-500/10 text-amber-300";
    case "vault-only-never-prompt":
      return "border-rose-500/35 bg-rose-500/10 text-rose-300";
  }
}

function formatLaneLabel(lane: SearchLaneId): string {
  switch (lane) {
    case "scoped":
      return "Scoped";
    case "unscoped-entity":
      return "Unscoped Entity";
    case "broad-raw":
      return "Broad";
  }
}

function laneBadgeClass(lane: SearchLaneId): string {
  switch (lane) {
    case "scoped":
      return "border-amber-500/35 bg-amber-500/10 text-amber-300";
    case "unscoped-entity":
      return "border-sky-500/35 bg-sky-500/10 text-sky-300";
    case "broad-raw":
      return "border-slate-700 bg-slate-800/80 text-slate-300";
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function renderHighlightedSnippet(
  snippet: string,
  matchedTerms: readonly string[],
): ReactNode {
  const uniqueTerms = Array.from(
    new Set(
      matchedTerms
        .map((t) => t.trim())
        .filter((t) => t.length >= 2),
    ),
  ).sort((a, b) => b.length - a.length);

  if (uniqueTerms.length === 0 || !snippet) {
    return snippet;
  }

  const pattern = new RegExp(
    `(${uniqueTerms.map(escapeRegExp).join("|")})`,
    "gi",
  );
  const parts = snippet.split(pattern);

  return parts.map((part, idx) => {
    const isMatch = uniqueTerms.some(
      (t) => t.toLowerCase() === part.toLowerCase(),
    );
    if (isMatch) {
      return (
        <mark
          key={`${idx}-${part}`}
          className="rounded bg-amber-400/20 px-1 py-0.5 text-amber-200"
        >
          {part}
        </mark>
      );
    }
    return <span key={`${idx}-${part}`}>{part}</span>;
  });
}

function formatPinDateRange(startDate?: string, endDate?: string): string {
  if (startDate && endDate) return `${startDate} – ${endDate}`;
  if (startDate) return `${startDate} – present`;
  if (endDate) return `Until ${endDate}`;
  return "Undated";
}

function formatExtractedByLabel(
  extractedBy: StagedPinCandidate["extractedBy"],
): string {
  switch (extractedBy) {
    case "deterministic":
      return "Deterministic";
    case "local-llm":
      return "Local LAN LLM";
    case "clef-synthesizer":
      return "Clef Synthesizer";
  }
}

function extractedByBadgeClass(
  extractedBy: StagedPinCandidate["extractedBy"],
): string {
  switch (extractedBy) {
    case "deterministic":
      return "border-slate-700 bg-slate-800/80 text-slate-300";
    case "local-llm":
      return "border-sky-500/35 bg-sky-500/10 text-sky-300";
    case "clef-synthesizer":
      return "border-amber-500/35 bg-amber-500/10 text-amber-300";
  }
}

function shouldIncludeIngestPath(relPath: string): boolean {
  const normalized = relPath.replaceAll("\\", "/");
  const segments = normalized.split("/");
  if (
    segments.some(
      (seg) => seg === ".git" || seg === ".obsidian" || seg === "node_modules",
    )
  ) {
    return false;
  }
  const lower = normalized.toLowerCase();
  return INGEST_ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function NoteHitCard({
  hit,
  outsideWindow = false,
}: {
  hit: FusedSearchHit;
  outsideWindow?: boolean;
}) {
  const primaryDate = hit.note.frontmatterDates[0] ?? null;

  return (
    <article className="rounded-xl border border-slate-800/90 bg-[#0d1016] p-4 transition-colors hover:border-slate-700/90">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-sm font-semibold text-slate-100 sm:text-base">
            {hit.note.title}
          </h3>
          <p className="mt-0.5 break-all font-mono text-xs text-slate-400">
            {hit.note.path}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-md border border-slate-700/80 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-300">
            {primaryDate ?? "Evergreen / Undated"}
          </span>
          {outsideWindow && (
            <span className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono text-[11px] text-amber-300">
              Outside window
            </span>
          )}
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {hit.matchedLanes.map((lane) => (
          <span
            key={lane}
            className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${laneBadgeClass(lane)}`}
          >
            {formatLaneLabel(lane)}
          </span>
        ))}
        <span className="ml-auto font-mono text-[11px] text-slate-500">
          RRF {hit.rrfScore.toFixed(4)}
        </span>
      </div>

      {hit.snippet && (
        <p className="mt-3 break-words text-sm leading-relaxed text-slate-300">
          {renderHighlightedSnippet(hit.snippet, hit.matchedTerms)}
        </p>
      )}

      {(hit.note.tags.length > 0 || hit.note.wikilinks.length > 0) && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-800/70 pt-2.5">
          {hit.note.tags.map((tag) => (
            <span
              key={`tag-${tag}`}
              className="rounded-md border border-slate-800 bg-slate-900/90 px-2 py-0.5 font-mono text-[11px] text-slate-400"
            >
              #{tag}
            </span>
          ))}
          {hit.note.wikilinks.map((link) => (
            <span
              key={`wl-${link}`}
              className="rounded-md border border-amber-500/20 bg-amber-500/5 px-2 py-0.5 font-mono text-[11px] text-amber-200/80"
            >
              [[{link}]]
            </span>
          ))}
        </div>
      )}
    </article>
  );
}

export function PincushionDesk({ backHref = "" }: { backHref?: string }) {
  const [activeTab, setActiveTab] = useState<ActiveTab>("search");

  // Layer 1 MVMK Session & Encrypted Pin Store
  const storeRef = useRef<PinRecordStore | null>(null);
  const sessionRef = useRef<MvmkSession | null>(null);
  const [sessionState, setSessionState] = useState<
    "initializing" | "unlocked" | "locked"
  >("initializing");
  const [pins, setPins] = useState<MemoryPin[]>([]);
  const [encryptedRecordCount, setEncryptedRecordCount] = useState<number>(0);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Layer 2 Read-Only Obsidian Vault
  const vaultInputRef = useRef<HTMLInputElement | null>(null);
  const [notes, setNotes] = useState<ObsidianNoteDoc[]>(() =>
    createSampleObsidianNotes(),
  );
  const [vaultSource, setVaultSource] = useState<"sample" | "local">("sample");
  const [vaultLabel, setVaultLabel] = useState<string>(
    "Sample Vault (10 notes)",
  );

  const obsidianIndex = useMemo(() => {
    const idx = new ObsidianReadOnlyIndex();
    for (const note of notes) {
      idx.addNote(note);
    }
    return idx;
  }, [notes]);

  // Tab 1: Search & Context Lens State (DEC-GATE-01: default OFF)
  const [rawQuery, setRawQuery] = useState<string>("");
  const [allowPincushion, setAllowPincushion] = useState<boolean>(false);
  const [consultOnceActive, setConsultOnceActive] = useState<boolean>(false);
  const [cueDismissedForQuery, setCueDismissedForQuery] = useState<
    string | null
  >(null);
  const [approvedExplicitPinIds, setApprovedExplicitPinIds] = useState<
    string[]
  >([]);
  const [disabledChipIds, setDisabledChipIds] = useState<string[]>([]);
  const [datePaddingYears, setDatePaddingYears] = useState<number>(0);
  const [allTimeOverride, setAllTimeOverride] = useState<boolean>(false);
  const [showOutsideWindow, setShowOutsideWindow] = useState<boolean>(false);

  // Tab 2: Timeline Pin Editor Form State
  const [editingPinId, setEditingPinId] = useState<string | null>(null);
  const [draftChapter, setDraftChapter] = useState<string>("");
  const [draftStartDate, setDraftStartDate] = useState<string>("");
  const [draftEndDate, setDraftEndDate] = useState<string>("");
  const [draftAliases, setDraftAliases] = useState<string>("");
  const [draftTags, setDraftTags] = useState<string>("");
  const [draftSensitivity, setDraftSensitivity] =
    useState<PinSensitivityClass>("core-timeline");
  const [draftAnchorNote, setDraftAnchorNote] = useState<string>("");
  const [savingPin, setSavingPin] = useState<boolean>(false);

  // Tab 3: Multi-Agent Document & Transcript Ingest Workbench State
  const ingestFolderInputRef = useRef<HTMLInputElement | null>(null);
  const ingestBundleInputRef = useRef<HTMLInputElement | null>(null);
  const [ingestFiles, setIngestFiles] = useState<RawIngestFile[]>([]);
  const [ingestFolderLabel, setIngestFolderLabel] = useState<string | null>(
    null,
  );
  const [cliCopied, setCliCopied] = useState<boolean>(false);
  // Agent 3 (Optional Clef Synthesizer — Default OFF, session-only key)
  const [clefEnabled, setClefEnabled] = useState<boolean>(false);
  const [clefEndpoint, setClefEndpoint] = useState<string>(
    "http://localhost:3100/v1/chat/completions",
  );
  const [clefApiKey, setClefApiKey] = useState<string>("");
  const [clefModel, setClefModel] = useState<string>("clef-default");
  const [clefAllowRemote, setClefAllowRemote] = useState<boolean>(false);
  const [ingestRunning, setIngestRunning] = useState<boolean>(false);
  const [ingestProgress, setIngestProgress] =
    useState<IngestProgressEvent | null>(null);
  const [ingestStats, setIngestStats] = useState<IngestPipelineStats | null>(
    null,
  );
  const [ingestError, setIngestError] = useState<string | null>(null);
  const [stagedCandidates, setStagedCandidates] = useState<
    StagedPinCandidate[]
  >([]);
  const [candidateSensitivityOverrides, setCandidateSensitivityOverrides] =
    useState<Record<string, PinSensitivityClass>>({});
  const [approvingCandidateId, setApprovingCandidateId] = useState<
    string | null
  >(null);
  const [approvingAll, setApprovingAll] = useState<boolean>(false);

  // Tab 4: Local LAN LLM State
  const [llmConfig, setLlmConfig] = useState<LocalLlmConfig>({
    enabled: false,
    baseUrl: "http://localhost:11434/v1",
    model: "llama3.2:3b",
    timeoutMs: 3500,
  });
  const [llmStatus, setLlmStatus] = useState<LlmRunStatus>({
    state: "idle",
    extraTerms: [],
  });

  // Tab 4: Layer 2 Hollow Center 3-of-4 PQ Recovery State
  const [pqKeypairs, setPqKeypairs] = useState<ChartKeypair[]>([]);
  const [recoveryEnvelope, setRecoveryEnvelope] =
    useState<HollowCenterVault | null>(null);
  const [pqBusy, setPqBusy] = useState<boolean>(false);
  const [pqError, setPqError] = useState<string | null>(null);
  const [pqProof, setPqProof] = useState<PqRecoveryProof | null>(null);

  const getStore = useCallback((): PinRecordStore => {
    if (!storeRef.current) {
      storeRef.current = createDefaultPinStore();
    }
    return storeRef.current;
  }, []);

  // Initialize a fresh MVMK session & encrypt sample pins into IndexedDB
  const startFreshUnlockedSession = useCallback(async () => {
    const store = getStore();
    sessionRef.current?.zeroize();

    const freshSession = await MvmkSession.createFresh();
    sessionRef.current = freshSession;

    await store.clearVault(MEMORY_VAULT_ID);
    const samplePins = createSampleMemoryPins();

    for (const pin of samplePins) {
      const encrypted = await freshSession.encryptPin(MEMORY_VAULT_ID, pin);
      await store.putRecord(encrypted);
    }

    const records = await store.getAllRecords(MEMORY_VAULT_ID);
    setPins(samplePins);
    setEncryptedRecordCount(records.length);
    setSessionState("unlocked");
    setPqKeypairs([]);
    setRecoveryEnvelope(null);
    setPqProof(null);
    setPqError(null);
  }, [getStore]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await startFreshUnlockedSession();
      } catch (err) {
        if (!cancelled) {
          setStatusNotice(
            err instanceof Error
              ? err.message
              : "Failed to initialize encrypted pin store.",
          );
          setSessionState("locked");
        }
      }
    })();

    return () => {
      cancelled = true;
      ingestAbortRef.current?.abort();
      ingestAbortRef.current = null;
      sessionRef.current?.zeroize();
      sessionRef.current = null;
    };
  }, [startFreshUnlockedSession]);

  const ingestRunGenRef = useRef<number>(0);
  const ingestAbortRef = useRef<AbortController | null>(null);

  // Lock & Zeroize RAM (also wipes session-only Clef API key, cancels in-flight ingest, & clears search query)
  const handleLockAndZeroize = useCallback(async () => {
    ingestRunGenRef.current += 1;
    ingestAbortRef.current?.abort();
    ingestAbortRef.current = null;
    sessionRef.current?.zeroize();
    sessionRef.current = null;
    setPins([]);
    setRawQuery("");
    setCueDismissedForQuery(null);
    setAllowPincushion(false);
    setConsultOnceActive(false);
    setApprovedExplicitPinIds([]);
    setDisabledChipIds([]);
    setDatePaddingYears(0);
    setAllTimeOverride(false);
    setLlmStatus({ state: "idle", extraTerms: [] });
    setEditingPinId(null);
    setDraftChapter("");
    setDraftStartDate("");
    setDraftEndDate("");
    setDraftAliases("");
    setDraftTags("");
    setDraftSensitivity("core-timeline");
    setDraftAnchorNote("");
    // Wipe session-only ingest secrets & staged candidates
    setClefApiKey("");
    setClefEnabled(false);
    setClefAllowRemote(false);
    setStagedCandidates([]);
    setCandidateSensitivityOverrides({});
    setIngestFiles([]);
    setIngestFolderLabel(null);
    setIngestRunning(false);
    setIngestProgress(null);
    setIngestStats(null);
    setIngestError(null);
    setSessionState("locked");

    try {
      const records = await getStore().getAllRecords(MEMORY_VAULT_ID);
      setEncryptedRecordCount(records.length);
    } catch {
      // Keep last known count
    }
    setStatusNotice(
      "MVMK zeroized, Tier 1 pins, session Clef API key, and staged candidates cleared from RAM. Encrypted records remain sealed in IndexedDB.",
    );
  }, [getStore]);

  const clefUrlCheck = useMemo(
    () => isAllowedLocalLanUrl(clefEndpoint),
    [clefEndpoint],
  );

  const pendingCandidates = useMemo(
    () => stagedCandidates.filter((c) => c.status === "pending"),
    [stagedCandidates],
  );

  // Ingest Tab: Select folder of docs & transcripts (read-only)
  const handleSelectIngestFolder = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const files = event.target.files;
      if (!files || files.length === 0) return;

      setIngestError(null);
      const loaded: RawIngestFile[] = [];
      let detectedRoot: string | null = null;

      for (const file of Array.from(files)) {
        const relPath =
          (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
          file.name;

        if (!shouldIncludeIngestPath(relPath)) {
          continue;
        }

        if (!detectedRoot && relPath.includes("/")) {
          detectedRoot = relPath.split("/")[0] ?? null;
        }

        const content = await file.text();
        loaded.push({
          path: relPath,
          content,
          mtimeMs: file.lastModified,
        });
      }

      event.target.value = "";

      if (loaded.length === 0) {
        setIngestError(
          "No supported files (.md, .txt, .vtt, .srt, .json) found in the selected folder.",
        );
        return;
      }

      setIngestFiles(loaded);
      setIngestFolderLabel(
        `${detectedRoot ?? "Selected Folder"} (${loaded.length} ${loaded.length === 1 ? "file" : "files"})`,
      );
      setStatusNotice(
        `Queued ${loaded.length} documents/transcripts read-only for multi-agent ingestion.`,
      );
    },
    [],
  );

  // Ingest Tab: Import CLI Staging Bundle (.json)
  const handleImportStagingBundle = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;

      setIngestError(null);
      try {
        const rawJson = await file.text();
        const bundle = parseIngestStagingBundle(rawJson);
        if (!bundle) {
          setIngestError(
            "Invalid staging bundle JSON. Expected a pincushion-ingest-v1 bundle produced by `npm run pincushion:ingest`.",
          );
          return;
        }

        setIngestStats(bundle.stats);
        setStagedCandidates((prev) => {
          const existingIds = new Set(prev.map((c) => c.candidateId));
          const merged = [...prev];
          for (const cand of bundle.candidates) {
            if (!existingIds.has(cand.candidateId)) {
              merged.push(cand);
              existingIds.add(cand.candidateId);
            }
          }
          return merged;
        });
        setStatusNotice(
          `Imported ${bundle.candidates.length} staged candidates from "${file.name}". Review and approve before encrypting.`,
        );
      } catch (err) {
        setIngestError(
          err instanceof Error
            ? err.message
            : "Failed to read staging bundle file.",
        );
      } finally {
        event.target.value = "";
      }
    },
    [],
  );

  const handleCopyCliCommand = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(INGEST_CLI_COMMAND);
      setCliCopied(true);
      window.setTimeout(() => setCliCopied(false), 1800);
    } catch {
      setStatusNotice("Copy failed — select and copy the CLI command manually.");
    }
  }, []);

  // Ingest Tab: Run 3-Agent Pipeline
  const handleRunIngestPipeline = useCallback(async () => {
    if (ingestFiles.length === 0 || ingestRunning) return;
    const runGen = ingestRunGenRef.current;
    ingestAbortRef.current?.abort();
    const abortController = new AbortController();
    ingestAbortRef.current = abortController;

    setIngestRunning(true);
    setIngestError(null);
    setIngestProgress({
      stage: "scanning",
      completed: 0,
      total: ingestFiles.length,
      message: "Starting Agent 1 deterministic scan & PII custody guard…",
    });

    try {
      const bundle = await runIngestPipeline(
        ingestFiles,
        {
          localLlm: llmConfig,
          clef: {
            enabled: clefEnabled,
            endpoint:
              clefEndpoint.trim() ||
              "http://localhost:3100/v1/chat/completions",
            apiKey: clefApiKey.trim(),
            model: clefModel.trim() || "clef-default",
            allowRemoteEndpoint: clefAllowRemote,
          },
        },
        {
          signal: abortController.signal,
          onProgress: (ev) => {
            if (ingestRunGenRef.current !== runGen) return;
            setIngestProgress(ev);
          },
        },
      );

      if (ingestRunGenRef.current !== runGen) return;

      setIngestStats(bundle.stats);
      setStagedCandidates((prev) => {
        const existingIds = new Set(prev.map((c) => c.candidateId));
        const next = [...prev];
        for (const cand of bundle.candidates) {
          if (!existingIds.has(cand.candidateId)) {
            next.push(cand);
            existingIds.add(cand.candidateId);
          }
        }
        return next;
      });
      setStatusNotice(
        `Ingestion complete: ${bundle.candidates.length} staged candidates ready for review (${bundle.stats.chunksBlockedFromRemote} chunks hard-blocked from remote).`,
      );
    } catch (err) {
      if (ingestRunGenRef.current !== runGen || abortController.signal.aborted) {
        return;
      }
      setIngestError(
        err instanceof Error
          ? err.message
          : "Multi-agent ingestion pipeline failed.",
      );
    } finally {
      if (ingestAbortRef.current === abortController) {
        ingestAbortRef.current = null;
      }
      if (ingestRunGenRef.current === runGen) {
        setIngestRunning(false);
      }
    }
  }, [
    ingestFiles,
    ingestRunning,
    llmConfig,
    clefEnabled,
    clefEndpoint,
    clefApiKey,
    clefModel,
    clefAllowRemote,
  ]);

  // Ingest Tab: Approve & Encrypt single candidate (DEC-GATE-01)
  const handleApproveCandidate = useCallback(
    async (candidate: StagedPinCandidate) => {
      const session = sessionRef.current;
      if (!session || session.isLocked() || sessionState !== "unlocked") {
        setIngestError(
          "Session is locked. Unlock a session or recover your MVMK via 3-of-4 PQ before approving & encrypting pins.",
        );
        setStatusNotice(
          "Unlock the Tier 1 MVMK session before approving staged candidates.",
        );
        return;
      }

      setIngestError(null);
      setApprovingCandidateId(candidate.candidateId);
      try {
        const override = candidateSensitivityOverrides[candidate.candidateId];
        const memoryPin = candidateToMemoryPin(candidate, override);
        const encrypted = await session.encryptPin(MEMORY_VAULT_ID, memoryPin);
        const store = getStore();
        await store.putRecord(encrypted);
        const allRecords = await store.getAllRecords(MEMORY_VAULT_ID);

        setPins((prev) => {
          const idx = prev.findIndex((p) => p.id === memoryPin.id);
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = memoryPin;
            return copy;
          }
          return [memoryPin, ...prev];
        });
        setEncryptedRecordCount(allRecords.length);
        setStagedCandidates((prev) =>
          prev.map((c) =>
            c.candidateId === candidate.candidateId
              ? { ...c, status: "approved" as const }
              : c,
          ),
        );
        setStatusNotice(
          `Approved & encrypted "${memoryPin.chapter}" with AES-256-GCM into Tier 1 IndexedDB.`,
        );
      } catch (err) {
        setIngestError(
          err instanceof Error
            ? err.message
            : "Failed to encrypt and persist approved candidate.",
        );
      } finally {
        setApprovingCandidateId(null);
      }
    },
    [sessionState, candidateSensitivityOverrides, getStore],
  );

  // Ingest Tab: Dismiss single candidate
  const handleDismissCandidate = useCallback((candidateId: string) => {
    setStagedCandidates((prev) =>
      prev.map((c) =>
        c.candidateId === candidateId
          ? { ...c, status: "dismissed" as const }
          : c,
      ),
    );
  }, []);

  // Ingest Tab: Approve All Pending
  const handleApproveAllPending = useCallback(async () => {
    const session = sessionRef.current;
    if (!session || session.isLocked() || sessionState !== "unlocked") {
      setIngestError(
        "Session is locked. Unlock a session or recover your MVMK via 3-of-4 PQ before approving & encrypting pins.",
      );
      setStatusNotice(
        "Unlock the Tier 1 MVMK session before approving staged candidates.",
      );
      return;
    }

    const toApprove = stagedCandidates.filter((c) => c.status === "pending");
    if (toApprove.length === 0) return;

    setIngestError(null);
    setApprovingAll(true);
    try {
      const store = getStore();
      const newlyApprovedPins: MemoryPin[] = [];
      const approvedIds = new Set<string>();

      for (const candidate of toApprove) {
        const override = candidateSensitivityOverrides[candidate.candidateId];
        const memoryPin = candidateToMemoryPin(candidate, override);
        const encrypted = await session.encryptPin(MEMORY_VAULT_ID, memoryPin);
        await store.putRecord(encrypted);
        newlyApprovedPins.push(memoryPin);
        approvedIds.add(candidate.candidateId);
      }

      const allRecords = await store.getAllRecords(MEMORY_VAULT_ID);
      setPins((prev) => {
        const byId = new Map(prev.map((p) => [p.id, p]));
        for (const pin of newlyApprovedPins) {
          byId.set(pin.id, pin);
        }
        return Array.from(byId.values());
      });
      setEncryptedRecordCount(allRecords.length);
      setStagedCandidates((prev) =>
        prev.map((c) =>
          approvedIds.has(c.candidateId)
            ? { ...c, status: "approved" as const }
            : c,
        ),
      );
      setStatusNotice(
        `Approved & encrypted ${newlyApprovedPins.length} staged pins into Tier 1 IndexedDB.`,
      );
    } catch (err) {
      setIngestError(
        err instanceof Error
          ? err.message
          : "Failed to encrypt and persist pending candidates.",
      );
    } finally {
      setApprovingAll(false);
    }
  }, [
    sessionState,
    stagedCandidates,
    candidateSensitivityOverrides,
    getStore,
  ]);

  const handleClearQueue = useCallback(() => {
    setStagedCandidates([]);
    setCandidateSensitivityOverrides({});
    setIngestError(null);
  }, []);

  // Read-only local Obsidian vault folder loader
  const handleLoadLocalVault = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const files = event.target.files;
      if (!files || files.length === 0) return;

      const parsedNotes: ObsidianNoteDoc[] = [];
      let detectedRoot: string | null = null;

      for (const file of Array.from(files)) {
        const relPath =
          (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
          file.name;

        const normalizedPath = relPath.replaceAll("\\", "/");
        const pathSegments = normalizedPath
          .split("/")
          .map((seg) => seg.toLowerCase());

        // Strictly skip .obsidian/, .git/, node_modules/ folders and non-markdown files
        if (
          pathSegments.some(
            (seg) =>
              seg === ".obsidian" || seg === ".git" || seg === "node_modules",
          ) ||
          !normalizedPath.toLowerCase().endsWith(".md")
        ) {
          continue;
        }

        if (!detectedRoot && relPath.includes("/")) {
          detectedRoot = relPath.split("/")[0] ?? null;
        }

        const text = await file.text();
        parsedNotes.push(parseObsidianMarkdown(relPath, text, file.lastModified));
      }

      // Reset file input so selecting the same folder again triggers onChange
      event.target.value = "";

      if (parsedNotes.length === 0) {
        setStatusNotice(
          "No Markdown (.md) files found in the selected folder.",
        );
        return;
      }

      setNotes(parsedNotes);
      setVaultSource("local");
      setVaultLabel(
        `${detectedRoot ?? "Local Vault"} (${parsedNotes.length} .md notes · read-only)`,
      );
      setStatusNotice(
        `Loaded ${parsedNotes.length} Markdown notes strictly read-only into RAM.`,
      );
    },
    [],
  );

  const handleResetToSampleVault = useCallback(() => {
    const sample = createSampleObsidianNotes();
    setNotes(sample);
    setVaultSource("sample");
    setVaultLabel(`Sample Vault (${sample.length} notes)`);
    setStatusNotice("Reset Tier 2 index to the built-in 10-note sample vault.");
  }, []);

  // Active pins eligible for local search (empty if locked)
  const activePinsForSearch = useMemo(
    () => (sessionState === "unlocked" ? pins : []),
    [pins, sessionState],
  );

  // Base 3-lane deterministic search result
  const baseSearchResult = useMemo(() => {
    return obsidianIndex.searchThreeLane(
      rawQuery,
      activePinsForSearch,
      {
        allowPincushion: allowPincushion && sessionState === "unlocked",
        approvedExplicitPinIds,
        disabledChipIds,
        datePaddingYears,
        allTimeOverride,
      },
      12,
    );
  }, [
    obsidianIndex,
    rawQuery,
    activePinsForSearch,
    allowPincushion,
    sessionState,
    approvedExplicitPinIds,
    disabledChipIds,
    datePaddingYears,
    allTimeOverride,
  ]);

  // Local LAN URL validation
  const lanUrlCheck = useMemo(
    () => isAllowedLocalLanUrl(llmConfig.baseUrl),
    [llmConfig.baseUrl],
  );

  // Phase 3: Local LAN LLM query rewriter on approved coarse facets only
  useEffect(() => {
    const trimmed = rawQuery.trim();
    if (
      !llmConfig.enabled ||
      !lanUrlCheck.allowed ||
      !allowPincushion ||
      sessionState !== "unlocked" ||
      !trimmed ||
      baseSearchResult.plan.activeFacets.length === 0
    ) {
      setLlmStatus({ state: "idle", extraTerms: [] });
      return;
    }

    let cancelled = false;
    setLlmStatus({ state: "idle", extraTerms: [] });
    const timer = window.setTimeout(() => {
      setLlmStatus({
        state: "running",
        extraTerms: [],
      });

      void rewriteQueryWithLocalLlm(
        trimmed,
        baseSearchResult.plan.activeFacets,
        llmConfig,
      )
        .then((res) => {
          if (cancelled) return;
          if (res.usedLocalLlm) {
            setLlmStatus({
              state: "applied",
              extraTerms: res.extraTerms,
              model: res.model ?? llmConfig.model,
              elapsedMs: res.elapsedMs,
            });
          } else {
            setLlmStatus({
              state: "fallback",
              extraTerms: [],
              elapsedMs: res.elapsedMs,
              message:
                res.fallbackReason ??
                "Local LAN LLM unreachable — using deterministic BM25.",
            });
          }
        })
        .catch((err) => {
          if (cancelled) return;
          setLlmStatus({
            state: "fallback",
            extraTerms: [],
            message:
              err instanceof Error
                ? err.message
                : "Local LAN LLM request failed — deterministic fallback active.",
          });
        });
    }, 260);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    rawQuery,
    llmConfig,
    lanUrlCheck.allowed,
    allowPincushion,
    sessionState,
    baseSearchResult.plan.activeFacets,
  ]);

  // Final search result (merges Local LAN LLM extra terms if available)
  const searchResult = useMemo(() => {
    if (llmStatus.state !== "applied" || llmStatus.extraTerms.length === 0) {
      return baseSearchResult;
    }
    const mergedQuery = `${rawQuery} ${llmStatus.extraTerms.join(" ")}`.trim();
    const boosted = obsidianIndex.searchThreeLane(
      mergedQuery,
      activePinsForSearch,
      {
        allowPincushion: allowPincushion && sessionState === "unlocked",
        approvedExplicitPinIds,
        disabledChipIds,
        datePaddingYears,
        allTimeOverride,
      },
      12,
    );
    return {
      ...boosted,
      plan: baseSearchResult.plan,
    };
  }, [
    baseSearchResult,
    llmStatus,
    rawQuery,
    obsidianIndex,
    activePinsForSearch,
    allowPincushion,
    sessionState,
    approvedExplicitPinIds,
    disabledChipIds,
    datePaddingYears,
    allTimeOverride,
  ]);

  const handleQueryChange = (nextQuery: string) => {
    setRawQuery(nextQuery);
    setDisabledChipIds([]);
    setApprovedExplicitPinIds([]);
    setShowOutsideWindow(false);
    setLlmStatus({ state: "idle", extraTerms: [] });
    if (consultOnceActive) {
      setAllowPincushion(false);
      setConsultOnceActive(false);
      setDatePaddingYears(0);
      setAllTimeOverride(false);
    }
    if (cueDismissedForQuery && cueDismissedForQuery !== nextQuery) {
      setCueDismissedForQuery(null);
    }
  };

  const handleResetFullVaultSearch = () => {
    setAllowPincushion(false);
    setConsultOnceActive(false);
    setApprovedExplicitPinIds([]);
    setDisabledChipIds([]);
    setDatePaddingYears(0);
    setAllTimeOverride(false);
    setShowOutsideWindow(false);
    setLlmStatus({ state: "idle", extraTerms: [] });
  };

  const handleColdStartPinCapture = (term: string) => {
    setEditingPinId(null);
    setDraftChapter(term);
    setDraftStartDate("");
    setDraftEndDate("");
    setDraftAliases("");
    setDraftTags("");
    setDraftSensitivity("core-timeline");
    setDraftAnchorNote("");
    setActiveTab("pins");
  };

  // Pin Creator / Editor Handlers
  const resetPinForm = () => {
    setEditingPinId(null);
    setDraftChapter("");
    setDraftStartDate("");
    setDraftEndDate("");
    setDraftAliases("");
    setDraftTags("");
    setDraftSensitivity("core-timeline");
    setDraftAnchorNote("");
  };

  const handleEditPin = (pin: MemoryPin) => {
    setEditingPinId(pin.id);
    setDraftChapter(pin.chapter);
    setDraftStartDate(pin.startDate ?? "");
    setDraftEndDate(pin.endDate ?? "");
    setDraftAliases(pin.aliases.join(", "));
    setDraftTags(pin.tags.join(", "));
    setDraftSensitivity(pin.sensitivity);
    setDraftAnchorNote(pin.anchorNote);
  };

  const handleSavePin = async (e: FormEvent) => {
    e.preventDefault();
    const session = sessionRef.current;
    if (!session || session.isLocked()) {
      setStatusNotice("Session is locked. Unlock or recover MVMK first.");
      return;
    }

    const chapter = draftChapter.trim();
    if (!chapter) return;

    setSavingPin(true);
    try {
      const pinId =
        editingPinId ??
        `pin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

      const nextPin: MemoryPin = {
        id: pinId,
        chapter,
        ...(draftStartDate.trim() ? { startDate: draftStartDate.trim() } : {}),
        ...(draftEndDate.trim() ? { endDate: draftEndDate.trim() } : {}),
        aliases: parseCommaList(draftAliases),
        tags: parseCommaList(draftTags).map((t) => t.replace(/^#/, "")),
        anchorNote: draftAnchorNote.trim(),
        sensitivity: draftSensitivity,
        updatedAt: new Date().toISOString(),
      };

      const encrypted = await session.encryptPin(MEMORY_VAULT_ID, nextPin);
      const store = getStore();
      await store.putRecord(encrypted);
      const allRecords = await store.getAllRecords(MEMORY_VAULT_ID);

      setPins((prev) => {
        const idx = prev.findIndex((p) => p.id === nextPin.id);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = nextPin;
          return copy;
        }
        return [nextPin, ...prev];
      });
      setEncryptedRecordCount(allRecords.length);
      resetPinForm();
      setStatusNotice(
        `Encrypted "${nextPin.chapter}" with AES-256-GCM and persisted to IndexedDB.`,
      );
    } catch (err) {
      setStatusNotice(
        err instanceof Error ? err.message : "Failed to encrypt and save pin.",
      );
    } finally {
      setSavingPin(false);
    }
  };

  const handleDeletePin = async (pinId: string) => {
    try {
      const store = getStore();
      await store.deleteRecord(MEMORY_VAULT_ID, pinId);
      const allRecords = await store.getAllRecords(MEMORY_VAULT_ID);
      setPins((prev) => prev.filter((p) => p.id !== pinId));
      setEncryptedRecordCount(allRecords.length);
      if (editingPinId === pinId) {
        resetPinForm();
      }
    } catch (err) {
      setStatusNotice(
        err instanceof Error ? err.message : "Failed to delete pin record.",
      );
    }
  };

  const handleExportMarkdown = () => {
    const md = exportPinsToMarkdown(pins);
    downloadTextFile(
      "mnemonic-pincushion-export.md",
      md,
      "text/markdown;charset=utf-8",
    );
  };

  // Phase 3: Generate 4 PQ Chart Keys & Seal MVMK to Hollow Center Vault
  const handleSealMvmkPq = async () => {
    const session = sessionRef.current;
    if (!session || session.isLocked()) {
      setPqError("Unlock the MVMK session before sealing a recovery envelope.");
      return;
    }

    setPqBusy(true);
    setPqError(null);
    setPqProof(null);
    try {
      const generated: ChartKeypair[] = [];
      for (const spec of CHART_LABELS) {
        generated.push(await generateChartKeypair(spec.id, spec.label));
      }

      const envelope = await sealMvmkToHollowVault(
        session,
        generated.map((kp) => kp.public),
        generated,
        { dropRawKeyAfterSeal: false },
      );

      await getStore().saveRecoveryEnvelope(MEMORY_VAULT_ID, envelope);
      setPqKeypairs(generated);
      setRecoveryEnvelope(envelope);
      setStatusNotice(
        "Sealed 32-byte MVMK into a 3-of-4 Hybrid PQ Hollow Center recovery envelope.",
      );
    } catch (err) {
      setPqError(
        err instanceof Error
          ? err.message
          : "Failed to seal MVMK into Hollow Center Vault.",
      );
    } finally {
      setPqBusy(false);
    }
  };

  // Phase 3: Zeroize active session & recover MVMK from 3 of 4 charts
  const handleRunLivePqRecovery = async () => {
    if (!recoveryEnvelope || pqKeypairs.length < 3) {
      setPqError(
        "Generate 4 PQ keys and seal the MVMK first before testing 3-of-4 recovery.",
      );
      return;
    }

    setPqBusy(true);
    setPqError(null);
    try {
      const startMs = performance.now();

      // Step 1: Actively zeroize current session and wipe plaintext pins from RAM
      sessionRef.current?.zeroize();
      sessionRef.current = null;
      setPins([]);
      setSessionState("locked");

      // Step 2: Select 3 of 4 charts (Charts 1, 2, 4 — omitting Chart 3)
      const quorum = [pqKeypairs[0]!, pqKeypairs[1]!, pqKeypairs[3]!];

      // Step 3: Unseal MVMK from Hollow Center Vault
      const recoveredSession = await unsealMvmkFromHollowVault(
        recoveryEnvelope,
        quorum,
      );
      sessionRef.current = recoveredSession;

      // Step 4: Decrypt all persisted EncryptedPinRecords from IndexedDB
      const encryptedRecords = await getStore().getAllRecords(MEMORY_VAULT_ID);
      const decryptedPins: MemoryPin[] = [];
      for (const rec of encryptedRecords) {
        decryptedPins.push(await recoveredSession.decryptPin(rec));
      }

      const elapsedMs = Math.max(0, performance.now() - startMs);
      setPins(decryptedPins);
      setEncryptedRecordCount(encryptedRecords.length);
      setSessionState("unlocked");
      setPqProof({
        verifiedAt: new Date().toLocaleTimeString(),
        elapsedMs,
        decryptedCount: decryptedPins.length,
        totalRecords: encryptedRecords.length,
        quorumLabels: quorum.map((k) => k.public.label),
      });
      setStatusNotice(
        `3-of-4 PQ recovery succeeded: decrypted ${decryptedPins.length} pins from IndexedDB.`,
      );
    } catch (err) {
      setPqError(
        err instanceof Error ? err.message : "3-of-4 PQ recovery failed.",
      );
    } finally {
      setPqBusy(false);
    }
  };

  const envelopeSizeKb = useMemo(() => {
    if (!recoveryEnvelope) return null;
    const bytes = new TextEncoder().encode(
      JSON.stringify(recoveryEnvelope),
    ).byteLength;
    return (bytes / 1024).toFixed(1);
  }, [recoveryEnvelope]);

  const showPersonalCueBanner =
    !allowPincushion &&
    sessionState === "unlocked" &&
    searchResult.plan.personalCueDetected &&
    cueDismissedForQuery !== rawQuery;

  const showContextLensBar =
    allowPincushion &&
    sessionState === "unlocked" &&
    (searchResult.plan.chips.length > 0 ||
      disabledChipIds.length > 0 ||
      allTimeOverride ||
      datePaddingYears > 0 ||
      llmStatus.state === "applied" ||
      llmStatus.state === "fallback");

  const showColdStartCapture =
    rawQuery.trim().length > 0 &&
    sessionState === "unlocked" &&
    searchResult.plan.suggestedPinTerm !== null &&
    searchResult.plan.activeFacets.length === 0 &&
    searchResult.plan.pendingApprovalFacets.length === 0;

  return (
    <div className="min-h-screen overflow-x-hidden bg-[#07080a] text-slate-100">
      {/* Subtle top ambient gradient */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 h-72 bg-[radial-gradient(ellipse_at_top,rgba(245,158,11,0.08),transparent_65%)]"
      />

      {/* Hidden read-only Obsidian directory picker */}
      <input
        ref={vaultInputRef}
        type="file"
        multiple
        {...({ webkitdirectory: "" } as Record<string, string>)}
        accept=".md,.markdown,text/markdown"
        onChange={handleLoadLocalVault}
        className="hidden"
      />

      {/* Hidden read-only Multi-Agent Ingest folder picker */}
      <input
        ref={ingestFolderInputRef}
        type="file"
        multiple
        {...({ webkitdirectory: "" } as Record<string, string>)}
        onChange={handleSelectIngestFolder}
        className="hidden"
      />

      {/* Hidden CLI Staging Bundle (.json) picker */}
      <input
        ref={ingestBundleInputRef}
        type="file"
        accept=".json,application/json"
        onChange={handleImportStagingBundle}
        className="hidden"
      />

      <div className="relative mx-auto max-w-5xl px-4 py-6 sm:px-6 sm:py-8">
        {/* Header */}
        <header className="flex flex-col gap-4 border-b border-slate-800/80 pb-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              {backHref && (
                <a
                  href={backHref}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0d1016] px-2.5 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-slate-100"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Vault</span>
                </a>
              )}
              <div className="min-w-0">
                <h1 className="truncate text-lg font-semibold tracking-tight text-[#f2eadd] sm:text-xl">
                  Prism Desk · Mnemonic Pincushion
                </h1>
                <p className="mt-0.5 truncate font-mono text-[11px] text-slate-400">
                  DEC-GATE-01 · Tier 1 E2EE Pins × Tier 2 Read-Only Obsidian
                </p>
              </div>
            </div>

            {/* Session status pill + Lock & Zeroize */}
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] font-medium ${
                  sessionState === "unlocked"
                    ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                    : "border-rose-500/35 bg-rose-500/10 text-rose-300"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    sessionState === "unlocked"
                      ? "bg-emerald-400"
                      : "bg-rose-400"
                  }`}
                />
                {sessionState === "unlocked"
                  ? "Unlocked in RAM"
                  : sessionState === "initializing"
                    ? "Initializing…"
                    : "Locked & Zeroized"}
              </span>

              <button
                type="button"
                onClick={handleLockAndZeroize}
                disabled={sessionState !== "unlocked"}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-200 transition-colors hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Lock className="h-3.5 w-3.5" />
                <span>Lock &amp; Zeroize</span>
              </button>
            </div>
          </div>

          {/* Read-Only Obsidian Vault Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-800/80 bg-[#0d1016]/90 px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <FileText className="h-4 w-4 shrink-0 text-amber-400/90" />
              <span className="truncate font-mono text-xs text-slate-300">
                {vaultLabel}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => vaultInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-amber-500/40 hover:text-amber-200"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>Load Local Vault (.md)</span>
              </button>
              <button
                type="button"
                onClick={handleResetToSampleVault}
                disabled={vaultSource === "sample"}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-slate-400 transition-colors hover:border-slate-700 hover:text-slate-200 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reset to Sample Vault</span>
              </button>
            </div>
          </div>

          {/* Subtle Dismissible Status Notice */}
          {statusNotice && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-2 text-xs text-slate-300">
              <span className="min-w-0 break-words">{statusNotice}</span>
              <button
                type="button"
                onClick={() => setStatusNotice(null)}
                aria-label="Dismiss notice"
                className="shrink-0 rounded p-0.5 text-slate-500 hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* 4 Clean Tabs */}
          <nav
            aria-label="Prism Desk sections"
            className="flex flex-wrap gap-1.5 pt-1"
          >
            <button
              type="button"
              onClick={() => setActiveTab("search")}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors sm:text-sm ${
                activeTab === "search"
                  ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                  : "border-transparent bg-transparent text-slate-400 hover:bg-slate-900 hover:text-slate-200"
              }`}
            >
              <Search className="h-3.5 w-3.5" />
              <span>Search</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("pins")}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors sm:text-sm ${
                activeTab === "pins"
                  ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                  : "border-transparent bg-transparent text-slate-400 hover:bg-slate-900 hover:text-slate-200"
              }`}
            >
              <Pin className="h-3.5 w-3.5" />
              <span>Timeline Pins</span>
              <span className="rounded-full bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                {sessionState === "unlocked"
                  ? pins.length
                  : encryptedRecordCount}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("ingest")}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors sm:text-sm ${
                activeTab === "ingest"
                  ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                  : "border-transparent bg-transparent text-slate-400 hover:bg-slate-900 hover:text-slate-200"
              }`}
            >
              <FileUp className="h-3.5 w-3.5" />
              <span>Ingest</span>
              {pendingCandidates.length > 0 && (
                <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-200">
                  {pendingCandidates.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("lan-pq")}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors sm:text-sm ${
                activeTab === "lan-pq"
                  ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                  : "border-transparent bg-transparent text-slate-400 hover:bg-slate-900 hover:text-slate-200"
              }`}
            >
              <Cpu className="h-3.5 w-3.5" />
              <span>Local LAN &amp; 3-of-4 PQ</span>
              {(recoveryEnvelope || llmConfig.enabled) && (
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              )}
            </button>
          </nav>
        </header>

        {/* TAB 1: SEARCH (PRISM DESK) */}
        {activeTab === "search" && (
          <main className="mt-6 space-y-4">
            {/* Search Input + Default-OFF + Pincushion Toggle */}
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={rawQuery}
                  onChange={(e) => handleQueryChange(e.target.value)}
                  placeholder='Search your vault (e.g. "when I moved to Austin", "Hopf hollow center")…'
                  aria-label="Search Obsidian vault"
                  className="w-full rounded-xl border border-slate-800 bg-[#0d1016] py-3 pr-9 pl-10 text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-500/50 focus:outline-none"
                />
                {rawQuery && (
                  <button
                    type="button"
                    onClick={() => handleQueryChange("")}
                    aria-label="Clear search query"
                    className="absolute top-1/2 right-3 -translate-y-1/2 rounded p-0.5 text-slate-500 hover:text-slate-200"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              <button
                type="button"
                aria-pressed={allowPincushion}
                onClick={() => {
                  if (sessionState !== "unlocked") {
                    setStatusNotice(
                      "Tier 1 Pincushion is locked & zeroized. Unlock or recover via 3-of-4 PQ to consult timeline pins.",
                    );
                    return;
                  }
                  const next = !allowPincushion;
                  setAllowPincushion(next);
                  setConsultOnceActive(false);
                  if (!next) {
                    setApprovedExplicitPinIds([]);
                  }
                }}
                className={`inline-flex shrink-0 items-center justify-center gap-2 rounded-xl border px-4 py-3 text-xs font-semibold transition-colors sm:text-sm ${
                  allowPincushion && sessionState === "unlocked"
                    ? "border-amber-400/50 bg-amber-500/15 text-amber-200 shadow-[0_0_20px_rgba(245,158,11,0.12)]"
                    : "border-slate-700/90 bg-[#0d1016] text-slate-300 hover:border-slate-600 hover:text-slate-100"
                }`}
              >
                <Pin className="h-4 w-4" />
                <span>+ Pincushion</span>
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                    allowPincushion && sessionState === "unlocked"
                      ? "bg-amber-400/20 text-amber-200"
                      : "bg-slate-800 text-slate-400"
                  }`}
                >
                  {allowPincushion && sessionState === "unlocked"
                    ? "ON"
                    : "OFF"}
                </span>
              </button>
            </div>

            {/* Example Quick-Query Pills */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[11px] text-slate-500">
                Try:
              </span>
              {EXAMPLE_QUERIES.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => handleQueryChange(example)}
                  className="rounded-full border border-slate-800 bg-[#0d1016] px-3 py-1 text-xs text-slate-300 transition-colors hover:border-amber-500/40 hover:text-amber-200"
                >
                  &ldquo;{example}&rdquo;
                </button>
              ))}
            </div>

            {/* Inline Personal Cue Gate (when + Pincushion is OFF) */}
            {showPersonalCueBanner && (
              <div className="flex flex-col gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-2.5">
                  <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                  <p className="text-xs leading-relaxed text-amber-100 sm:text-sm">
                    Personal timeline cue detected — Consult Pincushion?
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setAllowPincushion(true);
                      setConsultOnceActive(true);
                    }}
                    className="rounded-lg border border-amber-400/50 bg-amber-400/20 px-3 py-1.5 text-xs font-semibold text-amber-100 transition-colors hover:bg-amber-400/30"
                  >
                    Consult Once
                  </button>
                  <button
                    type="button"
                    onClick={() => setCueDismissedForQuery(rawQuery)}
                    className="rounded-lg border border-amber-500/25 bg-transparent px-3 py-1.5 text-xs font-medium text-amber-200/80 transition-colors hover:bg-amber-500/10"
                  >
                    Skip
                  </button>
                </div>
              </div>
            )}

            {/* Pre-Flight Approval Banner for Explicit-Approve Pins */}
            {allowPincushion &&
              sessionState === "unlocked" &&
              searchResult.plan.pendingApprovalFacets.length > 0 && (
                <div className="space-y-2.5">
                  {searchResult.plan.pendingApprovalFacets.map((facet) => (
                    <div
                      key={facet.pinId}
                      className="flex flex-col gap-3 rounded-xl border border-amber-500/40 bg-[#14110b] p-4 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400" />
                          <span className="text-sm font-semibold text-amber-200">
                            Explicit-Approve Pin Matched: {facet.chapter}
                          </span>
                          <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] text-amber-300">
                            Held back until approved
                          </span>
                        </div>
                        <p className="break-words font-mono text-xs text-slate-300">
                          Dates:{" "}
                          {formatPinDateRange(facet.startDate, facet.endDate)}
                          {facet.aliases.length > 0 &&
                            ` · Aliases: ${facet.aliases.join(", ")}`}
                          {facet.tags.length > 0 &&
                            ` · Tags: ${facet.tags.map((t) => `#${t}`).join(" ")}`}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setApprovedExplicitPinIds((prev) =>
                            prev.includes(facet.pinId)
                              ? prev
                              : [...prev, facet.pinId],
                          )
                        }
                        className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-500/20 px-3.5 py-2 text-xs font-semibold text-amber-100 transition-colors hover:bg-amber-500/30"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>Approve for this search</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}

            {/* Context Lens Bar ("Show Your Work") */}
            {showContextLensBar && (
              <div className="rounded-xl border border-slate-800/90 bg-[#0d1016] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-medium uppercase tracking-wider text-slate-400">
                    Context Lens · Show Your Work
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setDatePaddingYears((prev) => (prev === 1 ? 0 : 1))
                      }
                      disabled={allTimeOverride}
                      className={`rounded-md border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors disabled:opacity-40 ${
                        datePaddingYears > 0 && !allTimeOverride
                          ? "border-amber-400/50 bg-amber-500/15 text-amber-200"
                          : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600"
                      }`}
                    >
                      ±1 yr
                    </button>
                    <button
                      type="button"
                      onClick={() => setAllTimeOverride((prev) => !prev)}
                      className={`rounded-md border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors ${
                        allTimeOverride
                          ? "border-sky-400/50 bg-sky-500/15 text-sky-200"
                          : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600"
                      }`}
                    >
                      All time
                    </button>
                    <button
                      type="button"
                      onClick={handleResetFullVaultSearch}
                      className="rounded-md border border-slate-800 bg-slate-950 px-2.5 py-1 text-[11px] font-medium text-slate-400 transition-colors hover:border-slate-700 hover:text-slate-200"
                    >
                      Search full vault
                    </button>
                  </div>
                </div>

                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  {searchResult.plan.chips.map((chip) => (
                    <span
                      key={chip.id}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-100"
                    >
                      <span className="truncate">
                        📌 {chip.pinChapter} → {chip.label}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setDisabledChipIds((prev) =>
                            prev.includes(chip.id) ? prev : [...prev, chip.id],
                          )
                        }
                        aria-label={`Remove ${chip.pinChapter} ${chip.kind} filter`}
                        className="shrink-0 rounded p-0.5 text-amber-300/80 hover:bg-amber-400/20 hover:text-amber-100"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}

                  {allTimeOverride && (
                    <span className="inline-flex items-center gap-1 rounded-lg border border-sky-500/35 bg-sky-500/10 px-2.5 py-1 font-mono text-xs text-sky-200">
                      Date window stripped (All time)
                    </span>
                  )}

                  {llmStatus.state === "applied" &&
                    llmStatus.extraTerms.length > 0 && (
                      <span className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 font-mono text-xs break-words text-emerald-200">
                        <Cpu className="h-3 w-3 shrink-0" />
                        <span className="break-words">
                          LAN LLM ({llmStatus.model}) → +
                          {llmStatus.extraTerms.join(", ")}
                        </span>
                      </span>
                    )}

                  {llmStatus.state === "fallback" && llmStatus.message && (
                    <span className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-[11px] break-words text-slate-400">
                      <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" />
                      <span className="break-words">{llmStatus.message}</span>
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Passive Cold-Start Capture */}
            {showColdStartCapture && searchResult.plan.suggestedPinTerm && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-[#0d1016]/70 px-3.5 py-2.5">
                <span className="text-xs text-slate-400">
                  No timeline pin matched this query yet.
                </span>
                <button
                  type="button"
                  onClick={() =>
                    handleColdStartPinCapture(
                      searchResult.plan.suggestedPinTerm!,
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-500/20"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>
                    Pin &ldquo;{searchResult.plan.suggestedPinTerm}&rdquo; to
                    timeline?
                  </span>
                </button>
              </div>
            )}

            {/* Latency & 3-Lane Telemetry Strip */}
            {rawQuery.trim().length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/70 pb-2.5 font-mono text-xs text-slate-400">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-slate-200">
                    {searchResult.hits.length}{" "}
                    {searchResult.hits.length === 1 ? "result" : "results"}
                  </span>
                  <span className="text-slate-600">·</span>
                  <span>
                    {searchResult.elapsedMs.toFixed(1)} ms · 3-lane RRF
                  </span>
                  {searchResult.autoPromotedBroad && (
                    <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-300">
                      Broad auto-promoted
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3 text-[11px]">
                  <span>
                    Scoped:{" "}
                    <strong className="text-amber-300">
                      {searchResult.laneCounts.scoped}
                    </strong>
                  </span>
                  <span>
                    Unscoped Entity:{" "}
                    <strong className="text-sky-300">
                      {searchResult.laneCounts["unscoped-entity"]}
                    </strong>
                  </span>
                  <span>
                    Broad:{" "}
                    <strong className="text-slate-200">
                      {searchResult.laneCounts["broad-raw"]}
                    </strong>
                  </span>
                </div>
              </div>
            )}

            {/* Results List */}
            {rawQuery.trim().length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 bg-[#0d1016]/50 px-5 py-10 text-center">
                <p className="text-sm font-medium text-slate-200">
                  Local-first search across {obsidianIndex.size()} read-only
                  Obsidian notes
                </p>
                <p className="mx-auto mt-1.5 max-w-lg text-xs leading-relaxed text-slate-400">
                  <strong className="text-slate-300">+ Pincushion</strong>{" "}
                  starts OFF by default (DEC-GATE-01). Try a quick query above
                  to see inline personal-cue gating, removable Context Lens
                  chips, and 3-lane Reciprocal Rank Fusion.
                </p>
              </div>
            ) : searchResult.hits.length === 0 ? (
              <div className="rounded-xl border border-slate-800/80 bg-[#0d1016] px-5 py-8 text-center">
                <p className="text-sm font-medium text-slate-200">
                  No matching notes found for &ldquo;{rawQuery}&rdquo;
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  Try toggling + Pincushion, widening with ±1 yr, or switching
                  to All time.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {searchResult.hits.map((hit) => (
                  <NoteHitCard key={hit.note.path} hit={hit} />
                ))}
              </div>
            )}

            {/* Expandable Outside-Timeframe Band */}
            {searchResult.outsideWindowHits.length > 0 && (
              <div className="rounded-xl border border-slate-800/90 bg-[#0d1016]">
                <button
                  type="button"
                  onClick={() => setShowOutsideWindow((prev) => !prev)}
                  className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs font-medium text-amber-200 transition-colors hover:bg-slate-900/60 sm:text-sm"
                >
                  <span className="flex items-center gap-2">
                    {showOutsideWindow ? (
                      <ChevronDown className="h-4 w-4 shrink-0 text-amber-400" />
                    ) : (
                      <ChevronRight className="h-4 w-4 shrink-0 text-amber-400" />
                    )}
                    <span>
                      {searchResult.outsideWindowHits.length} more{" "}
                      {searchResult.outsideWindowHits.length === 1
                        ? "match"
                        : "matches"}{" "}
                      outside timeframe (retrospectives &amp; evergreen)
                    </span>
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">
                    {showOutsideWindow ? "Hide" : "Expand"}
                  </span>
                </button>

                {showOutsideWindow && (
                  <div className="space-y-3 border-t border-slate-800/80 p-3.5">
                    {searchResult.outsideWindowHits.map((hit) => (
                      <NoteHitCard
                        key={`outside-${hit.note.path}`}
                        hit={hit}
                        outsideWindow
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </main>
        )}

        {/* TAB 2: TIMELINE PINS (LAYER 1 E2EE) */}
        {activeTab === "pins" && (
          <main className="mt-6 space-y-5">
            {sessionState !== "unlocked" ? (
              <section className="rounded-xl border border-rose-500/30 bg-[#120c0e] p-6 text-center">
                <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full border border-rose-500/30 bg-rose-500/10 text-rose-300">
                  <Lock className="h-5 w-5" />
                </div>
                <h2 className="mt-3 text-base font-semibold text-slate-100">
                  Tier 1 Memory Vault Locked &amp; Zeroized
                </h2>
                <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-slate-400">
                  All plaintext pins and MVMK key material have been wiped from
                  RAM.{" "}
                  <span className="font-mono text-slate-200">
                    {encryptedRecordCount} encrypted{" "}
                    {encryptedRecordCount === 1 ? "record" : "records"}
                  </span>{" "}
                  (AES-256-GCM) remain sealed in IndexedDB.
                </p>

                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => void startFreshUnlockedSession()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/25"
                  >
                    <Unlock className="h-3.5 w-3.5" />
                    <span>Unlock New Session</span>
                  </button>

                  {recoveryEnvelope && pqKeypairs.length >= 3 ? (
                    <button
                      type="button"
                      onClick={() => void handleRunLivePqRecovery()}
                      disabled={pqBusy}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-4 py-2 text-xs font-semibold text-amber-200 transition-colors hover:bg-amber-500/25 disabled:opacity-50"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      <span>Recover via 3-of-4</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setActiveTab("lan-pq")}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-300 transition-colors hover:border-slate-600 hover:text-slate-100"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      <span>Recover via 3-of-4 (Set up in Local LAN &amp; PQ)</span>
                    </button>
                  )}
                </div>
              </section>
            ) : (
              <>
                {/* Top bar: count + Export Markdown */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/80 bg-[#0d1016] px-4 py-3">
                  <div className="flex items-center gap-2 text-xs text-slate-300">
                    <Database className="h-4 w-4 shrink-0 text-emerald-400" />
                    <span>
                      <strong className="text-slate-100">{pins.length}</strong>{" "}
                      pins unlocked in RAM ·{" "}
                      <span className="font-mono text-slate-400">
                        {encryptedRecordCount} AES-256-GCM records in IndexedDB
                      </span>
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleExportMarkdown}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-amber-500/40 hover:text-amber-200"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Export Markdown</span>
                  </button>
                </div>

                {/* Structured Pin Creator / Editor */}
                <form
                  onSubmit={handleSavePin}
                  className="rounded-xl border border-slate-800/90 bg-[#0d1016] p-4 sm:p-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-[#f2eadd]">
                      {editingPinId
                        ? "Edit Timeline Pin"
                        : "Add Structured Timeline Pin"}
                    </h2>
                    {editingPinId && (
                      <button
                        type="button"
                        onClick={resetPinForm}
                        className="text-xs text-slate-400 hover:text-slate-200"
                      >
                        Cancel edit
                      </button>
                    )}
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <label className="block font-mono text-[11px] text-slate-400">
                        Chapter *
                      </label>
                      <input
                        type="text"
                        required
                        value={draftChapter}
                        onChange={(e) => setDraftChapter(e.target.value)}
                        placeholder="e.g. Austin Era, Tokyo Sabbatical, Interfractal Build"
                        className="mt-1 w-full rounded-lg border border-slate-800 bg-[#07080a] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-amber-500/50 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block font-mono text-[11px] text-slate-400">
                        Start Date (YYYY or YYYY-MM or YYYY-MM-DD)
                      </label>
                      <input
                        type="text"
                        value={draftStartDate}
                        onChange={(e) => setDraftStartDate(e.target.value)}
                        placeholder="2021-06"
                        className="mt-1 w-full rounded-lg border border-slate-800 bg-[#07080a] px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-amber-500/50 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block font-mono text-[11px] text-slate-400">
                        End Date (optional)
                      </label>
                      <input
                        type="text"
                        value={draftEndDate}
                        onChange={(e) => setDraftEndDate(e.target.value)}
                        placeholder="2023-04"
                        className="mt-1 w-full rounded-lg border border-slate-800 bg-[#07080a] px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-amber-500/50 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block font-mono text-[11px] text-slate-400">
                        Aliases (comma-separated)
                      </label>
                      <input
                        type="text"
                        value={draftAliases}
                        onChange={(e) => setDraftAliases(e.target.value)}
                        placeholder="Maya, Zilker, Apollo"
                        className="mt-1 w-full rounded-lg border border-slate-800 bg-[#07080a] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-amber-500/50 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="block font-mono text-[11px] text-slate-400">
                        Tags (comma-separated)
                      </label>
                      <input
                        type="text"
                        value={draftTags}
                        onChange={(e) => setDraftTags(e.target.value)}
                        placeholder="austin, relocation, startup"
                        className="mt-1 w-full rounded-lg border border-slate-800 bg-[#07080a] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-amber-500/50 focus:outline-none"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block font-mono text-[11px] text-slate-400">
                        Sensitivity Class (DEC-GATE-01)
                      </label>
                      <div className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
                        {(
                          [
                            {
                              value: "core-timeline",
                              title: "Core-Timeline",
                              desc: "Coarse facets eligible when + Pincushion is ON.",
                            },
                            {
                              value: "explicit-approve",
                              title: "Explicit-Approve",
                              desc: "Held back until you approve per search.",
                            },
                            {
                              value: "vault-only-never-prompt",
                              title: "Vault-Only (Never Prompt)",
                              desc: "Hard-barred from query planner & LLMs.",
                            },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => setDraftSensitivity(opt.value)}
                            className={`rounded-lg border p-2.5 text-left transition-colors ${
                              draftSensitivity === opt.value
                                ? "border-amber-400/50 bg-amber-500/10"
                                : "border-slate-800 bg-[#07080a] hover:border-slate-700"
                            }`}
                          >
                            <div className="text-xs font-semibold text-slate-100">
                              {opt.title}
                            </div>
                            <div className="mt-0.5 text-[11px] leading-snug text-slate-400">
                              {opt.desc}
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="sm:col-span-2">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <label className="font-mono text-[11px] text-slate-400">
                          Private Anchor Note
                        </label>
                        <span className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                          <ShieldCheck className="h-3 w-3" />
                          Prose never enters query planning or LLM bridges
                        </span>
                      </div>
                      <textarea
                        rows={2}
                        value={draftAnchorNote}
                        onChange={(e) => setDraftAnchorNote(e.target.value)}
                        placeholder="Private personal context stored strictly encrypted in Tier 1…"
                        className="mt-1.5 w-full rounded-lg border border-slate-800 bg-[#07080a] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:border-amber-500/50 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="mt-4 flex justify-end">
                    <button
                      type="submit"
                      disabled={savingPin || !draftChapter.trim()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-500/20 px-4 py-2 text-xs font-semibold text-amber-100 transition-colors hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>
                        {savingPin
                          ? "Encrypting…"
                          : editingPinId
                            ? "Update Encrypted Pin"
                            : "Encrypt & Save Pin"}
                      </span>
                    </button>
                  </div>
                </form>

                {/* Unlocked Pins List */}
                <section className="space-y-3">
                  {pins.map((pin) => (
                    <article
                      key={pin.id}
                      className="rounded-xl border border-slate-800/90 bg-[#0d1016] p-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="break-words text-sm font-semibold text-slate-100">
                              {pin.chapter}
                            </h3>
                            <span
                              className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium ${sensitivityBadgeClass(pin.sensitivity)}`}
                            >
                              {formatSensitivityLabel(pin.sensitivity)}
                            </span>
                          </div>
                          <p className="mt-1 font-mono text-xs text-slate-400">
                            {formatPinDateRange(pin.startDate, pin.endDate)}
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleEditPin(pin)}
                            aria-label={`Edit ${pin.chapter}`}
                            className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-400 transition-colors hover:border-slate-700 hover:text-slate-100"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeletePin(pin.id)}
                            aria-label={`Delete ${pin.chapter}`}
                            className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-400 transition-colors hover:border-rose-500/40 hover:text-rose-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {(pin.aliases.length > 0 || pin.tags.length > 0) && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                          {pin.aliases.map((alias) => (
                            <span
                              key={`a-${alias}`}
                              className="rounded-md border border-slate-700/80 bg-slate-900 px-2 py-0.5 text-xs text-slate-300"
                            >
                              {alias}
                            </span>
                          ))}
                          {pin.tags.map((tag) => (
                            <span
                              key={`t-${tag}`}
                              className="rounded-md border border-slate-800 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-400"
                            >
                              #{tag}
                            </span>
                          ))}
                        </div>
                      )}

                      {pin.anchorNote && (
                        <p className="mt-2.5 break-words rounded-lg border border-slate-800/70 bg-[#07080a] px-3 py-2 text-xs leading-relaxed text-slate-400">
                          {pin.anchorNote}
                        </p>
                      )}
                    </article>
                  ))}
                </section>
              </>
            )}
          </main>
        )}

        {/* TAB 3: MULTI-AGENT DOCUMENT & TRANSCRIPT INGEST WORKBENCH */}
        {activeTab === "ingest" && (
          <main className="mt-6 space-y-5">
            {/* Card 1: Source Intake */}
            <section className="rounded-xl border border-slate-800/90 bg-[#0d1016] p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="flex items-center gap-2 text-sm font-semibold text-[#f2eadd] sm:text-base">
                    <Layers className="h-4 w-4 shrink-0 text-amber-400" />
                    <span>Source Intake · Docs &amp; Transcripts</span>
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    Load Markdown notes, plain text, VTT/SRT transcripts, or
                    JSON exports read-only into RAM, or import a pre-staged CLI
                    bundle. Directories{" "}
                    <code className="font-mono text-slate-300">.git/</code>,{" "}
                    <code className="font-mono text-slate-300">.obsidian/</code>
                    , and{" "}
                    <code className="font-mono text-slate-300">
                      node_modules/
                    </code>{" "}
                    are automatically skipped.
                  </p>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => ingestFolderInputRef.current?.click()}
                  disabled={ingestRunning}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/45 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-100 transition-colors hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    Select Folder of Docs &amp; Transcripts (.md, .txt, .vtt,
                    .srt, .json)
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => ingestBundleInputRef.current?.click()}
                  disabled={ingestRunning}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-amber-500/40 hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Upload className="h-3.5 w-3.5 shrink-0" />
                  <span>Import CLI Staging Bundle (.json)</span>
                </button>
              </div>

              {ingestFolderLabel && (
                <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                  <span className="min-w-0 break-words font-mono">
                    Queued read-only: {ingestFolderLabel}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setIngestFiles([]);
                      setIngestFolderLabel(null);
                    }}
                    disabled={ingestRunning}
                    className="shrink-0 rounded border border-emerald-500/30 px-2 py-0.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
                  >
                    Clear files
                  </button>
                </div>
              )}

              {/* Copyable CLI one-liner for huge folders */}
              <div className="mt-4 rounded-lg border border-slate-800/90 bg-[#07080a] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[11px] text-slate-400">
                    Large archive? Run the local CLI &amp; import the staging
                    bundle:
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyCliCommand()}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-300 transition-colors hover:border-amber-500/40 hover:text-amber-200"
                  >
                    {cliCopied ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-400" />
                        <span className="text-emerald-300">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>Copy CLI</span>
                      </>
                    )}
                  </button>
                </div>
                <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-amber-200/90">
                  {INGEST_CLI_COMMAND}
                </pre>
              </div>
            </section>

            {/* Card 2: 3-Agent Pipeline Controls (DEC-GATE-01) */}
            <section className="rounded-xl border border-slate-800/90 bg-[#0d1016] p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="flex items-center gap-2 text-sm font-semibold text-[#f2eadd] sm:text-base">
                    <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
                    <span>3-Agent Pipeline Controls (DEC-GATE-01)</span>
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    Extraction never writes directly to Tier 1. All candidates
                    stage in RAM for explicit review &amp; AES-256-GCM commit.
                  </p>
                </div>
              </div>

              <div className="mt-4 space-y-3">
                {/* Agent 1: Always ON */}
                <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-slate-800 bg-[#07080a] p-3.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-slate-100">
                        Agent 1 · Local Deterministic Scanner &amp; PII/Custody
                        Guard
                      </span>
                      <span className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300">
                        Always ON
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-slate-400">
                      Parses dates, headings, speakers, and tags locally;
                      automatically flags SSNs, private keys, and medical/legal
                      notes as{" "}
                      <span className="font-mono text-rose-300">
                        Local-Only
                      </span>
                      .
                    </p>
                  </div>
                </div>

                {/* Agent 2: Local LAN LLM */}
                <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-slate-800 bg-[#07080a] p-3.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-slate-100">
                        Agent 2 · Local LAN LLM Extractor
                      </span>
                      {llmConfig.enabled && lanUrlCheck.allowed ? (
                        <span className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-300">
                          Local LAN Ready
                        </span>
                      ) : (
                        <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] font-medium text-slate-400">
                          Offline -&gt; Deterministic Fallback
                        </span>
                      )}
                    </div>
                    <p className="mt-1 break-all font-mono text-[11px] text-slate-400">
                      Synced with Local LAN config: {llmConfig.baseUrl} ·{" "}
                      {llmConfig.model}
                    </p>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={llmConfig.enabled}
                    onClick={() =>
                      setLlmConfig((prev) => ({
                        ...prev,
                        enabled: !prev.enabled,
                      }))
                    }
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                      llmConfig.enabled
                        ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                        : "border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-600"
                    }`}
                  >
                    <span>{llmConfig.enabled ? "ON" : "OFF"}</span>
                  </button>
                </div>

                {/* Agent 3: Optional Clef Synthesizer (Default OFF) */}
                <div className="rounded-lg border border-slate-800 bg-[#07080a] p-3.5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-slate-100">
                          Agent 3 · Optional Clef Synthesizer
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium ${
                            clefEnabled
                              ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                              : "border-slate-700 bg-slate-900 text-slate-400"
                          }`}
                        >
                          {clefEnabled ? "Opt-In Active" : "Default OFF"}
                        </span>
                        {clefEnabled && (
                          <span
                            className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium ${
                              clefUrlCheck.allowed
                                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                                : clefAllowRemote
                                  ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                                  : "border-rose-500/40 bg-rose-500/15 text-rose-300"
                            }`}
                          >
                            {clefUrlCheck.allowed
                              ? "Local LAN Endpoint"
                              : clefAllowRemote
                                ? "Remote Opt-In"
                                : "Remote Blocked"}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-slate-400">
                        Synthesizes and deduplicates cross-document chapter
                        timelines via your Clef endpoint. Optional API key lives
                        strictly in session RAM and is wiped on{" "}
                        <span className="text-rose-300">Lock &amp; Zeroize</span>
                        .
                      </p>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={clefEnabled}
                      onClick={() => setClefEnabled((prev) => !prev)}
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                        clefEnabled
                          ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                          : "border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-600"
                      }`}
                    >
                      <span>{clefEnabled ? "Enabled" : "Disabled"}</span>
                    </button>
                  </div>

                  {/* Security guarantee badge */}
                  <div className="mt-3 flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[11px] leading-relaxed text-emerald-200">
                    <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    <span>
                      Local-Only &amp; Vault-Only chunks are hard-blocked from
                      any remote endpoint; remaining text is redacted before
                      remote synthesis.
                    </span>
                  </div>

                  {clefEnabled && (
                    <div className="mt-3 space-y-3">
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="sm:col-span-2">
                          <label
                            htmlFor="ingest-clef-endpoint"
                            className="block font-mono text-[11px] text-slate-400"
                          >
                            Clef Endpoint URL (defaults to Local LAN)
                          </label>
                          <input
                            id="ingest-clef-endpoint"
                            type="url"
                            value={clefEndpoint}
                            onChange={(e) => setClefEndpoint(e.target.value)}
                            placeholder="http://localhost:3100/v1/chat/completions"
                            className="mt-1 w-full rounded-lg border border-slate-800 bg-[#0d1016] px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-amber-500/50 focus:outline-none"
                          />
                        </div>

                        <div>
                          <label
                            htmlFor="ingest-clef-model"
                            className="block font-mono text-[11px] text-slate-400"
                          >
                            Clef Model
                          </label>
                          <input
                            id="ingest-clef-model"
                            type="text"
                            value={clefModel}
                            onChange={(e) => setClefModel(e.target.value)}
                            placeholder="clef-default"
                            className="mt-1 w-full rounded-lg border border-slate-800 bg-[#0d1016] px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-amber-500/50 focus:outline-none"
                          />
                        </div>

                        <div>
                          <label
                            htmlFor="ingest-clef-api-key"
                            className="block font-mono text-[11px] text-slate-400"
                          >
                            Clef API Key (Optional · Session-Only)
                          </label>
                          <input
                            id="ingest-clef-api-key"
                            type="password"
                            autoComplete="off"
                            value={clefApiKey}
                            onChange={(e) => setClefApiKey(e.target.value)}
                            placeholder="Optional bearer token…"
                            className="mt-1 w-full rounded-lg border border-slate-800 bg-[#0d1016] px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-amber-500/50 focus:outline-none"
                          />
                        </div>
                      </div>

                      {/* Explicit Remote Clef Endpoint Opt-In when non-LAN URL is entered */}
                      {!clefUrlCheck.allowed && (
                        <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-100">
                          <input
                            type="checkbox"
                            checked={clefAllowRemote}
                            onChange={(e) =>
                              setClefAllowRemote(e.target.checked)
                            }
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-amber-400"
                          />
                          <span className="min-w-0 break-words leading-relaxed">
                            <strong className="font-semibold text-amber-200">
                              Allow Remote Clef Endpoint
                            </strong>{" "}
                            — Non-LAN URL detected. Check to explicitly permit
                            redacted, non-sensitive chunks to be sent to this
                            remote Clef host.{" "}
                            <span className="font-mono text-rose-200">
                              Local-Only &amp; Vault-Only
                            </span>{" "}
                            chunks remain hard-blocked.
                          </span>
                        </label>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Run Button & Live Progress */}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => void handleRunIngestPipeline()}
                  disabled={ingestRunning || ingestFiles.length === 0}
                  className="inline-flex items-center gap-2 rounded-lg border border-amber-400/50 bg-amber-500/20 px-4 py-2.5 text-xs font-semibold text-amber-100 transition-colors hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {ingestRunning ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {ingestRunning
                      ? "Running Multi-Agent Ingestion…"
                      : "Run Multi-Agent Ingestion"}
                  </span>
                </button>

                {ingestFiles.length === 0 && (
                  <span className="font-mono text-[11px] text-slate-500">
                    Select a folder above to run in-browser, or import a CLI
                    bundle.
                  </span>
                )}
              </div>

              {ingestError && (
                <div className="mt-3.5 flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                  <span className="min-w-0 break-words">{ingestError}</span>
                </div>
              )}

              {/* Live Progress Bar */}
              {ingestProgress && (
                <div className="mt-4 rounded-lg border border-slate-800 bg-[#07080a] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                    <span className="uppercase tracking-wider text-amber-300">
                      {ingestProgress.stage}
                    </span>
                    <span className="text-slate-400">
                      {ingestProgress.completed}/{ingestProgress.total}
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full rounded-full bg-amber-400 transition-all duration-200"
                      style={{
                        width: `${
                          ingestProgress.total > 0
                            ? Math.min(
                                100,
                                Math.round(
                                  (ingestProgress.completed /
                                    ingestProgress.total) *
                                    100,
                                ),
                              )
                            : ingestProgress.stage === "done"
                              ? 100
                              : 15
                        }%`,
                      }}
                    />
                  </div>
                  <p className="mt-1.5 break-words text-xs text-slate-300">
                    {ingestProgress.message}
                  </p>
                </div>
              )}

              {/* Pipeline Stats Summary */}
              {ingestStats && (
                <div className="mt-4 space-y-2 rounded-lg border border-slate-800/90 bg-[#07080a] p-3.5">
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                    <div>
                      <div className="font-mono text-[10px] uppercase text-slate-500">
                        Files Scanned
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-semibold text-slate-100">
                        {ingestStats.filesScanned}
                      </div>
                    </div>
                    <div>
                      <div className="font-mono text-[10px] uppercase text-slate-500">
                        Blocked from Remote
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-semibold text-rose-300">
                        {ingestStats.chunksBlockedFromRemote}
                      </div>
                    </div>
                    <div>
                      <div className="font-mono text-[10px] uppercase text-slate-500">
                        Local LAN Chunks
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-semibold text-sky-300">
                        {ingestStats.localLlmChunksProcessed}
                      </div>
                    </div>
                    <div>
                      <div className="font-mono text-[10px] uppercase text-slate-500">
                        Clef Used
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-semibold text-amber-300">
                        {ingestStats.clefUsed ? "Yes" : "No"}
                      </div>
                    </div>
                    <div>
                      <div className="font-mono text-[10px] uppercase text-slate-500">
                        Elapsed
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-semibold text-slate-200">
                        {ingestStats.elapsedMs.toFixed(0)} ms
                      </div>
                    </div>
                  </div>
                  {ingestStats.clefFallbackReason && (
                    <p className="border-t border-slate-800/70 pt-2 font-mono text-[11px] break-words text-slate-400">
                      Clef note: {ingestStats.clefFallbackReason}
                    </p>
                  )}
                </div>
              )}
            </section>

            {/* Card 3: Staged Candidate Review Queue (DEC-GATE-01: Extraction ≠ Commit) */}
            <section className="rounded-xl border border-slate-800/90 bg-[#0d1016] p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#f2eadd] sm:text-base">
                    <FileUp className="h-4 w-4 shrink-0 text-amber-400" />
                    <span>Staged Candidate Review Queue</span>
                    <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                      {pendingCandidates.length} pending
                    </span>
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    DEC-GATE-01: Extraction ≠ Commit. Review sensitivity
                    classification before encrypting each pin with your Tier 1
                    MVMK.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleApproveAllPending()}
                    disabled={
                      pendingCandidates.length === 0 ||
                      approvingAll ||
                      sessionState !== "unlocked"
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>
                      {approvingAll ? "Encrypting All…" : "Approve All Pending"}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={handleClearQueue}
                    disabled={stagedCandidates.length === 0 || approvingAll}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-400 transition-colors hover:border-slate-700 hover:text-slate-200 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Clear Queue</span>
                  </button>
                </div>
              </div>

              {sessionState !== "unlocked" && pendingCandidates.length > 0 && (
                <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                  <span>
                    Tier 1 MVMK session is locked. Unlock a session before
                    approving &amp; encrypting staged pins.
                  </span>
                  <button
                    type="button"
                    onClick={() => void startFreshUnlockedSession()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25"
                  >
                    <Unlock className="h-3 w-3" />
                    <span>Unlock Session</span>
                  </button>
                </div>
              )}

              {pendingCandidates.length === 0 ? (
                <div className="mt-4 rounded-xl border border-dashed border-slate-800 bg-[#07080a]/60 px-4 py-8 text-center">
                  <p className="text-sm font-medium text-slate-300">
                    No pending pin candidates in the staging queue
                  </p>
                  <p className="mx-auto mt-1 max-w-md text-xs text-slate-500">
                    Select a folder of docs or transcripts and run the 3-agent
                    pipeline, or import a{" "}
                    <code className="font-mono text-slate-400">
                      staged-pins.json
                    </code>{" "}
                    CLI bundle to review candidates here.
                  </p>
                </div>
              ) : (
                <div className="mt-4 space-y-3">
                  {pendingCandidates.map((candidate) => {
                    const selectedSensitivity =
                      candidateSensitivityOverrides[candidate.candidateId] ??
                      candidate.suggestedSensitivity;
                    const isApproving =
                      approvingCandidateId === candidate.candidateId;

                    return (
                      <article
                        key={candidate.candidateId}
                        className="rounded-xl border border-slate-800/90 bg-[#07080a] p-4"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <h3 className="break-words text-sm font-semibold text-slate-100">
                                {candidate.chapter}
                              </h3>
                              <span
                                className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium ${extractedByBadgeClass(candidate.extractedBy)}`}
                              >
                                {formatExtractedByLabel(candidate.extractedBy)}
                              </span>
                              {candidate.localOnly && (
                                <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 font-mono text-[10px] font-medium text-rose-200">
                                  <ShieldAlert className="h-3 w-3" />
                                  <span>Local-Only</span>
                                </span>
                              )}
                              <span className="rounded-full border border-slate-800 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-400">
                                {Math.round(candidate.confidence * 100)}% conf
                              </span>
                            </div>

                            <p className="mt-1 font-mono text-xs text-slate-400">
                              {formatPinDateRange(
                                candidate.startDate,
                                candidate.endDate,
                              )}
                            </p>
                          </div>
                        </div>

                        {/* Source filenames */}
                        {candidate.sourcePaths.length > 0 && (
                          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                            {candidate.sourcePaths.map((srcPath) => (
                              <span
                                key={srcPath}
                                className="max-w-full break-all rounded-md border border-slate-800 bg-slate-900/80 px-2 py-0.5 font-mono text-[10px] text-slate-400"
                              >
                                {srcPath}
                              </span>
                            ))}
                          </div>
                        )}

                        {/* Evidence snippet */}
                        {candidate.evidenceSnippet && (
                          <p className="mt-2.5 break-words rounded-lg border border-slate-800/80 bg-[#0d1016] px-3 py-2 text-xs leading-relaxed text-slate-300">
                            {candidate.evidenceSnippet}
                          </p>
                        )}

                        {/* Aliases & Tags */}
                        {(candidate.aliases.length > 0 ||
                          candidate.tags.length > 0) && (
                          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                            {candidate.aliases.map((alias) => (
                              <span
                                key={`cand-a-${alias}`}
                                className="rounded-md border border-slate-700/80 bg-slate-900 px-2 py-0.5 text-xs text-slate-300"
                              >
                                {alias}
                              </span>
                            ))}
                            {candidate.tags.map((tag) => (
                              <span
                                key={`cand-t-${tag}`}
                                className="rounded-md border border-slate-800 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-400"
                              >
                                #{tag}
                              </span>
                            ))}
                          </div>
                        )}

                        {/* Footer controls: editable sensitivity dropdown + Approve & Encrypt / Dismiss */}
                        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-800/70 pt-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <label
                              htmlFor={`sens-${candidate.candidateId}`}
                              className="font-mono text-[11px] text-slate-400"
                            >
                              Sensitivity:
                            </label>
                            <select
                              id={`sens-${candidate.candidateId}`}
                              value={selectedSensitivity}
                              onChange={(e) =>
                                setCandidateSensitivityOverrides((prev) => ({
                                  ...prev,
                                  [candidate.candidateId]: e.target
                                    .value as PinSensitivityClass,
                                }))
                              }
                              className="rounded-lg border border-slate-700 bg-[#0d1016] px-2.5 py-1.5 font-mono text-xs text-slate-200 focus:border-amber-500/50 focus:outline-none"
                            >
                              <option value="core-timeline">
                                Core-Timeline
                              </option>
                              <option value="explicit-approve">
                                Explicit-Approve
                              </option>
                              <option value="vault-only-never-prompt">
                                Vault-Only
                              </option>
                            </select>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                handleDismissCandidate(candidate.candidateId)
                              }
                              disabled={isApproving || approvingAll}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-400 transition-colors hover:border-slate-700 hover:text-slate-200 disabled:opacity-40"
                            >
                              <X className="h-3.5 w-3.5" />
                              <span>Dismiss</span>
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                void handleApproveCandidate(candidate)
                              }
                              disabled={isApproving || approvingAll}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-3.5 py-1.5 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Check className="h-3.5 w-3.5" />
                              <span>
                                {isApproving
                                  ? "Encrypting…"
                                  : "Approve & Encrypt"}
                              </span>
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </main>
        )}

        {/* TAB 4: LOCAL LAN & 3-OF-4 PQ */}
        {activeTab === "lan-pq" && (
          <main className="mt-6 space-y-5">
            {/* Local LAN LLM Query Rewriter */}
            <section className="rounded-xl border border-slate-800/90 bg-[#0d1016] p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-sm font-semibold text-[#f2eadd] sm:text-base">
                    <Cpu className="h-4 w-4 text-amber-400" />
                    <span>Local LAN LLM Query Rewriter</span>
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    Optional OpenAI-compatible local/LAN endpoint (Ollama, LM
                    Studio, vLLM). Receives only approved coarse facets — never{" "}
                    <code className="font-mono text-slate-300">anchorNote</code>{" "}
                    prose or cloud egress.
                  </p>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={llmConfig.enabled}
                  onClick={() =>
                    setLlmConfig((prev) => ({
                      ...prev,
                      enabled: !prev.enabled,
                    }))
                  }
                  className={`inline-flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                    llmConfig.enabled
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
                      : "border-slate-700 bg-slate-900 text-slate-400"
                  }`}
                >
                  <span>{llmConfig.enabled ? "Enabled" : "Disabled"}</span>
                </button>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block font-mono text-[11px] text-slate-400">
                    Base URL (Loopback or RFC1918 LAN only)
                  </label>
                  <input
                    type="url"
                    value={llmConfig.baseUrl}
                    onChange={(e) =>
                      setLlmConfig((prev) => ({
                        ...prev,
                        baseUrl: e.target.value,
                      }))
                    }
                    placeholder="http://localhost:11434/v1"
                    className="mt-1 w-full rounded-lg border border-slate-800 bg-[#07080a] px-3 py-2 font-mono text-xs text-slate-100 focus:border-amber-500/50 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-mono text-[11px] text-slate-400">
                    Model ID
                  </label>
                  <input
                    type="text"
                    value={llmConfig.model}
                    onChange={(e) =>
                      setLlmConfig((prev) => ({
                        ...prev,
                        model: e.target.value,
                      }))
                    }
                    placeholder="llama3.2:3b"
                    className="mt-1 w-full rounded-lg border border-slate-800 bg-[#07080a] px-3 py-2 font-mono text-xs text-slate-100 focus:border-amber-500/50 focus:outline-none"
                  />
                </div>
              </div>

              {/* Live Local LAN Allowlist Status Badge */}
              <div className="mt-3.5 flex flex-wrap items-center gap-2">
                {lanUrlCheck.allowed ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-3 py-1 font-mono text-xs text-emerald-300">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>Local LAN Allowed</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-500/15 px-3 py-1 font-mono text-xs text-rose-300">
                    <ShieldOff className="h-3.5 w-3.5" />
                    <span>Blocked: Cloud Egress Forbidden</span>
                  </span>
                )}
                {!lanUrlCheck.allowed && lanUrlCheck.reason && (
                  <span className="max-w-full break-all text-xs text-rose-300/80">
                    {lanUrlCheck.reason}
                  </span>
                )}
              </div>
            </section>

            {/* Layer 2 Hollow Center 3-of-4 PQ Recovery */}
            <section className="rounded-xl border border-slate-800/90 bg-[#0d1016] p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-sm font-semibold text-[#f2eadd] sm:text-base">
                    <KeyRound className="h-4 w-4 text-amber-400" />
                    <span>Layer 2 Hollow Center · 3-of-4 PQ Recovery</span>
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    Seals the 32-byte{" "}
                    <code className="font-mono text-slate-300">MVMK</code> using
                    GF(2⁸) Shamir 3-of-4 threshold splitting wrapped with hybrid
                    X25519 + ML-KEM-768 and signed with Ed25519 + ML-DSA-65.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => void handleSealMvmkPq()}
                  disabled={pqBusy || sessionState !== "unlocked"}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-500/20 px-3.5 py-2 text-xs font-semibold text-amber-100 transition-colors hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${pqBusy ? "animate-spin" : ""}`}
                  />
                  <span>Generate 4 PQ Keys &amp; Seal MVMK</span>
                </button>
              </div>

              {pqError && (
                <div className="mt-3.5 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                  {pqError}
                </div>
              )}

              {recoveryEnvelope && (
                <div className="mt-4 space-y-4 rounded-xl border border-slate-800 bg-[#07080a] p-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div>
                      <div className="font-mono text-[10px] uppercase text-slate-500">
                        Envelope Fingerprint
                      </div>
                      <div className="mt-0.5 truncate font-mono text-xs text-amber-200">
                        {recoveryEnvelope.payloadAadHash.slice(0, 20)}…
                      </div>
                    </div>
                    <div>
                      <div className="font-mono text-[10px] uppercase text-slate-500">
                        Threshold Policy
                      </div>
                      <div className="mt-0.5 font-mono text-xs text-slate-200">
                        {recoveryEnvelope.policy.thresholdK}-of-
                        {recoveryEnvelope.policy.totalN} · epoch{" "}
                        {recoveryEnvelope.policy.epoch}
                      </div>
                    </div>
                    <div>
                      <div className="font-mono text-[10px] uppercase text-slate-500">
                        Sealed Size
                      </div>
                      <div className="mt-0.5 font-mono text-xs text-slate-200">
                        {envelopeSizeKb} KB ({recoveryEnvelope.version})
                      </div>
                    </div>
                  </div>

                  {/* 4 PQ Chart Keys */}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {pqKeypairs.map((kp) => (
                      <div
                        key={kp.public.chartId}
                        className="flex items-center justify-between rounded-lg border border-slate-800/80 bg-[#0d1016] px-3 py-2"
                      >
                        <span className="text-xs font-medium text-slate-200">
                          {kp.public.label}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          fp:{kp.public.fingerprint}
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* Actions: Download & Test 3-of-4 Live Recovery */}
                  <div className="flex flex-wrap items-center gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextFile(
                          `pincushion-pq-recovery-${recoveryEnvelope.vaultId.slice(0, 8)}.json`,
                          JSON.stringify(recoveryEnvelope, null, 2),
                          "application/json;charset=utf-8",
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600 hover:text-slate-100"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Download Recovery Envelope (.json)</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleRunLivePqRecovery()}
                      disabled={pqBusy}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/25 disabled:opacity-40"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      <span>Test 3-of-4 Live Recovery</span>
                    </button>
                  </div>
                </div>
              )}

              {pqProof && (
                <div className="mt-4 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-emerald-200">
                    <Check className="h-4 w-4 shrink-0 text-emerald-400" />
                    <span>
                      3-of-4 Live Recovery Verified ({pqProof.verifiedAt})
                    </span>
                  </div>
                  <p className="mt-1 font-mono text-[11px] leading-relaxed text-emerald-100/80">
                    Zeroized active MVMK in RAM → Reconstructed key in{" "}
                    {pqProof.elapsedMs.toFixed(1)} ms using{" "}
                    {pqProof.quorumLabels.join(", ")} → Decrypted{" "}
                    {pqProof.decryptedCount}/{pqProof.totalRecords} pins from
                    IndexedDB.
                  </p>
                </div>
              )}
            </section>
          </main>
        )}
      </div>
    </div>
  );
}
