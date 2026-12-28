/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Directory, Filesystem } from "@capacitor/filesystem";
import { loadHvscBrowseIndexSnapshot, saveHvscBrowseIndexSnapshot } from "@/lib/hvsc/hvscBrowseIndexStore";
import { readDataFileText } from "@/lib/hvsc/hvscFilesystem";
import { isHvscInstalled } from "@/lib/hvsc/hvscStateStore";
import { addErrorLog, addLog } from "@/lib/logging";
import { base64ToUint8 } from "@/lib/sid/sidUtils";
import {
  InMemoryTextBackend,
  SongLengthServiceFacade,
  type InMemorySongLengthSnapshot,
  type SongLengthResolveQuery,
  type SongLengthResolution,
  type SongLengthSourceFile,
} from "@/lib/songlengths";
import { loadSidRadioEnabled } from "@/lib/config/appSettings";
import { rebuildMd548PathIndexFromFilesSliced } from "@/lib/sidRadio/md5PathIndex";
import { mergeSonglengthDurations } from "./hvscSonglengthProjection";

const HVSC_WORK_DIR = "hvsc";
const HVSC_LIBRARY_DIR = `${HVSC_WORK_DIR}/library`;
const SONG_LENGTH_FILE_PATTERN = /^songlengths\.(md5|txt)$/i;

const backend = new InMemoryTextBackend({
  onRejectedLine: ({ sourceFile, line, raw, reason }) => {
    addLog("warn", "Songlengths rejected line", {
      service: "hvsc-songlengths",
      sourceFile,
      line,
      raw,
      reason,
    });
  },
  onAmbiguous: ({ fileName, partialPath, candidateCount, candidates }) => {
    addLog("warn", "Songlengths ambiguity detected", {
      service: "hvsc-songlengths",
      fileName,
      partialPath,
      candidateCount,
      candidates,
    });
  },
});
const facade = new SongLengthServiceFacade(backend, {
  serviceId: "hvsc-songlengths",
});

let hasAttemptedColdStartLoad = false;
let activeLoad: Promise<void> | null = null;
// HARD19-016: a single coalesced forced reload chained to run AFTER the current
// in-flight load, so a post-ingestion force:true is never swallowed by a
// pre-commit (un-forced) load that discovered nothing.
let pendingForcedReload: Promise<void> | null = null;

const decodeBase64Text = (raw: string) => {
  try {
    const bytes = base64ToUint8(raw);
    return new TextDecoder().decode(bytes);
  } catch (error) {
    addErrorLog("HVSC songlengths decode fallback used", {
      service: "hvsc-songlengths",
      error: {
        name: (error as Error).name,
        message: (error as Error).message,
        stack: (error as Error).stack,
      },
    });
    return raw;
  }
};

const getErrorMessage = (error: unknown) => {
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    if ("message" in error && typeof (error as { message?: unknown }).message === "string") {
      return (error as { message: string }).message;
    }
    if ("error" in error) {
      const nested = (error as { error?: unknown }).error;
      if (typeof nested === "string") return nested;
      if (
        nested &&
        typeof nested === "object" &&
        "message" in nested &&
        typeof (nested as { message?: unknown }).message === "string"
      ) {
        return (nested as { message: string }).message;
      }
    }
  }
  return String(error ?? "");
};

const isMissingPathError = (error: unknown) =>
  /does not exist|not exist|no such file|not found/i.test(getErrorMessage(error));

const isDirectoryExistsError = (error: unknown) =>
  /Directory exists|EEXIST|already exists/i.test(getErrorMessage(error));

const ensureSonglengthDirectory = async (path: string) => {
  try {
    await Filesystem.mkdir({
      directory: Directory.Data,
      path,
      recursive: true,
    });
  } catch (error) {
    if (isDirectoryExistsError(error)) {
      return;
    }
    if (isMissingPathError(error)) {
      addLog("debug", "HVSC songlengths directory missing during bootstrap", {
        service: "hvsc-songlengths",
        path,
        error: getErrorMessage(error),
      });
      return;
    }
    addLog("info", "HVSC songlengths directory bootstrap failed", {
      service: "hvsc-songlengths",
      path,
      error: {
        name: (error as Error).name,
        message: (error as Error).message,
        stack: (error as Error).stack,
      },
    });
  }
};

