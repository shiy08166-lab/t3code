import {
  EMPTY_HQ_REGISTRY,
  ThreadId,
  type HqAgentSetting,
  type HqRegistry,
} from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  HQ_MAX_SEND_ATTEMPTS,
  HQ_RETRY_BACKOFF_MS,
  createHqRegistryWriteStore,
  type HqSendOutcome,
  type HqWriteRequest,
  type HqWriteTransport,
} from "./hqRegistryWriteStore";

const agent = (key: string): HqAgentSetting => ({
  key,
  name: key.toUpperCase(),
  shortName: key,
  seatThreadId: ThreadId.make(`thread-${key}`),
  model: "model",
  color: "#000000",
});

const base: HqRegistry = { ...EMPTY_HQ_REGISTRY, revision: 0 };

const addRequest = (key: string): HqWriteRequest => ({
  payload: { kind: "intent", intent: { type: "addAgent", agent: agent(key) } },
});

const markReadRequest = (roomId: string, messageId: string, at: number): HqWriteRequest => ({
  payload: { kind: "markRead", input: { roomId, messageId, at } },
});

/** Never-resolving transport: the edit stays queued without timers. */
const sink: HqWriteTransport = () => new Promise<HqSendOutcome>(() => {});

const flush = async (): Promise<void> => {
  for (let pass = 0; pass < 20; pass += 1) {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  }
};

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

const deferred = <T>(): Deferred<T> => {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const memoryStorage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    clear: () => map.clear(),
  };
};

