#!/usr/bin/env node
/**
 * Mnemonic Pincushion — Standalone Local Document & Transcript Ingestion CLI
 *
 * Usage:
 *   node scripts/pincushion-ingest-cli.mjs --dir <folder> [options]
 *
 * Options:
 *   --dir <folder>           Root folder to recursively scan (required)
 *   --out <file>             Output staging bundle path (default: staged-pins.json)
 *   --local-url <url>        Local/LAN OpenAI-compatible base URL (default: http://localhost:11434/v1)
 *   --local-model <model>    Local/LAN model name (default: llama3.2:3b)
 *   --no-local-llm           Disable Local LAN LLM extraction (deterministic only)
 *   --allow-clef             Enable optional Clef cross-document synthesis & deduplication
 *                            (reads optional CLEF_API_KEY from environment; never accepts CLI key flags)
 *   --clef-url <url>         Clef OpenAI-compatible endpoint (default: http://localhost:3100/v1/chat/completions)
 *   --clef-model <model>     Clef model name (default: clef-synth)
 *   --allow-remote-clef      Explicit opt-in if --clef-url points outside local LAN
 *                            (remote endpoints still hard-block localOnly/vault-only & redact PII)
 *   --concurrency <n>        Max concurrent Local LLM chunk requests (default: 3)
 *   --help, -h               Show this help text
 */

import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { detectIngestFormat } from "../src/lib/pincushion/ingest-scanner.ts";
import { runIngestPipeline } from "../src/lib/pincushion/ingest-orchestrator.ts";
import { INGEST_BUNDLE_VERSION } from "../src/lib/pincushion/ingest-types.ts";

const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
const SKIP_DIRS = new Set([".git", ".obsidian", "node_modules"]);

const DEFAULT_OPTIONS = {
  dir: "",
  out: "staged-pins.json",
  localUrl: "http://localhost:11434/v1",
  localModel: "llama3.2:3b",
  localLlmEnabled: true,
  allowClef: false,
  clefUrl: "http://localhost:3100/v1/chat/completions",
  clefModel: "clef-synth",
  allowRemoteClef: false,
  concurrency: 3,
  help: false,
};

function printUsage() {
  console.log(`Mnemonic Pincushion Ingestion CLI (${INGEST_BUNDLE_VERSION})

Usage:
  node scripts/pincushion-ingest-cli.mjs --dir <folder> [options]

Options:
  --dir <folder>           Root directory to recursively scan (required)
  --out <path>             Output JSON path (default: staged-pins.json)
  --local-url <url>        Local/LAN OpenAI-compatible base URL (default: http://localhost:11434/v1)
  --local-model <name>     Local/LAN model name (default: llama3.2:3b)
  --no-local-llm           Skip Local LAN LLM and run deterministic extraction only
  --allow-clef             Enable optional Clef cross-document synthesis
                           (uses optional CLEF_API_KEY from environment)
  --clef-url <url>         Clef endpoint URL (default: http://localhost:3100/v1/chat/completions)
  --clef-model <name>      Clef model name (default: clef-synth)
  --allow-remote-clef      Explicit opt-in if --clef-url is outside local LAN
  --concurrency <n>        Parallel Local LLM requests (default: 3)
  -h, --help               Show this help message
`);
}