const isReadableFile = async (path: string) => {
  try {
    const stat = await Filesystem.stat({ directory: Directory.Data, path });
    return stat.type === "file";
  } catch (error) {
    if (isMissingPathError(error)) return false;
    addErrorLog("HVSC songlengths stat failed", {
      service: "hvsc-songlengths",
      path,
      error: {
        name: (error as Error).name,
        message: (error as Error).message,
        stack: (error as Error).stack,
      },
    });
    return false;
  }
};

const discoverSonglengthFiles = async (force = false): Promise<SongLengthSourceFile[]> => {
  // `force` is set by the post-ingestion reload: the library (incl. Songlengths.md5)
  // has just been written to disk, but the install-version state is committed only
  // AFTER this reload runs, so `isHvscInstalled()` would still be false here and
  // wrongly skip discovery. The lazy cold-start path keeps the gate to avoid probing
  // (and creating) the HVSC dirs on every SID md5 lookup before HVSC exists.
  if (!force && !isHvscInstalled()) {
    addLog("debug", "HVSC songlengths bootstrap skipped because HVSC is not installed", {
      service: "hvsc-songlengths",
    });
    return [];
  }
  const roots = [HVSC_LIBRARY_DIR, `${HVSC_LIBRARY_DIR}/DOCUMENTS`];
  const discovered: string[] = [];
  await Promise.all(roots.map((rootPath) => ensureSonglengthDirectory(rootPath)));
  await Promise.all(
    roots.map(async (rootPath) => {
      try {
        const listing = await Filesystem.readdir({
          directory: Directory.Data,
          path: rootPath,
        });
        (listing.files ?? []).forEach((entry) => {
          const name = typeof entry === "string" ? entry : (entry.name ?? "");
          if (!name || !SONG_LENGTH_FILE_PATTERN.test(name)) return;
          discovered.push(`${rootPath}/${name}`);
        });
      } catch (error) {
        addLog("debug", "HVSC songlengths directory unavailable", {
          service: "hvsc-songlengths",
          rootPath,
          error: (error as Error).message,
        });
      }
    }),
  );

  const sortedPaths = Array.from(new Set(discovered)).sort((a, b) => {
    const aMd5 = a.toLowerCase().endsWith(".md5");
    const bMd5 = b.toLowerCase().endsWith(".md5");
    if (aMd5 && !bMd5) return -1;
    if (!aMd5 && bMd5) return 1;
    return a.localeCompare(b);
  });

  const files: SongLengthSourceFile[] = [];
  for (const path of sortedPaths) {
    const isReadable = await isReadableFile(path);
    if (!isReadable) {
      addLog("debug", "HVSC songlengths file missing; skipping read", {
        service: "hvsc-songlengths",
        path,
      });
      continue;
    }
    try {
      // Through the WebView's file server, not the base64 bridge: a real HVSC's Songlengths.md5 is
      // 5.2 MB, the second largest read the app makes and the one every search waits behind. See
      // `readDataFileText` for the measured difference between the two routes.
      const content = await readDataFileText(path);
      if (content === null) {
        addLog("debug", "HVSC songlengths file disappeared before read", {
          service: "hvsc-songlengths",
          path,
        });
        continue;
      }
      files.push({ path, content });
    } catch (error) {
      if (isMissingPathError(error)) {
        addLog("debug", "HVSC songlengths file disappeared before read", {
          service: "hvsc-songlengths",
          path,
          error: getErrorMessage(error),
        });
        continue;
      }
      addErrorLog("HVSC songlengths file read failed", {
        service: "hvsc-songlengths",
        path,
        error: {
          name: (error as Error).name,
          message: (error as Error).message,
          stack: (error as Error).stack,
        },
      });
    }
  }

  const hasMd5 = files.some((file) => file.path.toLowerCase().endsWith(".md5"));
  const hasTxt = files.some((file) => file.path.toLowerCase().endsWith(".txt"));
  const detectedSource = hasMd5 && hasTxt ? "merged" : hasMd5 ? "md5" : hasTxt ? "txt" : "none";
  addLog("info", "HVSC songlengths source detected", {
    service: "hvsc-songlengths",
    detectedSource,
    files: files.map((file) => file.path),
  });
  return files;
};

