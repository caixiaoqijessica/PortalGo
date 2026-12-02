/** Server-only. Firestore implementations of the guardrail stores. */
import { FieldValue } from "firebase-admin/firestore";
import { getFirestoreDb } from "../firebase-admin";
import type { CounterSpec, CounterStore, ReserveOutcome } from "./limits";
import type { AuditEntry, FlagStore, GenerationFlag } from "./flags";
import { validateSetting, type ExperimentConfig, type ExperimentSetting } from "../experiments/config";
import { EXPERIMENT_KEYS, type ExperimentKey } from "../experiments/definitions";
import type { ExperimentConfigStore } from "../experiments/store";
import { sanitizeAlertState, type AlertState } from "../observability/alerts";

const COUNTERS = "usage_counters";
const CONFIG = "config";
const RUNTIME_DOC = "runtime";
const EXPERIMENTS_DOC = "experiments";
const ALERTS_DOC = "alerts";
const AUDIT = "admin_audit";

/**
 * Counters live in `usage_counters/{key}` with `{ count, expireAt }`.
 * Add a Firestore TTL policy on `expireAt` (Console → Firestore → TTL) to clean them up.
 */
export class FirestoreCounterStore implements CounterStore {
  async reserve(specs: CounterSpec[]): Promise<ReserveOutcome> {
    const db = getFirestoreDb();
    const refs = specs.map((s) => db.collection(COUNTERS).doc(s.key));

    return db.runTransaction(async (tx) => {
      const snaps = await tx.getAll(...refs);

      for (let i = 0; i < specs.length; i++) {
        const count = Number(snaps[i].data()?.count ?? 0);
        if (count >= specs[i].limit) {
          return { ok: false as const, key: specs[i].key };
        }
      }

      refs.forEach((ref, i) => {
        tx.set(
          ref,
          {
            count: FieldValue.increment(1),
            expireAt: specs[i].expiresAt,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      });
      return { ok: true as const };
    });
  }

  async release(keys: string[]): Promise<void> {
    const db = getFirestoreDb();
    const batch = db.batch();
    for (const key of keys) {
      batch.set(
        db.collection(COUNTERS).doc(key),
        { count: FieldValue.increment(-1), updatedAt: new Date().toISOString() },
        { merge: true }
      );
    }
    await batch.commit();
  }

  async get(key: string): Promise<number> {
    const snap = await getFirestoreDb().collection(COUNTERS).doc(key).get();
    return Number(snap.data()?.count ?? 0);
  }
}

/**
 * Experiment allocations in `config/experiments` (one field per experiment key). Each change
 * also appends an `admin_audit` entry.
 */
export class FirestoreExperimentStore implements ExperimentConfigStore {
  async read(): Promise<ExperimentConfig> {
    const snap = await getFirestoreDb()
      .collection(CONFIG)
      .doc(EXPERIMENTS_DOC)
      .get();
    if (!snap.exists) return {};

    const data = snap.data() ?? {};
    const out: ExperimentConfig = {};
    for (const key of EXPERIMENT_KEYS) {
      const raw = data[key];
      if (!raw || typeof raw !== "object") continue;
      // Re-validate on read: a hand-edited or half-written setting must never enable a broken
      // arm. Invalid settings are ignored, which means "control for everyone".
      const checked = validateSetting(key, {
        treatmentPercent: raw.treatmentPercent,
        params: raw.params,
        note: raw.note,
      });
      if (checked.ok) {
        out[key] = {
          ...checked.value,
          updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : undefined,
        };
      }
    }
    return out;
  }

  async write(
    key: ExperimentKey,
    setting: ExperimentSetting,
    previous: ExperimentSetting | undefined,
    now: Date
  ): Promise<void> {
    const db = getFirestoreDb();
    const at = now.toISOString();
    const batch = db.batch();

    // mergeFields replaces this experiment's whole map (so removed params don't linger)
    // without touching the other experiments.
    batch.set(
      db.collection(CONFIG).doc(EXPERIMENTS_DOC),
      { [key]: setting },
      { mergeFields: [key] }
    );
    batch.set(db.collection(AUDIT).doc(), {
      action: "experiment_update",
      enabled: setting.treatmentPercent > 0,
      detail: `${key}: ${previous?.treatmentPercent ?? 0}% → ${setting.treatmentPercent}%`,
      at,
      note: setting.note ?? null,
    });
    await batch.commit();
  }
}

/** Flag in `config/runtime`; each change also appends a document to `admin_audit`. */
export class FirestoreFlagStore implements FlagStore {
  async readGenerationFlag(): Promise<GenerationFlag | null> {
    const snap = await getFirestoreDb()
      .collection(CONFIG)
      .doc(RUNTIME_DOC)
      .get();
    if (!snap.exists) return null;
    const data = snap.data() ?? {};
    if (typeof data.generationEnabled !== "boolean") return null;
    return {
      enabled: data.generationEnabled,
      updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : undefined,
      note: typeof data.note === "string" ? data.note : undefined,
    };
  }

  async writeGenerationFlag(
    enabled: boolean,
    note: string | undefined,
    now: Date
  ): Promise<void> {
    const db = getFirestoreDb();
    const at = now.toISOString();
    const batch = db.batch();

    batch.set(
      db.collection(CONFIG).doc(RUNTIME_DOC),
      { generationEnabled: enabled, updatedAt: at, note: note ?? null },
      { merge: true }
    );
    batch.set(db.collection(AUDIT).doc(), {
      action: enabled ? "resume_generation" : "pause_generation",
      enabled,
      at,
      note: note ?? null,
    });
    await batch.commit();
  }

  async recentAudit(limit: number): Promise<AuditEntry[]> {
    const snap = await getFirestoreDb()
      .collection(AUDIT)
      .orderBy("at", "desc")
      .limit(limit)
      .get();

    return snap.docs.map((doc) => {
      const d = doc.data();
      const action: AuditEntry["action"] =
        d.action === "experiment_update"
          ? "experiment_update"
          : d.enabled
            ? "resume_generation"
            : "pause_generation";
      return {
        action,
        enabled: typeof d.enabled === "boolean" ? d.enabled : undefined,
        detail: typeof d.detail === "string" ? d.detail : undefined,
        at: String(d.at ?? ""),
        note: typeof d.note === "string" ? d.note : undefined,
      } satisfies AuditEntry;
    });
  }
}

/**
 * Alert de-duplication state in `config/alerts`: which alerts are active, since when, and when
 * they were last announced. Replaced wholesale on every write so cleared alerts disappear.
 */
export class FirestoreAlertStateStore {
  async read(): Promise<AlertState> {
    const snap = await getFirestoreDb().collection(CONFIG).doc(ALERTS_DOC).get();
    return sanitizeAlertState(snap.exists ? snap.data() : {});
  }

  async write(state: AlertState): Promise<void> {
    await getFirestoreDb()
      .collection(CONFIG)
      .doc(ALERTS_DOC)
      .set({ ...state, updatedAt: new Date().toISOString() });
  }
}
