import {
  clearFocusSession,
  loadFocusSession,
  saveFocusSession,
  inspectFocusSessions,
  getFocusSessionStorageKeyVersion,
  type DurableFocusSession,
} from "@/focus/focusSessionPersistence";

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  failWrites = false;
  failReads = false;
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { if (this.failReads) throw new Error("unavailable"); return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { if (this.failWrites) throw new Error("quota"); this.values.set(key, String(value)); }
}

const store = new MemoryStorage();
const base: DurableFocusSession = {
  version: 1,
  userId: "student-1",
  sessionId: "session-1",
  snapshotId: "snapshot-1",
  generation: "generation-0000001",
  totalDurationMs: 1_500_000,
  accumulatedMs: 340_000,
  state: "running",
  updatedAt: "2026-11-08T00:00:00.000Z",
};

beforeAll(() => { Object.defineProperty(globalThis, "localStorage", { configurable: true, value: store }); });
beforeEach(() => store.clear());

describe("durable Focus session storage", () => {
  it("recovers only the matching account, plan, session, and duration", () => {
    expect(saveFocusSession(base)).toBe(true);
    expect(loadFocusSession("student-1", "session-1", "snapshot-1", 1_500_000)?.accumulatedMs).toBe(340_000);
    expect(loadFocusSession("student-2", "session-1", "snapshot-1", 1_500_000)).toBeNull();
    expect(loadFocusSession("student-1", "session-1", "snapshot-2", 1_500_000)).toBeNull();
  });

  it("keeps different snapshots and generations in separate discoverable records", () => {
    const otherSnapshot = { ...base, snapshotId: "snapshot-2", generation: "generation-0000002" };
    const otherGeneration = { ...base, generation: "generation-0000003" };
    expect(saveFocusSession(base)).toBe(true);
    expect(saveFocusSession(otherSnapshot)).toBe(true);
    expect(saveFocusSession(otherGeneration)).toBe(true);
    expect(inspectFocusSessions("student-1", "session-1").records).toHaveLength(3);
    expect(loadFocusSession("student-1", "session-1", "snapshot-1", 1_500_000, base.generation)?.generation).toBe(base.generation);
    expect(loadFocusSession("student-1", "session-1", "snapshot-2", 1_500_000, otherSnapshot.generation)?.generation).toBe(otherSnapshot.generation);
  });

  it("discovers and safely migrates a matching legacy v1 record", () => {
    const legacyKey = `momentum.focus-session.v1.${encodeURIComponent(base.userId)}.${encodeURIComponent(base.sessionId)}`;
    store.setItem(legacyKey, JSON.stringify(base));
    expect(inspectFocusSessions(base.userId, base.sessionId).records).toEqual([base]);
    expect(saveFocusSession({ ...base, accumulatedMs: 350_000 })).toBe(true);
    expect(store.getItem(legacyKey)).toBeNull();
    expect(loadFocusSession(base.userId, base.sessionId, base.snapshotId, base.totalDurationMs)?.accumulatedMs).toBe(350_000);
  });

  it("retains a legacy record when a different identity is saved", () => {
    const legacyKey = `momentum.focus-session.v1.${encodeURIComponent(base.userId)}.${encodeURIComponent(base.sessionId)}`;
    store.setItem(legacyKey, JSON.stringify(base));
    const next = { ...base, snapshotId: "snapshot-2", generation: "generation-0000002" };
    expect(saveFocusSession(next)).toBe(true);
    expect(store.getItem(legacyKey)).not.toBeNull();
    expect(inspectFocusSessions(base.userId, base.sessionId).records).toHaveLength(2);
  });

  it("reports v1 and v2 key versions with read-only inspection", () => {
    const legacyKey = `momentum.focus-session.v1.${encodeURIComponent(base.userId)}.${encodeURIComponent(base.sessionId)}`;
    store.setItem(legacyKey, JSON.stringify(base));
    const originalLength = store.length;
    expect(getFocusSessionStorageKeyVersion(base)).toBe("v1");
    expect(store.length).toBe(originalLength);
    expect(saveFocusSession(base)).toBe(true);
    const lengthAfterSave = store.length;
    expect(getFocusSessionStorageKeyVersion(base)).toBe("v2");
    expect(store.length).toBe(lengthAfterSave);
  });

  it("clears only the explicitly selected identity and leaves the other recoverable", () => {
    const next = { ...base, generation: "generation-0000002" };
    saveFocusSession(base);
    saveFocusSession(next);
    clearFocusSession(base.userId, base.sessionId, base.snapshotId, base.generation);
    expect(inspectFocusSessions(base.userId, base.sessionId).records).toEqual([next]);
  });

  it("does not report a completed checkpoint after its identity is cleared", () => {
    saveFocusSession(base);
    clearFocusSession(base.userId, base.sessionId, base.snapshotId, base.generation);
    expect(inspectFocusSessions(base.userId, base.sessionId).records).toEqual([]);
  });

  it("fails closed when checkpoint storage cannot be inspected or written", () => {
    saveFocusSession(base);
    store.failWrites = true;
    expect(inspectFocusSessions(base.userId, base.sessionId).ok).toBe(true);
    expect(saveFocusSession({ ...base, generation: "generation-0000002" })).toBe(false);
    store.failWrites = false;
    expect(inspectFocusSessions(base.userId, base.sessionId).records).toEqual([base]);
    store.failReads = true;
    expect(inspectFocusSessions(base.userId, base.sessionId)).toEqual({ ok: false, records: [] });
    expect(saveFocusSession(base)).toBe(false);
    store.failReads = false;
    expect(inspectFocusSessions(base.userId, base.sessionId).records).toEqual([base]);
  });

  it("preserves explicit paused, challenge, and completion-pending states", () => {
    for (const state of ["paused", "challenge_active", "recovery_pending", "completion_pending"] as const) {
      const record = { ...base, sessionId: `session-${state}`, state, ...(state === "completion_pending" ? { completionMinutes: 6 } : {}) };
      expect(saveFocusSession(record)).toBe(true);
      expect(loadFocusSession("student-1", record.sessionId, "snapshot-1", 1_500_000)?.state).toBe(state);
    }
  });

  it("ignores corrupt, oversized, and unsupported-version records", () => {
    expect(saveFocusSession(base)).toBe(true);
    const key = store.key(0)!;
    store.setItem(key, "{");
    expect(loadFocusSession("student-1", "session-1", "snapshot-1", 1_500_000)).toBeNull();
    store.setItem(key, "x".repeat(4_097));
    expect(loadFocusSession("student-1", "session-1", "snapshot-1", 1_500_000)).toBeNull();
    store.setItem(key, JSON.stringify({ ...base, version: 2 }));
    expect(loadFocusSession("student-1", "session-1", "snapshot-1", 1_500_000)).toBeNull();
  });

  it("clears only the selected account's session record", () => {
    saveFocusSession(base);
    saveFocusSession({ ...base, userId: "student-2" });
    clearFocusSession("student-1", "session-1");
    expect(loadFocusSession("student-1", "session-1", "snapshot-1", 1_500_000)).toBeNull();
    expect(loadFocusSession("student-2", "session-1", "snapshot-1", 1_500_000)).not.toBeNull();
  });
});
