import {applyInheritedDocumentation} from './enterprise.ts';
import {enterpriseReport} from '../enterprise/domain.ts';
import type {EnterpriseReport} from '../../shared/enterprise.ts';
import {awsControlApplicability,AWS_APPLICABILITY_VERSION} from './aws-applicability.ts';
import {fullAwsControl,securityControlMatchesService} from '../../shared/aws-security-catalogue-v3.ts';
import {
  connectionDetailMissing,
  namedSecurityValues,
  connectionFields,
} from "../../shared/security-connections.ts";
import { sha256Hex } from "../review-hash.ts";
import {
  PROFILE_COMPUTE_VERSION,
  profileComputeEvidence,
} from "../../shared/profile-compute.ts";
import { computePolicies } from "../../shared/architectural-profiles.ts";
import { uniqueSecurityEvidence, SECURITY_REPORT_RULES_VERSION } from "../../shared/security-reporting.ts";
import { compileMermaid } from "../../shared/infrastructure/diagrams.ts";
import { securityCatalogueFor, LEGACY_AZURE_CATALOGUE } from '../../shared/security-catalogues.ts';
import { azureControlApplicability, AZURE_APPLICABILITY_VERSION } from './azure-applicability.ts';
import {
  resolveServiceIdentity,
  SERVICE_IDENTITY_RULES_VERSION,
} from "../../shared/service-identity.ts";
import {
  securityPolicySchema,
  securityAnnotationsSchema,
  connectionTopics,
  emptySecurityAnnotations,
} from "../../shared/design-security.ts";
import type {
  SecurityReport,
  SecurityPolicy,
  SecurityFinding,
  SecurityEvidence,
  SecurityAnnotations,
} from "../../shared/design-security.ts";
import type { DesignSnapshot } from "../../shared/design-snapshot.ts";
import {
  THREAT_PATTERNS,
  THREAT_RULES_VERSION,
} from "./catalogue.ts";
export const SECURITY_RULES_VERSION = SECURITY_REPORT_RULES_VERSION;
const SOURCE_ATOM = /^([A-Za-z0-9_. -]+)\s*[:=]\s*(.{1,1500}?)\.?$/;
const UNCONFIRMED_TEXT =
  /\b(?:should|must|might|could|planned|assume|assumption|recommend|unknown|tbd|unspecified|unresolved|not documented)\b|\?/i;
const S3_SUBTYPE_SENTENCE = /^(?:(?:The|This) bucket is|This is) (?:a )?(?:(?:separate|private|public)\s+)*(general-purpose|directory)(?: S3)? bucket(?:[,.;]| with\b|$)/i;
const CONTROLLED_VALUE_KEY = /^(?:[A-Za-z][A-Za-z0-9]*\.\d+|Azure\.[A-Za-z0-9]+\.(?:[A-Z]{2}-\d+|[A-Za-z]+\.\d+)|subtype|vpc|auth-mode|auth-flow|private-integration|custom-domain|cache-enabled|origin-type|key-algorithm|certificate-source|engine|container-orchestrator|package-type|applicability\.[A-Za-z]+\.\d+|hosting-plan|cosmos-api|service-bus-tier|storage-service)$/i;

const canonical = (v: any): any =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .filter((k) => v[k] !== undefined)
            .map((k) => [k, canonical(v[k])]),
        )
      : v;
export const securityHash = (v: unknown) =>
  sha256Hex(JSON.stringify(canonical(v)));
export const connectionReference = (
  index: number,
  edge: { from: string; to: string },
) => `edge:${index}:${edge.from}:${edge.to}`;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const rank = (f: SecurityFinding) =>
  f.documentation === "Conflict"
    ? 0
    : f.applicability === 'Not applicable'
      ? 6
    : f.threat?.context === 'Needs context'
      ? 7
    : f.unsupported
      ? 4
    : f.applicability === "Unresolved"
      ? 1
      : f.documentation === "Needs clarification" ? 2 : 5;
