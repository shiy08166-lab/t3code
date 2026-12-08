// @effect-diagnostics nodeBuiltinImport:off -- appending JSON lines is a filesystem boundary; the Effect FileSystem service adds nothing here.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  hqMessagesBeyondCap,
  hqRegistryDropMessages,
  type HqMessageSetting,
  type HqRegistry,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class HqMessageArchiveError extends Schema.TaggedError<HqMessageArchiveError>()(
  "HqMessageArchiveError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Archiving HQ room messages failed.";
  }
}

export interface HqMessageArchiveOptions {
  /** The server state directory; the archive lives under `<stateDir>/hq-archive/`. */
  readonly stateDir: string;
  readonly roomId: string;
}

/** `YYYY-MM` of an epoch-ms stamp, in UTC: one archive file per room and month. */
export const archiveMonth = (createdAt: number): string =>
  DateTime.formatIsoDate(DateTime.makeUnsafe(createdAt)).slice(0, 7);

/**
 * Room ids are free-form trimmed strings; only file-safe characters survive so a
 * room id can never escape the archive directory on any platform.
 */
const fileSafe = (roomId: string): string => roomId.replace(/[^A-Za-z0-9._-]+/g, "_");

/** `<stateDir>/hq-archive/<roomId>-<YYYY-MM>.jsonl` for one room and month. */
export const archiveFilePath = (stateDir: string, roomId: string, month: string): string =>
  NodePath.join(stateDir, "hq-archive", `${fileSafe(roomId)}-${month}.jsonl`);

/**
 * Append rows to the room's archive, one JSON object per line, UTF-8, grouped by the month each
 * row was created in. Rows already archived (by id) are skipped, so a re-write after a failed
 * settings persist never duplicates archive lines. The directory is created on demand.
 */
export const archiveMessages = (
  rows: ReadonlyArray<HqMessageSetting>,
  options: HqMessageArchiveOptions,
): Effect.Effect<void, HqMessageArchiveError> => {
  if (rows.length === 0) return Effect.void;
  const byMonth = new Map<string, Array<HqMessageSetting>>();
  for (const row of rows) {
    const month = archiveMonth(row.createdAt);
    const batch = byMonth.get(month);
    if (batch === undefined) byMonth.set(month, [row]);
    else batch.push(row);
  }
  return Effect.tryPromise({
    try: async () => {
      for (const [month, batch] of byMonth) {
        const file = archiveFilePath(options.stateDir, options.roomId, month);
        await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
        const archived = new Set<string>();
        try {
          const existing = await NodeFSP.readFile(file, "utf8");
          for (const line of existing.split("\n")) {
            if (line.trim().length === 0) continue;
            // @effect-diagnostics-next-line globalJsonInEffect:off - a corrupt archive line throws here and is rethrown into the typed HqMessageArchiveError catch below.
            archived.add((JSON.parse(line) as HqMessageSetting).id);
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        const fresh = batch.filter((row) => !archived.has(row.id));
        if (fresh.length === 0) continue;
        await NodeFSP.appendFile(
          file,
          `${fresh.map((row) => JSON.stringify(row)).join("\n")}\n`,
          "utf8",
        );
      }
    },
    catch: (cause) => new HqMessageArchiveError({ cause }),
  });
};

/**
 * Keep one room's log within the per-room cap: every row beyond the cap (oldest
 * first) is archived to disk first, then dropped from the registry. The archive
 * write happens before the caller persists the trimmed registry, so a crashed
 * archive never loses a row. Nothing to archive returns the same registry.
 */
export const archiveBeyondCap = (
  registry: HqRegistry,
  options: { readonly stateDir: string; readonly roomId: string },
): Effect.Effect<HqRegistry, HqMessageArchiveError> => {
  const beyond = hqMessagesBeyondCap(registry.messages, options.roomId);
  if (beyond.length === 0) return Effect.succeed(registry);
  return archiveMessages(beyond, options).pipe(
    Effect.map(() =>
      hqRegistryDropMessages(
        registry,
        beyond.map((row) => row.id),
      ),
    ),
  );
};
