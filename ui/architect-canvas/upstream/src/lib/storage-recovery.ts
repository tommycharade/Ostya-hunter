export type BrowserStore = Pick<Storage, "getItem" | "setItem">;
export type StorageRecovery = { reason: string; raw: string | null; recovered: number; quarantined: number };
export type SavedSession<T> = { key: string; raw: string | null; value: T; recovery: StorageRecovery | null };
export function savedBackupKeys(store: Pick<Storage,"length" | "key">, key: string) {
  const keys: string[] = [];
  for (let i=0; i<store.length; i++) {
    const name=store.key(i);
    if (name?.startsWith(`${key}.recovery.v1.`)) keys.push(name);
  }
  return keys.sort();
}

/** Read only. Never repair, prune a revision or write a seed over saved bytes. */
export function readSaved<T>(store: BrowserStore, key: string, fallback: () => T, valid: (v: unknown) => v is T,
  recover?: (v: unknown) => { value: T; recovered: number; quarantined: number }) : SavedSession<T> {
  let raw: string | null = null;
  try {
    raw = store.getItem(key);
    if (raw === null) return { key, raw, value: fallback(), recovery: null };
    const parsed: unknown = JSON.parse(raw);
    if (valid(parsed)) return { key, raw, value: parsed, recovery: null };
    const partial = recover?.(parsed);
    return { key, raw, value: partial?.value ?? fallback(), recovery: {
      raw, reason: "Some saved data could not be read. The original is preserved.", recovered: partial?.recovered ?? 0, quarantined: partial?.quarantined ?? 0,
    } };
  } catch {
    return { key, raw, value: recover?.(undefined).value ?? fallback(), recovery: { raw, recovered: 0, quarantined: 0,
      reason: raw === null ? "Browser storage could not be read. Saving is paused." : "Saved data is not valid JSON. The original is preserved.",
    } };
  }
}

/** Guard against a second tab overwriting a newer portfolio. */
export function persistSaved<T>(store: BrowserStore, session: SavedSession<T>, value: T) {
  if (session.recovery) throw new Error("Saving is paused until recovery is reviewed.");
  if (store.getItem(session.key) !== session.raw) throw new Error("Saved data changed in another tab. Reload before saving; this session has not overwritten it.");
  const bytes = JSON.stringify(value);
  store.setItem(session.key, bytes);
  session.raw = bytes;
}

/** Explicit recovery only. Backup must be written and read back before replacing the original. */
export function resumeSaved<T>(store: BrowserStore, session: SavedSession<T>, value: T, id = crypto.randomUUID()) {
  if (!session.recovery || session.raw === null) throw new Error("Reload after browser storage becomes available. Saving remains paused.");
  if (store.getItem(session.key) !== session.raw) throw new Error("Saved data changed in another tab. Reload before recovery.");
  const backup = `${session.key}.recovery.v1.${id}`;
  if (store.getItem(backup) !== null) throw new Error("Recovery backup already exists. Retry with a new backup identity.");
  store.setItem(backup, session.raw);
  if (store.getItem(backup) !== session.raw) throw new Error("The recovery backup could not be verified. Saving remains paused.");
  // Recheck after the backup; never replace newer bytes from another tab.
  if (store.getItem(session.key) !== session.raw) throw new Error("Saved data changed during recovery. The backup is preserved; reload before saving.");
  const bytes = JSON.stringify(value);
  store.setItem(session.key, bytes);
  session.raw = bytes; session.recovery = null;
  return backup;
}