let envSeq = 0;
const newEnv = () => `env-store-${++envSeq}`;

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("hqRegistryWriteStore", () => {
  it("sends the FIFO head only, then the next edit after acceptance", async () => {
    const store = createHqRegistryWriteStore(newEnv());
    const sends: string[] = [];
    const outcomes: Array<Deferred<HqSendOutcome>> = [];
    const send: HqWriteTransport = (payload) => {
      sends.push(payload.kind === "intent" ? payload.intent.type : "markRead");
      const done = deferred<HqSendOutcome>();
      outcomes.push(done);
      return done.promise;
    };

    store.submitBatch([addRequest("a1"), addRequest("a2")], base, send);
    expect(sends).toEqual(["addAgent"]);

    outcomes[0]?.resolve({ kind: "accepted", revision: 1 });
    await flush();
    expect(sends).toEqual(["addAgent", "addAgent"]);

    outcomes[1]?.resolve({ kind: "accepted", revision: 2 });
    await flush();
    store.sync({ ...EMPTY_HQ_REGISTRY, revision: 2, agents: [agent("a1"), agent("a2")] });
    expect(store.pending()).toHaveLength(0);
  });

  it("applies queued edits optimistically through view", () => {
    const store = createHqRegistryWriteStore(newEnv());
    store.submitBatch([addRequest("a1"), addRequest("a2")], base, sink);
    expect(store.pending()).toHaveLength(2);
    expect(store.view(base).agents.map((row) => row.key)).toEqual(["a1", "a2"]);
  });

  it("drops rejected edits and surfaces the reason", async () => {
    const store = createHqRegistryWriteStore(newEnv());
    const send: HqWriteTransport = async () => ({ kind: "rejected", reason: "denied" });
    store.submit(addRequest("a1"), base, send);
    await flush();
    expect(store.pending()).toHaveLength(0);
    expect(store.error()).toBe("denied");
  });

  it("retries unknown outcomes and gives up after the attempt cap", async () => {
    vi.useFakeTimers();
    try {
      const store = createHqRegistryWriteStore(newEnv());
      const send = vi.fn(async (): Promise<HqSendOutcome> => ({
        kind: "retryable",
        reason: "transient",
      }));
      store.submit(addRequest("a1"), base, send);
      await vi.advanceTimersByTimeAsync(0);
      for (let round = 1; round < HQ_MAX_SEND_ATTEMPTS; round += 1) {
        await vi.advanceTimersByTimeAsync(HQ_RETRY_BACKOFF_MS);
      }
      expect(send).toHaveBeenCalledTimes(HQ_MAX_SEND_ATTEMPTS);
      expect(store.pending()).toHaveLength(0);
      expect(store.error()).toBe("transient");
    } finally {
      vi.useRealTimers();
    }
  });

  it("coalesces queued read marks per room", () => {
    const store = createHqRegistryWriteStore(newEnv());
    store.submitBatch(
      [
        markReadRequest("room-1", "m1", 1),
        markReadRequest("room-1", "m2", 2),
        markReadRequest("room-2", "m3", 3),
      ],
      base,
      sink,
    );
    const rooms = store
      .pending()
      .map((edit) => (edit.payload.kind === "markRead" ? edit.payload.input.roomId : "intent"));
    expect(rooms).toEqual(["room-1", "room-2"]);
  });

  it("persists queued writes across store instances", () => {
    const env = newEnv();
    const first = createHqRegistryWriteStore(env);
    first.submit(addRequest("a1"), base, sink);
    expect(first.pending()).toHaveLength(1);

    const reloaded = createHqRegistryWriteStore(env);
    expect(reloaded.pending()).toHaveLength(1);
    expect(reloaded.pending()[0]?.editId).toBe(first.pending()[0]?.editId);
    expect(reloaded.view(base).agents.map((row) => row.key)).toContain("a1");
  });

  it("reset() clears the queue and the persisted state", () => {
    const env = newEnv();
    const store = createHqRegistryWriteStore(env);
    store.submit(addRequest("a1"), base, sink);
    expect(globalThis.localStorage.getItem(`hq.registryWriteQueue:${env}`)).not.toBeNull();

    store.reset();
    expect(store.pending()).toHaveLength(0);
    expect(globalThis.localStorage.getItem(`hq.registryWriteQueue:${env}`)).toBeNull();
    expect(createHqRegistryWriteStore(env).pending()).toHaveLength(0);
  });

  it("keeps ack-class bootstrap rows queued until the server acks them", async () => {
    const store = createHqRegistryWriteStore(newEnv());
    // The materialized built-in base already shows the row: a plain addAgent is a
    // value-equal no-op (vacuous anchors) and must be dropped before its first send.
    const materialized = { ...EMPTY_HQ_REGISTRY, revision: 3, agents: [agent("a1")] };
    const sends: string[] = [];
    const send: HqWriteTransport = (payload) => {
      sends.push(payload.kind === "intent" ? payload.intent.type : "markRead");
      return Promise.resolve({ kind: "accepted", revision: 4 });
    };
    store.submit(
      { payload: { kind: "intent", intent: { type: "addAgent", agent: agent("a1") } } },
      materialized,
      send,
    );
    expect(store.pending()).toHaveLength(0);
    expect(sends).toEqual([]);

    // With the caller-declared ack class the row survives reconcile pre-send, goes out
    // exactly once, and lands on the ack itself (the ack IS delivery for ack-class rows).
    store.submit(
      {
        payload: { kind: "intent", intent: { type: "addAgent", agent: agent("a1") } },
        ackClass: "accepted",
      },
      materialized,
      send,
    );
    expect(store.pending()).toHaveLength(1);
    await flush();
    expect(sends).toEqual(["addAgent"]);
    expect(store.pending()).toHaveLength(0);
    expect(store.error()).toBeNull();
  });

  it("keeps the ack class through reconcile rebuilds and persist/restore", () => {
    const env = newEnv();
    const materialized = { ...EMPTY_HQ_REGISTRY, revision: 1, agents: [agent("a1")] };
    const store = createHqRegistryWriteStore(env);
    store.submit(
      {
        payload: { kind: "intent", intent: { type: "addAgent", agent: agent("a1") } },
        ackClass: "accepted",
      },
      materialized,
      sink,
    );
    // A stream sync rebuilds the un-anchored edit from the fresh base: the ack class
    // must survive, or the rebuilt row degenerates into a droppable no-op.
    store.sync({ ...EMPTY_HQ_REGISTRY, revision: 2, agents: [agent("a1")] });
    expect(store.pending()).toHaveLength(1);
    expect(store.pending()[0]?.ackClass).toBe("accepted");

    // A new store over the same persisted queue restores the flag as well.
    const revived = createHqRegistryWriteStore(env);
    revived.sync(materialized);
    expect(revived.pending()).toHaveLength(1);
    expect(revived.pending()[0]?.ackClass).toBe("accepted");
  });
});