const threatMeaning = (f: SecurityFinding) => ({
  evidence: f.evidence.map(({ revisionId: _revisionId, ...e }) => e),
  documentation: f.documentation, owner: f.owner, exception: f.exception,
  threat: f.threat && Object.fromEntries(Object.entries(f.threat).filter(([key]) => key !== 'change')),
});
export function securitySemanticInput(snapshot: DesignSnapshot) {
  const d = snapshot.revision.architecture.design;
  if (!d || d.agent || snapshot.kind === "agent")
    throw Error("Choose a saved cloud architecture design.");
  return {
    projectName: snapshot.name,
    projectDescription: snapshot.description,
    ...(snapshot.revision.architecture.enterprise?{enterprise:snapshot.revision.architecture.enterprise}:{}),
    provider: snapshot.provider,
    region: snapshot.region,
    summary: d.summary,
    assumptions: d.assumptions,
    services: d.services,
    customServiceBindings: d.customServiceBindings || [],
    customServiceSnapshots: (d.customServiceSnapshots || []).map(
      ({
        iconDataUrl: _icon,
        updatedAt: _updatedAt,
        version: _version,
        ...service
      }) => service,
    ),
    nodes: d.graph.nodes.map(({ id, label }) => ({ id, label })),
    edges: d.graph.edges,
  };
}
export function assessDesignSecurity(
  snapshot: DesignSnapshot,
  rawPolicy: SecurityPolicy,
  rawAnnotations: SecurityAnnotations = emptySecurityAnnotations(),
  context: SecurityReport["assessmentContext"] = "Frozen revision policy",
  previous: SecurityReport | null = null,
  now = new Date().toISOString(),
  enterpriseAssessment?:EnterpriseReport|null,
): SecurityReport {
  const semantic = securitySemanticInput(snapshot),
    design = snapshot.revision.architecture.design!,
    policy = structuredClone(rawPolicy);
  securityPolicySchema.parse(policy);
  const annotations = securityAnnotationsSchema.parse(rawAnnotations);
  if (previous) {
    const sameDesign = previous.binding.designSha256 === securityHash(semantic);
    if (sameDesign)
      for (const f of previous.annotations.facts)
        if (
          f.designSha256 === securityHash(semantic) &&
          !annotations.facts.some(
            (n) => n.subject === f.subject && n.key === f.key,
          )
        )
          annotations.facts.push(structuredClone(f));
    for (const e of previous.annotations.exceptions)
      if (!annotations.exceptions.some((n) => n.id === e.id))
        annotations.exceptions.push(structuredClone(e));
    for (const t of previous.annotations.threats)
      if (!annotations.threats.some((n) => n.id === t.id))
        annotations.threats.push({
          ...structuredClone(t),
          disposition:
            sameDesign && previous.binding.policySha256 === securityHash(policy)
              ? t.disposition
              : "Needs review",
        });
  }
  if (policy.baseline && policy.baseline.provider !== snapshot.provider)
    throw Error("The account baseline belongs to a different provider.");
  const selectedCatalogue = securityCatalogueFor(snapshot.provider, policy.catalogueVersion),
    catalogue = selectedCatalogue.controls,
    versions = {
      rules: SECURITY_RULES_VERSION,
      rulesSha256: securityHash({
        version: SECURITY_RULES_VERSION,
        recognisers: [SOURCE_ATOM, UNCONFIRMED_TEXT, CONTROLLED_VALUE_KEY, S3_SUBTYPE_SENTENCE].map(
          (r) => ({ source: r.source, flags: r.flags }),
        ),
        connectionFields,
        computeRules: PROFILE_COMPUTE_VERSION,
        azureApplicability: AZURE_APPLICABILITY_VERSION,
        ...("coverage" in selectedCatalogue ? {awsApplicability:AWS_APPLICABILITY_VERSION,awsCoverage:securityHash(selectedCatalogue.coverage)} : {}),
      }),
      threatsSha256: securityHash({
        version: THREAT_RULES_VERSION,
        patterns: THREAT_PATTERNS,
      }),
      catalogue: selectedCatalogue.version,
      catalogueSha256: securityHash(catalogue),
      threats: THREAT_RULES_VERSION,
      serviceIdentity: SERVICE_IDENTITY_RULES_VERSION,
      ...("coverage" in selectedCatalogue ? {coverageSha256:securityHash(selectedCatalogue.coverage)} : {}),
    };
  if (
    (versions.catalogueSha256 !== selectedCatalogue.sha256 ||
      (policy.catalogueSha256 &&
        policy.catalogueSha256 !== versions.catalogueSha256))
  )
    throw Error(
      "The frozen catalogue hash does not match the reviewed version. View the earlier report or explicitly assess the current catalogue.",
    );
  const inherited=enterpriseAssessment===undefined?enterpriseReport(snapshot,undefined,undefined,true):enterpriseAssessment;
  const binding = {
    ...(inherited?{enterpriseSha256:securityHash(inherited)}:{}),
    designSha256: securityHash(semantic),
    mermaidSha256: sha256Hex(compileMermaid(design.graph)),
    annotationsSha256: securityHash(annotations),
    policySha256: securityHash(policy),
  };
  const contextSha256 = securityHash({ design: semantic, policy, versions }),
    inputSha256 = securityHash({
      project: snapshot.projectId,
      revision: snapshot.revision.id,
      context,
      versions,
      binding,
      previous: previous?.id || null,
      exceptionDate: annotations.exceptions.length ? now.slice(0, 10) : null,
    });
  const findings: SecurityFinding[] = [];
  const evidence = (
    subject: string,
    field: string,
    quote: string,
    kind: SecurityEvidence["kind"] = "Saved design",
    sourceVersion?: string,
  ): SecurityEvidence => ({
    revisionId: snapshot.revision.id,
    subject,
    field,
    quote,
    kind,
    ...(sourceVersion ? { sourceVersion } : {}),
  });
  const sources = (subject: string): SecurityEvidence[] => {
    if (subject === "account") return [];
    if (subject.startsWith("edge:")) {
      const index = Number(subject.split(":")[1]),
        edge = design.graph.edges[index];
      return edge
        ? [evidence(subject, `graph.edges[${index}].label`, edge.label)]
        : [];
    }
    const n = design.graph.nodes.find((n) => n.id === subject),
      s = design.services.find((s) => s.nodeId === subject);
    const binding = design.customServiceBindings?.find(
        (b) => b.nodeId === subject,
      ),
      custom = design.customServiceSnapshots?.find(
        (c) => c.id === binding?.serviceId,
      );
    return n && s
      ? [
          evidence(subject, "graph.nodes.label", n.label),
          evidence(subject, "services.role", s.role),
          evidence(subject, "services.description", s.description),
          ...(custom
            ? [
                "description",
                "protocol",
                "endpoint",
                "authentication",
                "connectionNotes",
              ].flatMap((field) => {
                const value = custom[field as keyof typeof custom];
                return typeof value === "string" && value
                  ? [
                      evidence(
                        subject,
                        "customServiceSnapshots." + custom.id + "." + field,
                        value,
                      ),
                    ]
                  : [];
              })
            : []),
        ]
      : [];
  };
  // Deliberately narrow field:value syntax. Prose, questions and modal statements
  // remain context only; no general keyword search can produce a documented pass.
  const documented = (
    subject: string,
    key: string,
    requirementVersion?: string,
  ) => {
    const saved = sources(subject),
      facts: { value: string; source: SecurityEvidence; state: string }[] = [];
    for (const s of saved) {
      if (!s.field.endsWith("description") && !s.field.endsWith(".label"))
        continue;
      if (key === 'subtype' && s.field === 'services.description') {
        for (const sentence of s.quote.split(/(?<=[.!?])\s+/)) {
          const subtype = sentence.match(S3_SUBTYPE_SENTENCE);
          if (subtype && !UNCONFIRMED_TEXT.test(sentence)) facts.push({value:subtype[1].toLowerCase(), source:{...s,quote:sentence},state:'Documented'});
        }
      }
      for (const part of s.quote.split(/[;\n]/)) {
        // Recognise an explicitly documented decision prefix, never a requirement prefix.
        const atom = part.trim().replace(/^Design decision(?:s)?:\s*/i, '');
        const match = atom.match(SOURCE_ATOM);
        if (
          match &&
          match[1].toLowerCase() === key.toLowerCase() &&
          !UNCONFIRMED_TEXT.test(match[2])
        )
          facts.push({
            value: match[2],
            source: { ...s, quote: part.trim() },
            state: "Documented",
          });
      }
    }
    for (const f of annotations.facts.filter(
      (f) =>
        f.subject === subject &&
        f.key === key &&
        (!requirementVersion || f.requirementVersion === requirementVersion),
    ))
      facts.push({
        value: f.value,
        state:
          UNCONFIRMED_TEXT.test(f.value)
            ? "Unknown"
            : f.state,
        source: {
          ...evidence(
            subject,
            "securityAnnotations.facts." + f.id,
            JSON.stringify(f),
            "User confirmation",
            f.requirementVersion,
          ),
          revisionId: f.sourceRevisionId || snapshot.revision.id,
        },
      });
    const values = [
      ...new Set(
        facts
          .filter((f) => f.state === "Documented")
          .map((f) =>
            CONTROLLED_VALUE_KEY.test(key) ? f.value.toLowerCase() : f.value,
          ),
      ),
    ];
    return {
      facts,
      conflict:
        values.length > 1 ||
        (facts.some((f) => f.state === "Not applicable") &&
          facts.some((f) => f.state === "Documented")),
      value: values.length === 1 ? values[0] : null,
    };
  };
  const add = (
    row: Partial<SecurityFinding> &
      Pick<
        SecurityFinding,
        | "id"
        | "section"
        | "subject"
        | "subjectLabel"
        | "title"
        | "requiredBehaviour"
      >,
  ) => {
    const fact = documented(
      row.subject,
      row.controlId || row.id.split("/").at(-1)!,
      row.controlId || row.id.startsWith("baseline/")
        ? row.requirementVersion || versions.catalogue
        : undefined,
    );
    let documentation: SecurityFinding["documentation"] = fact.conflict
      ? "Conflict"
      : fact.value
        ? "Documented"
        : "Needs clarification";
    if (row.controlId && fact.value && fact.value !== "enabled")
      documentation =
        fact.value === "disabled" ? "Conflict" : "Needs clarification";
    const owners = [documented(row.subject, 'owner'), documented(row.subject, 'accountable owner')];
    const structuredOwner = row.section === 'Connections'
      ? namedSecurityValues(fact.value, ['owner']).owner : undefined;
    const ownerValues = [...new Set([...owners.flatMap(o => o.facts.filter(f => f.state === 'Documented').map(f => f.value)), ...(structuredOwner ? [structuredOwner] : [])].map(v => v.trim()).filter(v => v && !/\b(?:unknown|unresolved|unspecified|tbd|not documented)\b/i.test(v)))];
    const ownershipConflict = owners.some(o => o.conflict) || ownerValues.length > 1;
    const owner = !ownershipConflict && ownerValues.length === 1 ? ownerValues[0] : '';
    const responsibility = documented(row.subject, 'responsibility');
    const base: SecurityFinding = {
      category: "Design documentation",
      requirementVersion: versions.rules,
      applicability: "Applicable",
      applicabilityReason:
        "The saved design identifies this subject; implementation remains unassessed.",
      documentation,
      provision: "Unknown",
      implementation: "Not assessed in this release",
      decision: fact.facts.map((f) => f.value).join(" / "),
      responsibility: responsibility.value || (owner ? 'Named design owner' : 'Unresolved'),
      owner,
      ...(ownershipConflict ? { ownershipIssue: 'Conflicting named owners require clarification; no owner was selected automatically.' } : {}),
      question:
        "Document the explicit design decision, applicable scope and accountable owner.",
      evidence: [...sources(row.subject), ...fact.facts.map((f) => f.source)],
      guidance: [],
      exception: "None",
      ...row,
    };
    base.evidence = uniqueSecurityEvidence([...base.evidence, ...fact.facts.map((f) => f.source), ...owners.flatMap(o => o.facts.map(f => f.source)), ...responsibility.facts.map(f => f.source)]);
    const ex = annotations.exceptions
      .filter((e) => e.findingId === base.id)
      .at(-1);
    if (ex) {
      base.exceptionRecord = ex;
      const dateExpired = Date.parse(ex.expiresAt) <= Date.parse(now) || ex.reviewDate < now.slice(0, 10);
      const contextChanged = ex.contextSha256 !== contextSha256 || ex.requirementVersion !== base.requirementVersion;
      base.exception = dateExpired ? 'Expired' : contextChanged ? 'Needs review' : ex.status;
      if (dateExpired) base.exceptionReason = 'The review or expiry date has passed.';
      else if (contextChanged) base.exceptionReason = 'Design, policy or assessment rules changed. Review this exception against the new context; its dates have not expired.';
    }
    findings.push(base);
    return base;
  };
  for (const control of catalogue.filter((c) => c.scope === "account"))
    add({
      id: "account/" + control.id,
      section: "Account and organisation",
      subject: "account",
      subjectLabel: "Cloud account",
      title: control.title,
      controlId: control.id,
      ...('severity' in control && control.severity ? { awsSeverity: control.severity } : {}),
      category: control.category,
      ...('mappingKind' in control ? {controlReference:{standard:control.membership,...(control.standardControlId?{id:control.standardControlId}:{}),mapping:control.mappingKind,reviewedAt:control.reviewedAt,coverageNotes:control.coverageNotes}} : {}),
      requiredBehaviour: control.requirement,
      requirementVersion: 'requirementVersion' in control && control.requirementVersion || versions.catalogue,
      applicability: policy.scope.account ? "Applicable" : "Unresolved",
      applicabilityReason: policy.scope.account
        ? "Account scope explicitly declared: " + policy.scope.account
        : "Account scope has not been declared; catalogue account requirements are retained even without a baseline.",
      question: control.question,
      guidance: [control.sourceUrl, control.membershipUrl],
    });
  for (const n of design.graph.nodes) {
    const s = design.services.find((s) => s.nodeId === n.id)!,
      subject = {
        nodeId: n.id,
        label: n.label,
        role: s.role,
        description: s.description,
        customService: design.customServiceBindings?.some(
          (b) => b.nodeId === n.id,
        ),
      },
      identity = resolveServiceIdentity(subject, snapshot.provider),
      controls = catalogue.filter(
        (c) => c.scope === "service" && securityControlMatchesService(c,identity.serviceKey),
      );
    if (
      identity.classification === "actor" ||
      identity.classification === "external"
    )
      continue;
    if ((!controls.length && !("coverage" in selectedCatalogue && selectedCatalogue.coverage?.services.some(c=>c.serviceKey===identity.serviceKey))) || identity.classification === "unresolved")
      add({
        id: "coverage/" + n.id,
        section: "Service controls",
        subject: n.id,
        subjectLabel: n.label,
        title:
          identity.classification === "unresolved"
            ? "Service identity needs clarification"
            : "Service catalogue coverage unsupported",
        requiredBehaviour: identity.classification === 'unresolved'
          ? 'Confirm the exact cloud product/subtype before selecting security controls.'
          : 'Review security requirements for this identified product outside the limited catalogue.',
        unsupported: true,
        applicability: "Unresolved",
        applicabilityReason: identity.reason,
        question: identity.classification === 'unresolved'
          ? 'Which exact cloud product/subtype is this?'
          : 'Platform coverage is needed for this product. Renaming the service or answering in chat cannot add reviewed catalogue controls.',
        evidence: sources(n.id),
      });
    for (const control of controls) {
      let applicability: SecurityFinding["applicability"] = "Applicable",
        reason =
          "Explicit service identity matches " + identity.serviceKey + ".";
      const subtype = documented(n.id, "subtype"),
        vpc = documented(n.id, "vpc");
      let applicabilityConflict = subtype.conflict || vpc.conflict;
      if (control.condition === "s3-general") {
        const text = n.label + " " + s.role;
        if (
          (subtype.value === "directory" &&
            /\bgeneral.purpose\b/i.test(text)) ||
          (subtype.value === "general-purpose" &&
            /\b(?:directory bucket|S3 Express)\b/i.test(text))
        )
          applicabilityConflict = true;
        if (
          /\b(?:directory bucket|S3 Express)\b/i.test(text) ||
          subtype.value === "directory"
        ) {
          applicability = "Not applicable";
          reason =
            "Explicit directory bucket; this general-purpose bucket control is not applicable.";
        } else if (
          !/\bgeneral.purpose\b/i.test(text) &&
          subtype.value !== "general-purpose"
        ) {
          applicability = "Unresolved";
          reason =
            "S3 bucket subtype is not explicit; keep candidate controls pending clarification.";
        }
      }
      if (control.condition === "rest-websocket") {
        const text = n.label + " " + s.role;
        if (
          (/\bHTTP API\b/i.test(text) &&
            ["rest", "websocket"].includes(subtype.value || "")) ||
          (/\bREST API\b|\bWebSocket\b/i.test(text) && subtype.value === "http")
        )
          applicabilityConflict = true;
        if (/\bHTTP API\b/i.test(text) || subtype.value === "http") {
          applicability = "Not applicable";
          reason =
            "Explicit HTTP API: execution logging control covers REST/WebSocket stages; HTTP access logging remains outside this selected control.";
        } else if (
          !/\bREST API\b|\bWebSocket\b/i.test(text) &&
          !["rest", "websocket"].includes(subtype.value || "")
        ) {
          applicability = "Unresolved";
          reason =
            "API Gateway subtype is unspecified; REST/WebSocket applicability is unresolved.";
        }
      }
      if (control.condition === "vpc") {
        if (vpc.value === "disabled") {
          applicability = "Not applicable";
          reason = "Explicitly not VPC-attached.";
        } else if (vpc.value !== "enabled") {
          applicability = "Unresolved";
          reason = "VPC attachment is unspecified.";
        }
      }
      if (applicabilityConflict) {
        applicability = "Unresolved";
        reason =
          "Conflicting subtype or applicability declarations require explicit resolution.";
      }
      if (control.condition === 'cognito-user-pool' || control.condition === 'cognito-password' || control.condition === 'cloudtrail-trail') {
        const userPool = control.condition.startsWith('cognito-');
        const text = n.label + ' ' + s.role;
        const target = userPool ? /\buser pools?\b/i : /\btrails?\b/i;
        const other = userPool ? /\bidentity pools?\b/i : /\bevent data stores?\b/i;
        if (target.test(text) && other.test(text)) { applicability='Unresolved';applicabilityConflict=true;reason='Conflicting resource subtypes require clarification.'; }
        else if (other.test(text)) {applicability='Not applicable';reason='This control targets '+(userPool?'user pools, not identity pools.':'trails, not event data stores.');}
        else if (!target.test(text)) {applicability='Unresolved';reason='Confirm the '+(userPool?'Cognito user-pool':'CloudTrail trail')+' resource subtype before applying this control.';}
      }
      const authMode = documented(n.id,'auth-mode');
      if(control.condition === 'cognito-password' && applicability === 'Applicable') {
        if(authMode.conflict) {applicability='Unresolved';applicabilityConflict=true;reason='Conflicting authentication modes require clarification.';}
        else if(authMode.value === 'federated' || authMode.value === 'passwordless') {applicability='Not applicable';reason='This control targets local password sign-in. Review MFA at the federated identity provider or passwordless boundary separately.';}
        else if(!['password','mixed'].includes(authMode.value || '')) {applicability='Unresolved';reason='Declare auth-mode as password, mixed, federated or passwordless; do not infer local authentication from a Cognito node.';}
      }
      const azure = 'provider'  in control && control.provider === 'Azure' ? control : null;
      const azureFacts = Object.fromEntries((azure?.applicabilityFields || []).map(key => [key, documented(n.id, key)]));
      if (azure) {
        const result = azureControlApplicability(azure, n.label + ' ' + s.role, azureFacts);
        applicability = result.applicability; reason = result.reason; applicabilityConflict = result.conflict;
      }
      const awsFacts=new Map<string,ReturnType<typeof documented>>();
      if(fullAwsControl(control)){
        const evaluated=awsControlApplicability(control,identity.serviceKey!,n.label+' '+s.role,key=>{const fact=documented(n.id,key);awsFacts.set(key,fact);return fact;});
        applicability=evaluated.applicability;reason=evaluated.reason;applicabilityConflict=evaluated.conflict;
      }
      const controlRow = add({
        id: "service/" + n.id + "/" + control.id,
        section: "Service controls",
        subject: n.id,
        subjectLabel: n.label,
        title: control.title,
        category: control.category,
        controlId: control.id,
        ...('severity' in control && control.severity ? { awsSeverity: control.severity } : {}),
        ...('mappingKind' in control ? { controlReference: { standard: control.membership, ...(control.standardControlId ? { id: control.standardControlId } : {}), mapping: control.mappingKind, reviewedAt: control.reviewedAt, coverageNotes: control.coverageNotes } } : {}),
        requirementVersion: 'requirementVersion' in control && control.requirementVersion || versions.catalogue,
        requiredBehaviour: control.requirement,
        applicability,
        applicabilityReason: reason,
        evidence: [
          ...sources(n.id),
          ...subtype.facts.map((f) => f.source),
          ...vpc.facts.map((f) => f.source),
          ...authMode.facts.map(f=>f.source),
          ...Object.values(azureFacts).flatMap(f => f.facts.map(f => f.source)),
          ...[...awsFacts.values()].flatMap(f=>f.facts.map(f=>f.source)),
        ],
        question: applicability === 'Not applicable' ? reason + ' No design decision is required for this control.' : azure && applicability === 'Unresolved' ? reason + ' ' + control.question : control.question,
        guidance: [...new Set([control.sourceUrl, control.membershipUrl, ...(azure?.currentGuidanceUrls || [])])],
      });
      if (applicabilityConflict) controlRow.documentation = "Conflict";
    }
  }
  if (snapshot.provider === "Azure" && selectedCatalogue.version === LEGACY_AZURE_CATALOGUE)
    add({
      id: "coverage/provider",
      section: "Service controls",
      subject: "account",
      subjectLabel: "Azure",
      title: "Azure control catalogue unsupported",
      requiredBehaviour:
        "Use a separately reviewed Azure catalogue. No AWS FSBP controls are applied.",
      unsupported: true,
      applicability: "Unresolved",
      applicabilityReason:
        "Only the limited AWS FSBP catalogue is included in this release.",
    });
  const baseline = policy.baseline;
  if (!baseline)
    add({
      id: "account/baseline",
      section: "Account and organisation",
      subject: "account",
      subjectLabel: "Account baseline",
      title:
        policy.selectionKey === "none"
          ? "No account baseline — explicit opt-out"
          : "No account baseline selected",
      requiredBehaviour:
        "Select or explicitly opt out of an account baseline. Service controls and threat documentation remain active.",
      applicability: "Unresolved",
      applicabilityReason:
        "No inherited cloud account requirements are asserted.",
    });
  if (baseline && !baseline.requirements.length)
    add({
      id: "account/empty-baseline",
      section: "Account and organisation",
      subject: "account",
      subjectLabel: baseline.name,
      title: "Baseline requirements not configured",
      requiredBehaviour:
        "Configure explicit cloud account requirements and workload obligations.",
      applicability: "Unresolved",
      applicabilityReason:
        "An empty named baseline cannot establish inheritance.",
    });
  if (baseline) {
    const scopeMatched =
      !!baseline.scopeName &&
      policy.scope[baseline.scope] === baseline.scopeName;
    for (const r of baseline.requirements) {
      const requirementScope =
          r.scope === "workload" ? snapshot.name : policy.scope[r.scope],
        applies =
          scopeMatched && !!r.scopeName && requirementScope === r.scopeName;
      add({
        id: "baseline/" + r.id,
        section: "Account and organisation",
        subject: "account",
        subjectLabel: baseline.name + " v" + baseline.version,
        title: r.title,
        category: r.category,
        requirementVersion: baseline.id + ":" + baseline.version,
        requiredBehaviour: r.text + " " + r.behaviour,
        applicability: applies ? "Applicable" : "Unresolved",
        applicabilityReason: applies
          ? "Baseline and requirement scope match the declared project context."
          : "Baseline or requirement scope is unspecified or does not match the project context; inheritance is unresolved.",
        provision: r.provision,
        responsibility: r.responsibility,
        owner: r.owner,
        question:
          "Workload obligations: " +
          (r.obligations || "Not specified. Define the workload contract.") +
          " Provision is a declaration, not verified implementation.",
        evidence: [
          evidence(
            "account",
            "baseline.requirements." + r.id,
            JSON.stringify(r),
            r.provision === "Centrally provided declaration"
              ? "Platform declaration"
              : "Requirement",
            baseline.id + ":" + baseline.version,
          ),
        ],
        guidance: r.references,
      });
    }
  }
  const connectionDetails = new Map<
    string,
    Record<string, ReturnType<typeof documented>>
  >();
  for (const [index, edge] of design.graph.edges.entries()) {
    const ref = connectionReference(index, edge),
      from = design.graph.nodes.find((n) => n.id === edge.from)!,
      to = design.graph.nodes.find((n) => n.id === edge.to)!,
      details: Record<string, ReturnType<typeof documented>> = {};
    connectionDetails.set(ref, details);
    for (const topic of connectionTopics) {
      const fact = documented(ref, topic);
      details[topic] = fact;
      const missing = connectionDetailMissing(topic, fact.value),
        sufficient = !!fact.value && !missing.length;
      const row = add({
        id: "connection/" + ref + "/" + topic,
        section: "Connections",
        subject: ref,
        subjectLabel:
          from.label + " → " + to.label + " (interaction " + (index + 1) + ")",
        title: topic[0].toUpperCase() + topic.slice(1),
        requiredBehaviour: {
          identity:
            "Name the initiating principal and receiving service identity.",
          authentication:
            "Specify identity verification, credential/token custody, expiry and revocation.",
          permissions:
            "Specify allowed actions, resource/data scope and the authorisation enforcement point.",
          data: "Classify transferred data, direction and retention/residency constraints.",
          transport:
            "Specify protocol, encryption enforcement and endpoint/network exposure.",
          trust:
            "Identify source and destination trust zones and account/tenant/external boundaries.",
          operations:
            "Name audit/incident owners, security events and failure/retry behaviour.",
        }[topic],
        question:
          "For this exact directed interaction, " +
          topic +
          ": " +
          (edge.label || "purpose unspecified") +
          ". A group, HTTPS label or arrow alone cannot establish authentication, permissions or trust.",
      });
      if (topic === "operations")
        row.question +=
          " If a response or callback is required, document it as a separate directed interaction; no reverse flow is assumed.";
      if (!fact.conflict && !sufficient && row.documentation === "Documented")
        row.documentation = "Needs clarification";
      if (!sufficient && missing.length)
        row.question += " Missing fields: " + missing.join(", ") + ".";
      if (fact.facts.some((f) => f.state === "Not applicable")) {
        if (!fact.conflict) row.documentation = "Documented";
        row.applicability = "Not applicable";
        row.applicabilityReason =
          "Explicit, revision-bound user declaration: " +
          fact.facts.map((f) => f.value).join("; ") +
          ". Rationale retained in evidence.";
      }
    }
    for (const pattern of THREAT_PATTERNS) {
      const relevant = details[pattern.topic],
        explicitNone =
          details.authentication.value?.toLowerCase() === "none" ||
          details.authentication.value?.toLowerCase() === "unauthenticated",
        sensitive =
          !!details.data.value &&
          /\b(?:personal|confidential|restricted|sensitive)\b/i.test(
            details.data.value,
          ),
        known =
          pattern.id === "entry" ? explicitNone && sensitive : !!relevant.value,
        mitigation = documented(ref, "mitigation." + pattern.id),
        owner = documented(ref, "owner");
      const mitigationValues = namedSecurityValues(
        mitigation.value,
        connectionFields.mitigation,
      );
      const threatEvidence = [
        ...sources(ref),
        ...sources(edge.from),
        ...sources(edge.to),
        ...relevant.facts.map((f) => f.source),
        ...mitigation.facts.map((f) => f.source),
        ...owner.facts.map((f) => f.source),
      ];
      const previousThreat = previous?.findings.find(
        (f) => f.id === "threat/" + ref + "/" + pattern.id,
      );
      const row = add({
        id: "threat/" + ref + "/" + pattern.id,
        section: "Workload threats",
        subject: ref,
        subjectLabel:
          from.label + " → " + to.label + " (interaction " + (index + 1) + ")",
        title: pattern.title,
        requiredBehaviour: pattern.mitigation,
        question:
          "Confirm actor/access assumptions, workload impact, prevention, detection, response and ownership. Missing information does not prove exposure.",
        documentation:
          mitigation.value &&
          !connectionDetailMissing("mitigation", mitigation.value).length
            ? "Documented"
            : "Needs clarification",
        owner: owner.value || mitigationValues.owner || "",
        evidence: threatEvidence,
        threat: {
          origin: "Ostya rule " + THREAT_RULES_VERSION + "/" + pattern.id,
          context: known ? "Potential threat" : "Needs context",
          scenario: pattern.scenario,
          impact: "Unknown — define business and data impact.",
          actorAssumptions: details.identity.value || "Unknown",
          preventive:
            mitigationValues.preventive ||
            (mitigation.value
              ? "User note: " + mitigation.value
              : "Proposed: " + pattern.mitigation),
          detective: mitigationValues.detective || "Not documented",
          response: mitigationValues.response || "Not documented",
          linkedControls: findings
            .filter(
              (f) => f.controlId && [edge.from, edge.to].includes(f.subject),
            )
            .map((f) => f.controlId!),
          connectionIds: [ref],
          priority: "Unknown",
          priorityBasis:
            "Impact and likelihood are not assessed; AWS severity is separate.",
          disposition: mitigation.value
            ? !connectionDetailMissing("mitigation", mitigation.value).length
              ? "Mitigation documented"
              : "Mitigation proposed"
            : "Needs review",
          change: "New",
        },
      });
      if (row.exception === "Accepted record")
        row.threat!.disposition = "Risk acceptance recorded";
      row.threat!.change = !previousThreat ? 'New' : securityHash(threatMeaning(previousThreat)) === securityHash(threatMeaning(row)) ? 'Unchanged' : 'Changed';
    }
  }
  for (const threat of annotations.threats) {
    const linked = connectionDetails.has(threat.subject)
      ? [threat.subject]
      : [];
    add({
      id: "user-threat/" + threat.id,
      section: "Workload threats",
      subject: threat.subject,
      subjectLabel: design.graph.nodes.find(n => n.id === threat.subject)?.label || findings.find(f => f.subject === threat.subject && !f.threat)?.subjectLabel || threat.subject,
      title: threat.title,
      requiredBehaviour:
        "Review the user-recorded threat and its preventive, detective and response mitigations.",
      owner: threat.owner,
      responsibility: threat.owner ? "Named threat owner" : "Unresolved",
      decision:
        threat.disposition === "Mitigation documented"
          ? "User-recorded mitigation decision; operational effectiveness is not assessed."
          : "User-recorded threat; mitigation needs review.",
      question:
        "Review the recorded scenario, mitigations, owner and priority basis when the design changes.",
      documentation:
        threat.disposition === "Mitigation documented"
          ? "Documented"
          : "Needs clarification",
      evidence: [
        evidence(
          threat.subject,
          "securityAnnotations.threats." + threat.id,
          JSON.stringify(threat),
          "User confirmation",
        ),
      ],
      threat: {
        origin: "User-added threat",
        context: "Potential threat",
        scenario: threat.scenario,
        impact: threat.impact,
        actorAssumptions: threat.actorAssumptions,
        preventive: threat.preventive,
        detective: threat.detective,
        response: threat.response,
        linkedControls: [],
        connectionIds: linked,
        priority: threat.priority,
        priorityBasis: threat.priorityRationale || "No rationale supplied.",
        disposition:
          threat.disposition === "Risk acceptance recorded"
            ? "Needs review"
            : threat.disposition,
        change: previous?.findings.some(
          (f) => f.id === "user-threat/" + threat.id,
        )
          ? "Changed"
          : "New",
      },
    });
  }
  // Reuse the controller's text-based compute interpretation, never artwork.
  // A matching primary region does not establish every resource's residency.
  if (policy.profile?.region) {
    const normalise = (value: string) =>
      value
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");
    const conflict =
      !!snapshot.region &&
      normalise(snapshot.region) !== normalise(policy.profile.region);
    add({
      id: "principle/region",
      section: "Account and organisation",
      subject: "account",
      subjectLabel: policy.profile.name + " v" + policy.profile.version,
      title: "Architectural profile region requirement",
      requiredBehaviour:
        "Keep regional resources and data in " + policy.profile.region + ".",
      documentation: conflict ? "Conflict" : "Needs clarification",
      applicability: "Applicable",
      applicabilityReason:
        "The selected profile explicitly sets the primary region; resource and data residency still need documentation.",
      evidence: [
        evidence(
          "account",
          "profile.region",
          policy.profile.region,
          "Requirement",
        ),
        evidence(
          "account",
          "snapshot.region",
          snapshot.region || "Not documented",
        ),
      ],
      question: conflict
        ? "Reconcile the saved primary region and selected profile explicitly."
        : "Document resource-level residency and any global-service exceptions; a primary region alone is insufficient.",
    });
  }
  if (policy.profile && policy.profile.compute !== "any") {
    const rows = profileComputeEvidence(policy.profile, {
      nodes: design.graph.nodes,
      services: design.services,
      customServiceBindings: design.customServiceBindings,
    });
    const conflicts = rows.filter((r) => r.conflict),
      uncertain = rows.filter((r) => r.uncertain);
    add({
      id: "principle/compute",
      section: "Account and organisation",
      subject: "account",
      subjectLabel: policy.profile.name + " v" + policy.profile.version,
      title: "Architectural profile compute requirement",
      requiredBehaviour: "Use " + computePolicies[policy.profile.compute] + ".",
      documentation: conflicts.length ? "Conflict" : "Needs clarification",
      applicability: uncertain.length ? "Unresolved" : "Applicable",
      applicabilityReason: uncertain.length
        ? "Some saved service definitions do not establish the compute product."
        : "Compute applicability uses saved service definitions and the existing profile rules.",
      evidence: [
        evidence(
          "account",
          "profile.compute",
          policy.profile.compute,
          "Requirement",
        ),
        ...rows
          .filter((r) => r.conflict || r.found || r.uncertain)
          .map((r) =>
            evidence(r.node.id, r.evidence.sourceId, r.evidence.quote),
          ),
      ],
      question: conflicts.length
        ? "Reconcile conflicting compute products with the selected profile explicitly."
        : "Confirm the compute scope and document how all applicable workloads follow this requirement; this register is not a profile compliance certificate.",
    });
  }
  // Exact contradictory field assertions in requirements remain visible. Free
  // prose is not interpreted as a waiver or a documented implementation fact.
  for (const [index, principle] of (policy.profile?.principles || []).entries())
    add({
      id: "principle/" + index,
      section: "Account and organisation",
      subject: "account",
      subjectLabel: policy.profile!.name + " v" + policy.profile!.version,
      title: "Architectural principle context",
      requiredBehaviour: principle,
      applicability: "Unresolved",
      applicabilityReason:
        "Free-form policy needs explicit scope and design evidence; this deterministic release does not infer semantic compliance.",
      evidence: [
        evidence(
          "account",
          "profile.principles." + index,
          principle,
          "Requirement",
        ),
      ],
      question:
        "Explain how this requirement applies to the workload and reconcile any conflicting decisions explicitly.",
    });
  const requirements = [
    ...(policy.profile?.principles || []).map((quote, i) => ({
      quote,
      field: "profile.principles." + i,
    })),
    ...(baseline &&
    baseline.scopeName &&
    policy.scope[baseline.scope] === baseline.scopeName
      ? baseline.requirements.filter(
          (r) =>
            r.scopeName &&
            (r.scope === "workload" ? snapshot.name : policy.scope[r.scope]) ===
              r.scopeName,
        )
      : []
    ).map((r) => ({
      quote: r.text + "\n" + r.behaviour,
      field: "baseline.requirements." + r.id,
    })),
  ];
  const atoms = requirements.flatMap((r) =>
    r.quote.split("\n").flatMap((line) => {
      const m = line
        .trim()
        .match(
          /^Require ([a-z][a-z0-9_]*|account) ([A-Za-z0-9_.-]+) = (enabled|disabled)$/,
        );
      return m
        ? [{ subject: m[1], key: m[2], value: m[3], source: r.field, line }]
        : [];
    }),
  );
  for (const [i, a] of atoms.entries())
    for (const b of atoms.slice(i + 1))
      if (a.subject === b.subject && a.key === b.key && a.value !== b.value)
        add({
          id: "conflict/policies/" + i + "/" + b.source,
          section: "Account and organisation",
          subject: a.subject,
          subjectLabel: a.subject,
          title: "Selected security requirements conflict",
          requiredBehaviour: a.line + " / " + b.line,
          documentation: "Conflict",
          applicability: "Applicable",
          applicabilityReason:
            "Two exact selected requirements demand opposite settings.",
          evidence: [
            evidence(a.subject, a.source, a.line, "Requirement"),
            evidence(b.subject, b.source, b.line, "Requirement"),
          ],
          question:
            "Resolve both requirements explicitly. Neither a chat response nor an exception silently waives the other.",
        });
  for (const r of requirements)
    for (const line of r.quote.split(/\n/)) {
      const m = line
        .trim()
        .match(
          /^Require ([a-z][a-z0-9_]*|account) ([A-Za-z0-9_.-]+) = (enabled|disabled)$/,
        );
      if (!m) continue;
      const actual = documented(m[1], m[2]);
      if (actual.value && actual.value !== m[3])
        add({
          id: "conflict/" + r.field + "/" + m[1] + "/" + m[2],
          section: "Account and organisation",
          subject: m[1],
          subjectLabel: m[1],
          title: "Policy and documented decision conflict",
          requiredBehaviour: line,
          documentation: "Conflict",
          evidence: [
            evidence(m[1], r.field, line, "Requirement"),
            ...actual.facts.map((f) => f.source),
          ],
          question:
            "Resolve the contradictory requirement and decision explicitly; no source silently waives another.",
        });
    }
  applyInheritedDocumentation(findings,inherited);
  findings.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      compare(a.section, b.section) ||
      compare(a.subject, b.subject) ||
      compare(a.id, b.id),
  );
  for (const ex of annotations.exceptions.filter(
    (e) => !findings.some((f) => f.id === e.findingId),
  ))
    add({
      id: ex.findingId,
      section: "Workload threats",
      subject: "account",
      subjectLabel: "Earlier exception context",
      title: "Exception scope changed or removed",
      requiredBehaviour:
        "Review the earlier exception against this changed design; it cannot establish acceptance for a new scope.",
      documentation: "Needs clarification",
      applicability: "Unresolved",
      applicabilityReason:
        "The original affected context is not present in this revision.",
    });
  const threats = findings.filter((f) => f.threat),
    before = previous?.findings.filter((f) => f.threat) || [];
  return {
    ...(inherited?{enterprise:inherited}:{}),
    id: inputSha256,
    createdAt: now,
    inputSha256,
    contextSha256,
    projectId: snapshot.projectId,
    revisionId: snapshot.revision.id,
    revisionNumber: snapshot.revision.number,
    provider: snapshot.provider,
    scopeLabel: "Design documentation — implementation not assessed",
    assessmentContext: context,
    versions,
    binding,
    policy,
    catalogue: structuredClone(catalogue),
    ...("coverage" in selectedCatalogue ? {awsCoverage:structuredClone(selectedCatalogue.coverage)} : {}),
    annotations,
    findings,
    limitations: [
      snapshot.provider === 'AWS' && "coverage" in selectedCatalogue ? "Complete captured FSBP membership mappings for the declared service registry; resource/configuration applicability remains separate and may be unresolved. Services with no dedicated FSBP controls in this snapshot are explicitly recorded. This is design documentation, not Security Hub evaluation or verified implementation." : snapshot.provider === 'AWS' ? "Reviewed catalogue subset only: AWS FSBP controls and separately labelled Ostya product guidance. Bedrock inference, Textract and application-log guidance have no official FSBP ID. This is not complete FSBP coverage or a Security Hub evaluation."
        : selectedCatalogue.version === LEGACY_AZURE_CATALOGUE ? "Azure control mappings are unsupported in this frozen legacy catalogue. Explicitly assess current selection to use reviewed Azure mappings."
        : "Reviewed Azure subset only: MCSB v1 service mappings checked against current Microsoft product guidance, plus explicitly labelled Ostya product guidance. Not complete MCSB v1/v2 coverage, an Azure Policy evaluation or certification. Qualified Azure identifiers are Ostya mapping IDs, not Microsoft policy definition IDs.",
      "Unsupported products/features and unresolved applicability remain visible. Platform defaults and central declarations do not establish documented workload decisions or verified implementation.",
      "Threat coverage is limited to eight Ostya connection patterns and explicitly added threats; not all threats can be identified.",
      "Only narrow field:value statements and explicit user confirmations establish documented control decisions. Explicit declarative product/subtype sentences may establish inventory applicability, never a control pass. Requirement or recommendation text remains a requirement.",
      "External services and human actors remain in connection analysis. Diagram groups are not security boundaries.",
      "No deployed configuration, implementation, operational effectiveness, likelihood or security score is assessed.",
    ],
    comparison: {
      previousReportId: previous?.id || null,
      baselineChanged:
        !!previous &&
        securityHash(previous.policy.baseline) !==
          securityHash(policy.baseline),
      profileChanged:
        !!previous &&
        securityHash(previous.policy.profile) !== securityHash(policy.profile),
      catalogueChanged:
        !!previous &&
        previous.versions.catalogueSha256 !== versions.catalogueSha256,
      addedFindingIds: findings
        .filter((f) => !previous?.findings.some((p) => p.id === f.id))
        .map((f) => f.id),
      removedFindingIds: (previous?.findings || [])
        .filter((f) => !findings.some((n) => n.id === f.id))
        .map((f) => f.id),
      changedFindingIds: findings
        .filter((f) => {
          const prior = previous?.findings.find((p) => p.id === f.id);
          const meaning = (row: SecurityFinding) => ({
            ...row,
            evidence: row.evidence.map(
              ({ revisionId: _revisionId, ...e }) => e,
            ),
          });
          return (
            prior && securityHash(meaning(prior)) !== securityHash(meaning(f))
          );
        })
        .map((f) => f.id),
      newThreatIds: threats
        .filter((t) => !before.some((b) => b.id === t.id))
        .map((t) => t.id),
      changedThreatIds: threats
        .filter((t) => t.threat?.change === "Changed")
        .map((t) => t.id),
      removedThreatIds: before
        .filter((b) => !threats.some((t) => t.id === b.id))
        .map((t) => t.id),
    },
  };
}

/** Only exact, controller-understood selected-policy conflicts block a new chat revision. */
export function assertSelectedSecurityPolicy(
  snapshot: DesignSnapshot,
  policy: SecurityPolicy | undefined,
) {
  if (
    !policy ||
    snapshot.kind === "agent" ||
    snapshot.revision.architecture.design?.agent
  )
    return;
  const report = assessDesignSecurity(snapshot, policy);
  const conflicts = report.findings.filter(
    (f) => f.id.startsWith("conflict/") && f.documentation === "Conflict",
  );
  if (conflicts.length)
    throw Error(
      "The proposed design conflicts with frozen security requirements: " +
        conflicts.map((f) => f.requiredBehaviour).join("; ") +
        ". Resolve the policy conflict explicitly; the saved design is unchanged.",
    );
}