const loadInternal = async (trigger: "cold-start" | "config-change", force = false) => {
  const discover = async (): Promise<SongLengthSourceFile[]> => {
    const files = await discoverSonglengthFiles(force);
    // SID Radio: rebuild the md5_48 -> virtualPath index from the SAME
    // Songlengths.md5 read the songlengths facade consumes (spec §2.4/§2.5), so
    // it is never stale relative to installed HVSC and survives moves. Gated on
    // sidRadioEnabled so the songlengths path is byte-for-byte unchanged with
    // the flag off (Prime Directive 7); failures are non-fatal to songlengths.
    if (loadSidRadioEnabled()) {
      try {
        await rebuildMd548PathIndexFromFilesSliced(files, { force });
      } catch (error) {
        addErrorLog("SID Radio md5 path index rebuild failed", {
          service: "hvsc-songlengths",
          error: getErrorMessage(error),
        });
      }
    }
    return files;
  };
  if (trigger === "cold-start") {
    await facade.loadOnColdStart(HVSC_LIBRARY_DIR, discover, "hvsc-library");
  } else {
    await facade.reloadOnConfigChange(HVSC_LIBRARY_DIR, discover, "hvsc-library");
  }
  await syncHvscBrowseProjection(trigger);
};

const exportSonglengthSnapshot = (): InMemorySongLengthSnapshot => backend.exportSnapshot();

const syncHvscBrowseProjection = async (trigger: "cold-start" | "config-change") => {
  const snapshot = exportSonglengthSnapshot();
  // Merge durations into whatever browse index is already persisted (e.g. from
  // an ingestion that just finalized sidMetadata/trackSubsongs for every song)
  // instead of replacing it outright - a blind rebuild-and-overwrite here wiped
  // that metadata every time songlengths reloaded. See HARD9-046.
  const existingSnapshot = await loadHvscBrowseIndexSnapshot();
  const { snapshot: projection, changed } = mergeSonglengthDurations(existingSnapshot, snapshot);
  if (changed) await saveHvscBrowseIndexSnapshot(projection);
  addLog("info", "HVSC browse projection synced from Songlengths", {
    service: "hvsc-songlengths",
    trigger,
    songCount: snapshot.pathToSeconds.size,
    changed,
  });
};

const startLoad = (trigger: "cold-start" | "config-change", force: boolean) => {
  activeLoad = loadInternal(trigger, force).finally(() => {
    activeLoad = null;
    hasAttemptedColdStartLoad = true;
  });
  return activeLoad;
};

const runLoad = async (trigger: "cold-start" | "config-change", force = false) => {
  if (activeLoad) {
    if (!force) {
      // An un-forced request is satisfied by whatever load is already running.
      await activeLoad;
      return;
    }
    // HARD19-016: a forced reload must actually run — the in-flight load may be
    // a pre-commit (un-forced) discovery that loads nothing, so awaiting it and
    // returning replays the empty result (every song stuck at the 3:00 default).
    // Chain exactly one forced follow-up after the active load settles;
    // concurrent forced requests coalesce onto the same pending reload.
    if (!pendingForcedReload) {
      pendingForcedReload = activeLoad
        .catch(() => {})
        .then(() => startLoad(trigger, true))
        .finally(() => {
          pendingForcedReload = null;
        });
    }
    await pendingForcedReload;
    return;
  }
  await startLoad(trigger, force);
};

export const ensureHvscSonglengthsReadyOnColdStart = async () => {
  if (hasAttemptedColdStartLoad) return;
  await runLoad("cold-start");
};

export const reloadHvscSonglengthsOnConfigChange = async (options?: { force?: boolean }) => {
  await runLoad("config-change", options?.force ?? false);
};

export const resolveHvscSonglengthDuration = async (query: SongLengthResolveQuery): Promise<SongLengthResolution> => {
  await ensureHvscSonglengthsReadyOnColdStart();
  return facade.resolveDurationSeconds(query);
};

export const getHvscSonglengthsStats = () => facade.stats();

export const getHvscSubtuneCount = (): number => {
  let count = 0;
  for (const durations of exportSonglengthSnapshot().pathToSeconds.values()) count += durations.length;
  return count;
};

export const exportHvscSonglengthsSnapshot = async () => {
  await ensureHvscSonglengthsReadyOnColdStart();
  return exportSonglengthSnapshot();
};

export const resetHvscSonglengths = (reason = "manual-reset") => {
  hasAttemptedColdStartLoad = false;
  facade.reset(reason);
};

export const __test__ = {
  decodeBase64Text,
  discoverSonglengthFiles,
  exportSonglengthSnapshot,
  ensureSonglengthDirectory,
  isHvscInstalled,
  isReadableFile,
  isMissingPathError,
  syncHvscBrowseProjection,
};
