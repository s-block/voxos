import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BrowserEventType } from "../../../../types/enums.js";
import type { ConsoleEvent } from "../types.js";
import { DuckDBStorage } from "./duckdb-storage.js";

const origin = Date.parse("2026-01-01T00:00:00Z");

function event(index: number, pageId = "page-main"): ConsoleEvent {
  return {
    type: BrowserEventType.Console,
    timestamp: new Date(origin + index).toISOString(),
    pageId,
    console: { level: "info", text: `event ${index}` },
  };
}

describe("DuckDB native client storage", () => {
  const storages: DuckDBStorage[] = [];
  let directory: string | undefined;

  afterEach(async () => {
    for (const storage of storages.splice(0)) await storage.close();
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = undefined;
  });

  it("binds writes and query filters and preserves counts and UTC timestamps", async () => {
    const storage = new DuckDBStorage({ enableWriteBuffer: false });
    storages.push(storage);
    await storage.initialize();
    await storage.write(event(1, "page'quoted"), { source: "fixture" });
    await storage.write(event(2, "page'quoted"), {});
    await storage.write(event(3, "other-page"), {});

    const result = await storage.query({
      pageId: "page'quoted",
      eventTypes: [BrowserEventType.Console],
      startTime: new Date(origin),
      endTime: new Date(origin + 10),
      limit: 1,
    });
    expect(result.total).toBe(2);
    expect(result.hasMore).toBe(true);
    expect(result.events).toEqual([event(2, "page'quoted")]);
    const next = await storage.query({ pageId: "page'quoted", limit: 1, offset: 1 });
    expect(next.events).toEqual([{ ...event(1, "page'quoted"), source: "fixture" }]);
    expect(next.hasMore).toBe(false);
    const stats = await storage.getStats();
    expect(stats.totalEvents).toBe(3);
    expect(stats.oldestEvent).toEqual(new Date(origin + 1));
    expect(stats.newestEvent).toEqual(new Date(origin + 3));
  });

  it("flushes a buffered batch across multiple insert chunks", async () => {
    const storage = new DuckDBStorage({ writeBufferSize: 2000 });
    storages.push(storage);
    await storage.initialize();
    await storage.writeBatch(Array.from({ length: 1050 }, (_, index) => ({ event: event(index), context: {} })));
    expect(storage.getBufferStats().bufferedEvents).toBe(1050);
    await storage.flush();
    expect(storage.getBufferStats().bufferedEvents).toBe(0);
    expect((await storage.getStats()).totalEvents).toBe(1050);
  });

  it("exports Parquet and persists buffered writes across close and reopen", async () => {
    directory = await mkdtemp(path.join(tmpdir(), "steel-duckdb-"));
    const dbPath = path.join(directory, "logs.duckdb");
    const storage = new DuckDBStorage({ dbPath });
    storages.push(storage);
    await storage.initialize();
    await storage.write(event(1), {});
    await storage.flush();
    const output = path.join(directory, "events'log.parquet");
    expect(await storage.exportToParquet(output)).toBe(output);
    expect((await readFile(output)).subarray(0, 4).toString()).toBe("PAR1");
    await storage.write(event(2), {});
    await storage.close();

    const reopened = new DuckDBStorage({ dbPath });
    storages.push(reopened);
    await reopened.initialize();
    expect((await reopened.query({})).total).toBe(2);
    await reopened.clear({ vacuum: true });
    expect((await reopened.query({})).events).toEqual([]);
    expect((await reopened.getStats()).oldestEvent).toBeNull();
  });
});
