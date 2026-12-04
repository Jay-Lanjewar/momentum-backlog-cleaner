export type DurableFocusState = "running" | "paused" | "challenge_active" | "recovery_pending" | "completion_pending";

export interface DurableFocusSession {
  version: 1;
  userId: string;
  sessionId: string;
  snapshotId: string;
  generation: string;
  totalDurationMs: number;
  accumulatedMs: number;
  state: DurableFocusState;
  completionMinutes?: number;
  updatedAt: string;
}

export interface FocusSessionIdentity {
  userId: string;
  sessionId: string;
  snapshotId: string;
  generation: string;
}

export interface FocusSessionInspection {
  ok: boolean;
  records: DurableFocusSession[];
}

export type FocusSessionStorageKeyVersion = "v1" | "v2" | "unknown";

// Retention policy: unfinished checkpoints are never removed by age-based cleanup.
// They remain until the exact identity completes or the user explicitly discards it.

const V1_PREFIX = "momentum.focus-session.v1.";
const V2_PREFIX = "momentum.focus-session.v2.";
export const FOCUS_CHECKPOINT_INTERVAL_MS = 15_000;

function storage(): Storage | null {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

function v1KeyFor(userId: string, sessionId: string): string {
  return `${V1_PREFIX}${encodeURIComponent(userId)}.${encodeURIComponent(sessionId)}`;
}

function v2KeyFor(record: Pick<DurableFocusSession, "userId" | "sessionId" | "snapshotId" | "generation">): string {
  const encodeKeyPart = (value: string) => encodeURIComponent(value).replace(/\./g, "%2E");
  return `${V2_PREFIX}${encodeKeyPart(record.userId)}.${encodeKeyPart(record.sessionId)}.${encodeKeyPart(record.snapshotId)}.${encodeKeyPart(record.generation)}`;
}

function isDurableFocusSession(value: unknown): value is DurableFocusSession {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<DurableFocusSession>;
  return item.version === 1
    && typeof item.userId === "string" && item.userId.length > 0 && item.userId.length <= 200
    && typeof item.sessionId === "string" && item.sessionId.length > 0 && item.sessionId.length <= 255
    && typeof item.snapshotId === "string" && item.snapshotId.length > 0 && item.snapshotId.length <= 80
    && typeof item.generation === "string" && item.generation.length >= 16 && item.generation.length <= 80
    && Number.isSafeInteger(item.totalDurationMs) && item.totalDurationMs! > 0
    && Number.isSafeInteger(item.accumulatedMs) && item.accumulatedMs! >= 0 && item.accumulatedMs! <= item.totalDurationMs!
    && (item.state === "running" || item.state === "paused" || item.state === "challenge_active" || item.state === "recovery_pending" || item.state === "completion_pending")
    && (item.state !== "completion_pending" || (Number.isInteger(item.completionMinutes) && item.completionMinutes! >= 1))
    && typeof item.updatedAt === "string" && item.updatedAt.length <= 40;
}

function readRecord(target: Storage, key: string): DurableFocusSession | null {
  const raw = target.getItem(key);
  if (!raw || raw.length > 4_096) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isDurableFocusSession(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Read-only lookup for the storage-key schema of one checkpoint identity. */
export function getFocusSessionStorageKeyVersion(record: FocusSessionIdentity): FocusSessionStorageKeyVersion {
  const target = storage();
  if (!target) return "unknown";
  try {
    const matchesIdentity = (candidate: DurableFocusSession | null) => candidate !== null
      && candidate.userId === record.userId
      && candidate.sessionId === record.sessionId
      && candidate.snapshotId === record.snapshotId
      && candidate.generation === record.generation;
    if (matchesIdentity(readRecord(target, v2KeyFor(record)))) return "v2";
    if (matchesIdentity(readRecord(target, v1KeyFor(record.userId, record.sessionId)))) return "v1";
    return "unknown";
  } catch {
    return "unknown";
  }
}

/** Lists unfinished records for an account or one scheduled session without changing storage. */
export function inspectFocusSessions(userId: string, sessionId?: string): FocusSessionInspection {
  const target = storage();
  if (!target || !userId) return { ok: false, records: [] };
  try {
    const records: DurableFocusSession[] = [];
    for (let index = 0; index < target.length; index += 1) {
      const key = target.key(index);
      if (!key || (!key.startsWith(V1_PREFIX) && !key.startsWith(V2_PREFIX))) continue;
      const record = readRecord(target, key);
      // Do not proceed if any Focus checkpoint is malformed or from an unsupported
      // schema version: its owner/identity may no longer be safely discoverable.
      if (!record) return { ok: false, records: [] };
      if (record?.userId === userId && (!sessionId || record.sessionId === sessionId)) records.push(record);
    }
    return { ok: true, records: records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) };
  } catch {
    return { ok: false, records: [] };
  }
}

export function loadFocusSession(
  userId: string,
  sessionId: string,
  snapshotId: string,
  totalDurationMs: number,
  generation?: string,
): DurableFocusSession | null {
  const inspection = inspectFocusSessions(userId, sessionId);
  if (!inspection.ok || !snapshotId || !Number.isSafeInteger(totalDurationMs) || totalDurationMs <= 0) return null;
  return inspection.records.find((record) => record.snapshotId === snapshotId
    && record.totalDurationMs === totalDurationMs
    && (!generation || record.generation === generation)) ?? null;
}

/**
 * Writes one identity independently. Legacy v1 is retained unless it has the exact
 * same identity and the v2 copy has been read back successfully.
 */
export function saveFocusSession(record: DurableFocusSession): boolean {
  const target = storage();
  if (!target || !isDurableFocusSession(record)) return false;
  try {
    const key = v2KeyFor(record);
    target.setItem(key, JSON.stringify(record));
    const verified = readRecord(target, key);
    if (!verified || verified.generation !== record.generation || verified.snapshotId !== record.snapshotId) return false;

    const legacyKey = v1KeyFor(record.userId, record.sessionId);
    const legacy = readRecord(target, legacyKey);
    if (legacy && legacy.snapshotId === record.snapshotId && legacy.generation === record.generation) {
      target.removeItem(legacyKey);
    }
    return true;
  } catch {
    return false;
  }
}

/** Clears a single checkpoint identity. Omitting snapshot/generation clears all records for that task (legacy API). */
export function clearFocusSession(userId: string, sessionId: string, snapshotId?: string, generation?: string): void {
  const target = storage();
  if (!target || !userId || !sessionId) return;
  try {
    for (let index = target.length - 1; index >= 0; index -= 1) {
      const key = target.key(index);
      if (!key || (!key.startsWith(V1_PREFIX) && !key.startsWith(V2_PREFIX))) continue;
      const record = readRecord(target, key);
      if (record?.userId !== userId || record.sessionId !== sessionId) continue;
      if (snapshotId && record.snapshotId !== snapshotId) continue;
      if (generation && record.generation !== generation) continue;
      target.removeItem(key);
    }
  } catch { /* preserve any checkpoint that storage could not safely remove */ }
}
