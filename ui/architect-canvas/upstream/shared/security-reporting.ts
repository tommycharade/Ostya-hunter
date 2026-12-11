import type { SecurityEvidence, SecurityFinding, SecurityPolicy, SecurityReport } from './design-security.ts';
export const SECURITY_REPORT_RULES_VERSION = 'ostya-design-security-v7';

const stable = (value: unknown): unknown => Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, stable(v)])) : value;
export const sameSecurityPolicy = (a: SecurityPolicy, b: SecurityPolicy) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
export const securityNotApplicable = (f: SecurityFinding) => f.applicability === 'Not applicable' && f.documentation !== 'Conflict';
export const securityContextPrompt = (f: SecurityFinding) => !securityNotApplicable(f) && f.documentation !== 'Conflict' && f.documentation !== 'Documented' && f.threat?.context === 'Needs context';
export const securityNeedsAction = (f: SecurityFinding) => !securityNotApplicable(f) && (f.documentation !== 'Documented' || f.applicability === 'Unresolved');
export const securityDocumented = (f: SecurityFinding) => f.documentation === 'Documented' && f.applicability === 'Applicable';
export const securityFindingGuidance = (f: SecurityFinding) => securityNotApplicable(f)
  ? f.applicabilityReason + ' No decision is required for this control.'
  : f.documentation === 'Documented' && f.applicability === 'Unresolved' ? 'The setting is documented, but applicability still needs clarification. ' + f.applicabilityReason + ' Confirm the applicable product or subtype before treating this as complete. Implementation remains unassessed.'
  : securityNeedsAction(f) ? (/Required design settings:\s*[A-Za-z]+\.\d+:|TLS-only bucket policy:\s*required/i.test(f.evidence.map(e=>e.quote).join('\n')) && f.controlId === 'S3.5'
    ? 'The saved text records a TLS requirement. Confirm the proposed deny-insecure-transport setting, scope and owner as an explicit design decision; a requirement alone is not a decision. ' + f.question : f.question)
  : 'This decision is documented for this saved revision. ' + (f.owner ? 'Its named owner is recorded. ' : 'Accountable ownership still needs clarification. ') + 'Implementation remains unassessed.';
export const securityPlatformGap = (f: SecurityFinding) => !!f.unsupported && f.title !== 'Service identity needs clarification';
export const securityStatusLabel = (f: SecurityFinding) => securityNotApplicable(f) ? 'Not applicable' : securityPlatformGap(f) ? 'Platform support needed' : f.documentation;
export const uniqueSecurityEvidence = (items: SecurityEvidence[]) => [...new Map(items.map(e => [JSON.stringify(stable(e)), e])).values()];

/** Resolve only against this report's frozen publication, never live inventory. */
export function securityEvidenceLabel(e: SecurityEvidence, report?: Pick<SecurityReport, 'revisionId' | 'revisionNumber' | 'enterprise'> | null) {
  if (e.kind === 'Published capability') {
    const publications = report?.enterprise?.context.dependencies.flatMap(d => d.publication ? [d.publication] : []) || [];
    const source = publications.find(p =>
      e.revisionId === p.source.revisionId &&
      e.field.startsWith(`enterprise.${p.id}.publication.${p.version}.`) &&
      (!e.sourceVersion || e.sourceVersion === `${p.id}:${p.version}; source ${p.source.revisionId}`));
    return source
      ? `Published capability · ${source.definition.name} · ${source.source.name} v${source.source.revisionNumber} · publication v${source.version}`
      : 'Published capability · Source details unavailable';
  }
  return `${e.kind} · ${e.revisionId === report?.revisionId ? `v${report.revisionNumber}` : 'Earlier saved revision'}`;
}

/** Counts are overlapping documentation dimensions, never a security score. */
export function securityReportCounts(rows: SecurityFinding[]) {
  const missing = rows.filter(f => securityNeedsAction(f) && f.documentation === 'Needs clarification' && !f.unsupported && !securityContextPrompt(f));
  return {
    unresolved: rows.filter(f => f.applicability === 'Unresolved').length,
    missing: missing.length,
    decisions: new Set(missing.map(f => f.section === 'Connections' ? f.subject : f.id)).size,
    conflicts: rows.filter(f => f.documentation === 'Conflict').length,
    unsupported: rows.filter(f => f.unsupported).length,
    context: rows.filter(securityContextPrompt).length,
    notApplicable: rows.filter(securityNotApplicable).length,
  };
}
export function securitySubjectOptions(rows: SecurityFinding[]) {
  const subjects = new Map<string, string>();
  // Legacy reports can contain generic labels on user-added threats. Prefer the
  // canonical service/connection row rather than whichever row sorts last.
  for (const f of [...rows].sort((a, b) => Number(!!a.threat) - Number(!!b.threat)))
    if (!subjects.has(f.subject)) subjects.set(f.subject, f.subjectLabel);
  return [...subjects].map(([value, label]) => ({ value, label }));
}
export function groupSecurityFindings(rows: SecurityFinding[]) {
  const groups = new Map<string, SecurityFinding[]>();
  for (const f of rows) groups.set(f.subject, [...(groups.get(f.subject) || []), f]);
  return [...groups.values()];
}