function parseArgs(argv) {
  const opts = { ...DEFAULT_OPTIONS };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
      return opts;
    }

    if (
      arg === "--api-key" ||
      arg === "--clef-key" ||
      arg === "--clef-api-key" ||
      arg.startsWith("--api-key=") ||
      arg.startsWith("--clef-key=") ||
      arg.startsWith("--clef-api-key=")
    ) {
      throw new Error(
        "Refusing API key on the command line to avoid leaking secrets in shell history. Set CLEF_API_KEY in the environment instead.",
      );
    }

    const next = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for flag ${arg}`);
      }
      i += 1;
      return argv[i];
    };

    switch (arg) {
      case "--dir":
        opts.dir = next();
        break;
      case "--out":
        opts.out = next();
        break;
      case "--local-url":
        opts.localUrl = next();
        break;
      case "--local-model":
        opts.localModel = next();
        break;
      case "--no-local-llm":
        opts.localLlmEnabled = false;
        break;
      case "--allow-clef":
        opts.allowClef = true;
        break;
      case "--clef-url":
        opts.clefUrl = next();
        break;
      case "--clef-model":
        opts.clefModel = next();
        break;
      case "--allow-remote-clef":
        opts.allowRemoteClef = true;
        break;
      case "--concurrency": {
        const rawConcurrency = next();
        if (!/^\d+$/.test(rawConcurrency)) {
          throw new Error("--concurrency must be an integer between 1 and 12");
        }
        const parsed = Number.parseInt(rawConcurrency, 10);
        if (!Number.isFinite(parsed) || parsed < 1 || parsed > 12) {
          throw new Error("--concurrency must be an integer between 1 and 12");
        }
        opts.concurrency = parsed;
        break;
      }
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

function looksBinary(buffer) {
  const probeLen = Math.min(buffer.length, 4096);
  for (let i = 0; i < probeLen; i += 1) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

async function collectIngestFiles(rootDir, excludeFilePath) {
  const collected = [];
  let skippedLarge = 0;
  let skippedBinary = 0;
  const resolvedExclude = excludeFilePath ? path.resolve(excludeFilePath) : null;

  async function walk(currentDir) {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;

      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
        await walk(fullPath);
        continue;
      }

      if (!entry.isFile()) continue;
      if (resolvedExclude && path.resolve(fullPath) === resolvedExclude) continue;

      const relPath = path.relative(rootDir, fullPath).replace(/\\/g, "/");
      if (!detectIngestFormat(relPath)) continue;

      const stat = await fs.stat(fullPath);
      if (stat.size > MAX_FILE_BYTES) {
        skippedLarge += 1;
        continue;
      }

      const buf = await fs.readFile(fullPath);
      if (looksBinary(buf)) {
        skippedBinary += 1;
        continue;
      }

      collected.push({
        path: relPath,
        content: buf.toString("utf8"),
        mtimeMs: stat.mtimeMs,
      });
    }
  }

  await walk(rootDir);
  return { files: collected, skippedLarge, skippedBinary };
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
    return;
  }

  if (opts.help) {
    printUsage();
    return;
  }

  if (!opts.dir) {
    console.error("Error: --dir <folder> is required.\n");
    printUsage();
    process.exitCode = 1;
    return;
  }

  const rootDir = path.resolve(opts.dir);
  let stat;
  try {
    stat = await fs.stat(rootDir);
  } catch {
    console.error(`Error: directory not found: ${rootDir}`);
    process.exitCode = 1;
    return;
  }
  if (!stat.isDirectory()) {
    console.error(`Error: path is not a directory: ${rootDir}`);
    process.exitCode = 1;
    return;
  }

  const clefApiKey = opts.allowClef
    ? (process.env.CLEF_API_KEY ?? "").trim()
    : "";

  const outPath = path.resolve(opts.out);
  console.log(`Scanning directory: ${rootDir}`);
  const { files, skippedLarge, skippedBinary } =
    await collectIngestFiles(rootDir, outPath);

  console.log(
    `Discovered ${files.length} supported file(s)` +
      (skippedLarge > 0 ? ` (skipped ${skippedLarge} > 5MB)` : "") +
      (skippedBinary > 0 ? ` (skipped ${skippedBinary} binary)` : ""),
  );

  const bundle = await runIngestPipeline(
    files,
    {
      localLlm: {
        enabled: opts.localLlmEnabled,
        baseUrl: opts.localUrl,
        model: opts.localModel,
      },
      clef: {
        enabled: opts.allowClef,
        endpoint: opts.clefUrl,
        apiKey: clefApiKey,
        model: opts.clefModel,
        allowRemoteEndpoint: opts.allowRemoteClef,
      },
      concurrency: opts.concurrency,
    },
    {
      onProgress: (event) => {
        const pct =
          event.total > 0
            ? Math.round((event.completed / event.total) * 100)
            : 100;
        console.log(
          `[${event.stage.padEnd(16)}] ${String(pct).padStart(3)}% — ${event.message}`,
        );
      },
    },
  );

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, `${JSON.stringify(bundle, null, 2)}\n`, "utf8");

  console.log(
    `\nWrote ${bundle.candidates.length} staged pin candidate(s) to ${outPath}`,
  );
  console.log(
    `Stats: ${bundle.stats.filesScanned} files, ${bundle.stats.chunksCreated} chunks, ` +
      `${bundle.stats.chunksBlockedFromRemote} local-only blocked from remote, ` +
      `${bundle.stats.localLlmChunksProcessed} local-LLM chunks, ` +
      `clef=${bundle.stats.clefUsed ? "yes" : "no"} (${bundle.stats.elapsedMs}ms)`,
  );
}

main().catch((err) => {
  console.error(
    `Fatal error: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exitCode = 1;
});
