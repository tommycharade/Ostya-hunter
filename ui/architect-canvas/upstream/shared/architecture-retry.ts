import type { DesignSnapshot } from './design-snapshot.ts';
import type { ArchitecturalProfile } from './architectural-profiles.ts';
import type { SecurityPolicy } from './design-security.ts';
import type { CustomService } from './custom-services.ts';

export type ArchitectureRetryContext = {
  snapshot: DesignSnapshot;
  profile?: ArchitecturalProfile | null;
  profileSelectionKey?: string;
  securityPolicy?: SecurityPolicy;
  customServices?: CustomService[];
};
const stable = (value: unknown): unknown => Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, stable(v)])) : value;
export const sameRetryValue = (a: unknown, b: unknown) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));

/** Retrying is a replay, not permission to silently retarget a saved request. */
export function assertArchitectureRetryContext(original: ArchitectureRetryContext, current: ArchitectureRetryContext) {
  if (!sameRetryValue(original.snapshot, current.snapshot) ||
    !sameRetryValue(original.profile || null, current.profile || null) ||
    original.profileSelectionKey !== current.profileSelectionKey ||
    !sameRetryValue(original.securityPolicy || null, current.securityPolicy || null) ||
    !sameRetryValue(original.customServices || [], current.customServices || []))
    throw new Error('The design or its guidance changed since this request. Send a new message with the current design and settings. Earlier versions are preserved.');
}

export type ArchitectureRetryEntry = { requestId: string; mode: 'reconnect' | 'retry'; message: string };
export type ArchitectureRetryEntries = Record<string, ArchitectureRetryEntry>;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
/** Browser recovery stores opaque IDs and safe errors, never hosted request bodies. */
export function parseArchitectureRetries(raw: string | null): ArchitectureRetryEntries {
  try {
    const value = JSON.parse(raw || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).slice(-20).filter(([id, v]: [string, any]) => uuid.test(id) && v && uuid.test(v.requestId) && ['reconnect', 'retry'].includes(v.mode) && typeof v.message === 'string' && v.message.length <= 1000).map(([id, v]: [string, any]) => [id, { requestId: v.requestId, mode: v.mode, message: v.message }]));
  } catch { return {}; }
}
