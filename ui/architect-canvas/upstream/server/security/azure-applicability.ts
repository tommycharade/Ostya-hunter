import type { AzureDesignControl } from '../../shared/azure-security-catalogue.ts';
type Fact = { value: string | null; conflict: boolean };
export const AZURE_APPLICABILITY_VERSION = 'ostya-azure-security-applicability-v1';
export function azureControlApplicability(control: AzureDesignControl, text: string, facts: Record<string, Fact>) {
  const field = control.applicabilityFields[0], fact = facts[field];
  const candidates = new Set<string>();
  if (fact?.value) {
    const value = fact.value.trim().toLowerCase().replace(/[ _]+/g, '-');
    const aliases: Record<string, string> = { 'elastic-premium':'premium', 'sql':'nosql', 'sql-api':'nosql', 'nosql-api':'nosql', 'blob-storage':'blob', 'blobs':'blob', 'table-storage':'table', 'tables':'table', 'queue-storage':'queue', 'queues':'queue' };
    candidates.add(aliases[value] || value);
  }
  const infer = (key: string, pattern: RegExp) => { if (pattern.test(text)) candidates.add(key); };
  if (control.condition === 'functions-private-link') {
    infer('flex-consumption', /\bFlex Consumption\b/i); infer('premium', /\b(?:Elastic )?Premium\b/i);
    infer('dedicated', /\bDedicated\b/i); infer('consumption', /(?<!Flex )\bConsumption\b/i);
  } else if (control.condition === 'servicebus-premium') {
    for (const tier of ['basic','standard','premium']) infer(tier, new RegExp('\\b'+tier+'\\b','i'));
  } else if (control.condition === 'cosmos-nosql') {
    infer('nosql', /\b(?:NoSQL|SQL API)\b/i);
    for (const api of ['mongodb','cassandra','gremlin']) infer(api, new RegExp('\\b'+api+'\\b','i'));
    infer('table', /\bTable API\b/i);
  } else if (control.condition === 'storage-data-identity') {
    for (const name of ['blob','table','queue','files']) infer(name, new RegExp('\\b'+name+'s?(?: Storage)?\\b','i'));
  }
  const storageSubset = control.condition === 'storage-data-identity' && [...candidates].every(v => ['blob','table','queue'].includes(v));
  const conflict = !!fact?.conflict || (candidates.size > 1 && !storageSubset);
  if (conflict) return { applicability: 'Unresolved' as const, reason: 'Conflicting product, plan or API declarations require explicit resolution.', conflict: true };
  if (control.condition === 'always') return { applicability: 'Applicable' as const, reason: 'Saved service identity matches this reviewed Azure mapping.', conflict: false };
  const value = [...candidates][0], supported = control.condition === 'functions-private-link' ? ['flex-consumption','premium','dedicated']
    : control.condition === 'servicebus-premium' ? ['premium'] : control.condition === 'cosmos-nosql' ? ['nosql'] : ['blob','table','queue'];
  if (value && supported.includes(value)) return { applicability: 'Applicable' as const, reason: `Explicit ${field}: ${value}. ${control.coverageNotes}`, conflict: false };
  const excluded = control.condition === 'functions-private-link' ? ['consumption'] : control.condition === 'servicebus-premium' ? ['basic','standard'] : control.condition === 'cosmos-nosql' ? ['mongodb','cassandra','gremlin','table'] : [];
  if (value && excluded.includes(value)) return { applicability: 'Not applicable' as const, reason: `Explicit ${field}: ${value}; this specific feature mapping does not apply. Alternative security controls require separate review. ${control.coverageNotes}`, conflict: false };
  return { applicability: 'Unresolved' as const, reason: `Confirm ${field} (${supported.join(', ')} are covered). Unknown or unsupported variants remain unresolved. ${control.coverageNotes}`, conflict: false };
}