const labels: Record<string, string> = { value: 'Decision', rationale: 'Rationale', actor: 'Recorded by', at: 'Recorded at', text: 'Requirement', behaviour: 'Required settings', obligations: 'Workload obligations', provision: 'Declared provision', responsibility: 'Responsibility', owner: 'Owner', scope: 'Scope', scopeName: 'Scope name', mechanism: 'Mechanism', lifecycle: 'Lifecycle', caller: 'Caller', receiver: 'Receiver', actions: 'Allowed actions', enforcement: 'Enforcement', classification: 'Data classification', direction: 'Direction', retention: 'Retention', residency: 'Residency', protocol: 'Protocol', encryption: 'Encryption', exposure: 'Exposure', source: 'Source trust zone', destination: 'Destination trust zone', boundary: 'Trust boundary', logging: 'Logging', failure: 'Failure handling', preventive: 'Preventive mitigation', detective: 'Detective mitigation', response: 'Response mitigation', title: 'Title', scenario: 'Scenario', impact: 'Impact', actorAssumptions: 'Actor assumptions', priority: 'Priority', priorityRationale: 'Priority rationale', disposition: 'Disposition', controlIds: 'Control references', references: 'Policy references' };
/** Human fields only. Exact bytes/IDs remain in a separate technical disclosure. */
export function readableSecurityValue(raw: string, depth = 0): { label: string; value: string }[] | null {
  if (depth > 2) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (Array.isArray(parsed)) {
    // Consumer obligations are a bounded, human-readable list. Identifiers stay
    // in Technical evidence and the lossless JSON export.
    if (!parsed.length || parsed.some(v=>!v || typeof v !== 'object' || Array.isArray(v) || typeof v.decision !== 'string' || typeof v.owner !== 'string')) return null;
    return parsed.slice(0,30).flatMap((v,i)=>[
      {label:`Decision ${i+1}`,value:v.decision},
      {label:'Owner',value:v.owner},
      {label:'Documentation status',value:v.state === 'documented' ? 'Documented design decision' : v.state === 'conflict' ? 'Conflict' : 'Needs clarification'},
      ...(typeof v.evidence?.quote === 'string' ? [{label:'Saved evidence',value:v.evidence.quote}] : []),
    ]);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  return Object.entries(parsed).flatMap(([key, value]) => {
    if (!labels[key]) return [];
    if (key === 'value' && typeof value === 'string') {
      const nested = readableSecurityValue(value, depth + 1);
      if (nested?.length) return nested;
    }
    if (typeof value === 'string' && value.trim()) return [{ label: labels[key], value }];
    if (Array.isArray(value) && value.length && value.every(v => typeof v === 'string')) return [{ label: labels[key], value: value.join(', ') }];
    return [];
  });
}
export function securityMarkdownValue(raw: string) {
  const fields = readableSecurityValue(raw);
  return fields?.length ? '\n' + fields.map(f => '- ' + f.label + ': ' + f.value).join('\n') : raw;
}

/** Review ordering is documentation triage, never a severity or compliance score. */
export function securityReviewFirst(rows: SecurityFinding[], limit = 6) {
  const priority = (f: SecurityFinding) => f.documentation === 'Conflict' ? 0 : f.unsupported ? 1 : f.category === 'Workload product guidance' ? 2 : f.threat?.origin === 'User-added threat' ? 3 : f.applicability === 'Unresolved' ? 4 : 5;
  const candidates = rows.filter(f => securityNeedsAction(f) && !securityContextPrompt(f) && !f.id.startsWith('principle/'));
  const seen = new Set<string>();
  return [...candidates].sort((a,b)=>priority(a)-priority(b)||a.id.localeCompare(b.id)).filter(f=>{
    const key = f.section === 'Connections' ? f.subject : f.id;
    if(seen.has(key))return false;seen.add(key);return true;
  }).slice(0,limit);
}
