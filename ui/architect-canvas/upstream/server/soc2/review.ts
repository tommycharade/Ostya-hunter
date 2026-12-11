import { z } from "zod";
import { designSnapshotSchema, type DesignSnapshot } from "../../shared/design-snapshot.ts";
import { resolveServiceIdentity } from "../../shared/service-identity.ts";
import type { Soc2DesignCheck, Soc2Evidence, Soc2Report, Soc2Status } from "../../shared/soc2-review.ts";
import { cloudwatchRetentionDays, soc2IacCatalogue, soc2IacSelection } from "../../shared/soc2-iac.ts";
import type { Soc2IacApproval, Soc2IacRequirement } from "../../shared/soc2-iac.ts";
import { securityHash } from "../security/assessment.ts";
import { categoryFor, configurationChecks, criteria, soc2CatalogueVersion } from "./catalogue.ts";

const localInput = z.object({ snapshot: designSnapshotSchema }).strict();
const catalogueSha256 = securityHash([soc2CatalogueVersion, criteria, configurationChecks]);
const storageServices = new Set(["s3", "rds", "aurora", "dynamodb", "sqs"]);
const workloadSources = new Set(["ec2", "ecs", "eks", "lambda", "rds", "aurora"]);
const encryptionModes: Record<string, RegExp> = {
  s3: /^(?:sse-s3|sse-kms|dsse-kms)$/,
  sqs: /^(?:sse-sqs|sse-kms)$/,
};
const s3PublicAccessFlags = [
  ["BlockPublicAcls", "block-public-acls"],
  ["IgnorePublicAcls", "ignore-public-acls"],
  ["BlockPublicPolicy", "block-public-policy"],
  ["RestrictPublicBuckets", "restrict-public-buckets"],
] as const;

type ResourceVariant = readonly [subtype: string, resourceType: string, name: RegExp];
const s3Variants: readonly ResourceVariant[] = [
  ["general-purpose", "aws::s3::bucket", /\bgeneral[- ]purpose (?:s3 )?bucket\b/i],
  ["directory", "aws::s3express::directorybucket", /\b(?:directory (?:s3 )?bucket|s3 express)\b/i],
  ["access-point", "aws::s3::accesspoint", /\bs3 access point\b/i],
  ["multi-region-access-point", "aws::s3::multiregionaccesspoint", /\bmulti[- ]region access point\b/i],
];
const cloudtrailVariants: readonly ResourceVariant[] = [
  ["trail", "aws::cloudtrail::trail", /\btrails?\b/i],
  ["event-data-store", "aws::cloudtrail::eventdatastore", /\bevent data store\b/i],
];
const cloudwatchVariants: readonly ResourceVariant[] = [
  ["log-group", "aws::logs::loggroup", /\blog group\b/i],
  ["alarm", "aws::cloudwatch::alarm", /\b(?:metric |cloudwatch )alarm\b/i],
  ["composite-alarm", "aws::cloudwatch::compositealarm", /\bcomposite alarm\b/i],
  ["dashboard", "aws::cloudwatch::dashboard", /\b(?:cloudwatch |metrics )dashboard\b/i],
];
const configVariants: readonly ResourceVariant[] = [
  ["configuration-recorder", "aws::config::configurationrecorder", /\bAWS Config (?:configuration )?recorder\b/i],
  ["aggregator", "aws::config::configurationaggregator", /\bAWS Config (?:configuration )?aggregator\b/i],
  ["config-rule", "aws::config::configrule", /\bAWS Config rule\b/i],
  ["conformance-pack", "aws::config::conformancepack", /\bAWS Config conformance pack\b/i],
];
const s3TransportStatement = /^the bucket policy (denies|allows) (?:all|every) requests? (?:to|on) (the bucket and its objects|the bucket only|its objects only) (?:with|when) aws:securetransport\s*=\s*(true|false)$/;

export function reviewLocalSoc2(projectId: string, raw: unknown) {
  const { snapshot } = localInput.parse(raw);
  if (snapshot.projectId !== projectId) throw Error("The design snapshot belongs to a different project.");
  return evaluateSoc2Design(snapshot);
}

export function canReviewSoc2(snapshot: DesignSnapshot) {
  const design = snapshot.revision.architecture.design;
  return snapshot.provider === "AWS" && snapshot.kind !== "agent" && design && !design.agent ? design : undefined;
}

type Fact = Soc2Evidence & { value: string };

function designLines(description: string) {
  const lines: string[] = [];
  let fence: string | undefined;
  for (const line of description.split(/\r?\n/)) {
    const delimiter = line.trimStart().match(/^`{3,}|^~{3,}/)?.[0];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter[0] === fence[0] && delimiter.length >= fence.length && line.trim() === delimiter) fence = undefined;
      continue;
    }
    if (!fence && !/^(?: {4}|\t|\s*>)/.test(line)) lines.push(line.trim());
  }
  return lines;
}

function declarations(lines: string[], nodeId: string, path = `services[nodeId=${nodeId}].description`) {
  const facts = new Map<string, Fact[]>();
  for (const line of lines) {
    const atom = line.match(/^(?:[-*] )?(?:Design decisions?:\s*)?([a-z][a-z0-9 ._-]*):\s*(.+)$/i);
    if (!atom) continue;
    const key = atom[1].trimEnd().toLowerCase().replace(/[ _]/g, "-");
    const value = atom[2].trim().toLowerCase().replace(/\.$/, "");
    facts.set(key, [...(facts.get(key) ?? []), { path, quote: line, nodeId, value }]);
  }
  return facts;
}

function publicDatabaseAccess(lines: string[], nodeId: string): Fact[] {
  const statement = /^(?:(?:The|This) )?(?:Amazon )?(?:RDS|Aurora)(?: PostgreSQL| MySQL)?(?: (?:database|instance|cluster))? (?:is|remains) (not )?publicly accessible\.$/i;
  return lines.flatMap(line => {
    const match = line.match(statement);
    return match ? [{
      path: `services[nodeId=${nodeId}].description`, quote: line, nodeId, value: match[1] ? "false" : "true",
    }] : [];
  });
}

function choice(facts: Fact[]) {
  const values = [...new Set(facts.map(fact => fact.value))];
  return { value: values.length === 1 ? values[0] : undefined, conflict: values.length > 1 };
}

type ReadFacts = (...keys: string[]) => Fact[];

function variantFacts(facts: ReadFacts, names: Soc2Evidence[], variants: readonly ResourceVariant[]) {
  return [
    ...facts("subtype"),
    ...facts("resource-type").map(fact => ({
      ...fact, value: variants.find(([, type]) => type === fact.value)?.[0] ?? fact.value,
    })),
    ...names.flatMap(name => variants.filter(([, , pattern]) => pattern.test(name.quote))
      .map(([value]) => ({ ...name, value }))),
  ];
}

function flag(facts: Fact[]) {
  const selected = choice(facts.map(fact => ({
    ...fact,
    value: fact.value === "enabled" ? "true" : fact.value === "disabled" ? "false" : fact.value,
  })));
  return {
    conflict: selected.conflict,
    value: selected.value === "true" ? true : selected.value === "false" ? false : undefined,
  };
}

function days(value: string | undefined) {
  return value && /^\d{1,5}$/.test(value) ? Number(value) : undefined;
}

type CheckDetails = Pick<Soc2DesignCheck, "status" | "evidence" | "nextStep" | "gap">;

function s3TransportPolicy(
  facts: ReadFacts, variant: ReturnType<typeof choice>, variantEvidence: Fact[], websiteOrigins: Soc2Evidence[],
): CheckDetails {
  const policy = facts("tls-only-bucket-policy"), summary = facts("s3.5");
  const required = policy.some(({ value }) => value === "required");
  const control = [...summary, ...policy.filter(({ value }) => value !== "required")];
  const state = flag(control);
  const statements = facts("tls-decision");
  const decisions = statements.map(({ value }) => s3TransportStatement.exec(value));
  const decisionConflict = new Set(decisions.map(match => match?.slice(1).join("/"))).size > 1;
  const [, effect, scope, secureTransport] = decisions[0] ?? [];
  const fullDeny = effect === "denies" && scope === "the bucket and its objects" && secureTransport === "false";
  const badPolicy = (effect === "denies" && !fullDeny) || (effect === "allows" && secureTransport === "false");
  const exceptions = facts("tls-policy-exception");
  const evidence = [...variantEvidence, ...policy, ...summary, ...statements, ...exceptions, ...websiteOrigins];
  const result = (status: CheckDetails["status"], nextStep: string) => ({ status, nextStep, evidence });
  const repair = "Document a bucket policy that denies all requests to this bucket and its objects when aws:SecureTransport=false.";

  if (variant.conflict || state.conflict || decisionConflict ||
    (fullDeny && state.value === false) || (badPolicy && state.value === true))
    return result("evidence", "Reconcile the saved bucket type and TLS policy declarations.");
  if (variant.value !== "general-purpose")
    return result("evidence", "Confirm the bucket subtype and document the transport policy for this general-purpose bucket.");
  if (websiteOrigins.length && (required || fullDeny || state.value === true))
    return result("evidence", "Reconcile the TLS policy with the saved S3 website origin, which uses HTTP. Confirm the intended bucket REST endpoint for TLS traffic.");
  if (exceptions.some(({ value }) => value !== "none"))
    return result("evidence", "Confirm which AWS service needs a transport policy exception and document its exact scope for review.");
  if ((control.length > 0 && state.value === undefined) || decisions.some(match => !match))
    return result("evidence", repair);
  if (fullDeny)
    return result("supported", "Verify the saved deny decision against the bucket and object policy statements during infrastructure review.");
  if (required && (state.value === false || badPolicy))
    return result("change", repair);
  return result("evidence", `Confirm whether this bucket must enforce TLS for clients. ${repair}`);
}

function cloudwatchLogRetention(facts: ReadFacts, names: Soc2Evidence[]): CheckDetails | undefined {
  const variants = variantFacts(facts, names, cloudwatchVariants), variant = choice(variants);
  const classes = facts("loggroupclass", "log-group-class"), logClass = choice(classes);
  const retention = facts("retentionindays", "retention-in-days", "retention-days"), selected = choice(retention);
  const lower = facts("retention-minimum-days"), minimum = choice(lower);
  const upper = facts("retention-maximum-days"), maximum = choice(upper);
  const allowance = facts("retention-indefinite-allowed"), allowed = flag(allowance);
  const settings = [...classes, ...retention, ...lower, ...upper, ...allowance];
  if (!settings.length && !variants.some(({ value }) => value === "log-group") &&
    !names.some(({ quote }) => /\bCloudWatch Logs\b/i.test(quote))) return undefined;
  const evidence = [...variants.filter(fact => fact.path !== names[0].path), ...settings];
  const result = (status: CheckDetails["status"], nextStep: string) => ({ status, nextStep, evidence });
  const min = days(minimum.value), max = days(maximum.value), actual = days(selected.value);
  const indefinite = selected.value === "indefinite";
  const repair = "Set RetentionInDays to an AWS-supported value within the documented retention bounds.";

  if ([variant, logClass, selected, minimum, maximum, allowed].some(({ conflict }) => conflict) ||
    (min !== undefined && max !== undefined && min > max) || (max !== undefined && allowed.value === true))
    return result("evidence", "Reconcile the saved log group class, retention setting and policy bounds.");
  if (variant.value !== "log-group" || logClass.value !== "standard")
    return result("evidence", "Identify the CloudWatch log group and confirm its class. This retention check covers Standard log groups.");
  if ((lower.length > 0 && !min) || (upper.length > 0 && !max) || (allowance.length > 0 && allowed.value === undefined))
    return result("evidence", "Record unambiguous whole-day policy bounds and resolve any indefinite retention allowance.");
  if (!actual && !indefinite)
    return result("evidence", "Record the log group's RetentionInDays or explicitly document indefinite retention.");
  const eligible = cloudwatchRetentionDays.filter(value => value >= (min ?? 1) && value <= (max ?? Infinity));
  const bounded = min !== undefined || max !== undefined;
  if (bounded && eligible.length === 0 && allowed.value !== true)
    return result("evidence", "Confirm the retention schedule with its owner. The saved bounds contain no supported CloudWatch retention duration.");
  if (indefinite) {
    if (max !== undefined || allowed.value === false)
      return result("change", repair);
    if (allowed.value === true)
      return result("supported", "Carry the recorded indefinite retention decision into the infrastructure review and confirm the owner and scope.");
    return result("evidence", "Confirm whether the retention schedule explicitly allows indefinite retention for this log group.");
  }
  if (!bounded)
    return result("evidence", "Record retention-minimum-days, retention-maximum-days or both for this log group.");
  if (!eligible.some(value => value === actual))
    return result("change", repair);
  return result("supported", "Verify the declared duration and retention bounds during infrastructure review.");
}

type ConfigScope = { key: string; evidence: Soc2Evidence[] };

function recordedTypes(facts: Fact[]) {
  const mode = choice(facts.map(fact => ({
    ...fact, value: [...new Set(fact.value.split(",").map(value => value.trim()))].sort().join(","),
  })));
  const types = mode.value?.split(",") ?? [];
  const all = mode.value === "all supported resource types";
  return {
    all, types, conflict: mode.conflict,
    valid: all || (types.length > 0 && types.every(type => /^aws::[a-z0-9]+::[a-z0-9]+$/.test(type))),
  };
}

function configRecorder(facts: ReadFacts, names: Soc2Evidence[], scope: ConfigScope | undefined) {
  const variants = variantFacts(facts, names, configVariants);
  const variant = choice(variants);
  const state = facts("recording"), frequency = facts("recording-frequency");
  const includes = facts("recorded-resource-types"), excludes = facts("excluded-resource-types");
  const enabled = flag(state), rate = choice(frequency);
  const coverage = recordedTypes(includes), exclusions = recordedTypes(excludes);
  const conflict = [variant, enabled, rate, coverage, exclusions].some(setting => setting.conflict) ||
    (excludes.length > 0 && (!coverage.all || !exclusions.valid || exclusions.all));
  return {
    scope, variant, conflict, enabled: enabled.value, rate: rate.value,
    includes: (type: string) => coverage.valid && (coverage.all || coverage.types.includes(type)),
    excludes: (type: string) => exclusions.types.includes(type),
    complete: coverage.valid && (rate.value === "continuous" || rate.value === "daily") && enabled.value !== undefined,
    evidence: [...names.slice(0, 1), ...variants.filter(fact => fact.path !== names[0].path),
      ...state, ...frequency, ...includes, ...excludes, ...(scope?.evidence ?? [])],
  };
}

const monitoredTypes = {
  s3: { type: "AWS::S3::Bucket", variant: "general-purpose", variants: s3Variants },
  cloudwatch: { type: "AWS::Logs::LogGroup", variant: "log-group", variants: cloudwatchVariants },
} as const;

function awsConfigRecording(
  resource: typeof monitoredTypes[keyof typeof monitoredTypes], facts: ReadFacts, names: Soc2Evidence[],
  summary: Fact[], scope: ConfigScope | undefined, recorders: ReturnType<typeof configRecorder>[],
): CheckDetails | undefined {
  const requirement = [...summary, ...facts("configuration-monitoring")];
  const settings = requirement.map(fact => ({ ...fact, value: fact.value === "aws-config" ? "aws config" : fact.value }));
  const required = settings.some(fact => fact.value === "aws config");
  const targetType = resource.type.toLowerCase();
  const located = recorders.filter(recorder => recorder.scope && recorder.scope.key === scope?.key);
  const planned = located.filter(recorder => recorder.variant.value === "configuration-recorder" && recorder.includes(targetType));
  if (!required && (requirement.length || !planned.length)) return;

  const variants = variantFacts(facts, names, resource.variants);
  const variant = choice(variants);
  if (resource.variants.some(([name]) => variant.value === name && name !== resource.variant) ||
    (!required && variant.value !== resource.variant)) return;
  const frequency = facts("required-recording-frequency");
  const frequencySetting = choice(frequency);
  const candidates = located.filter(recorder => recorder.variant.value === "configuration-recorder" || recorder.variant.conflict);
  const cited = [...requirement, ...frequency, ...variants.filter(fact => fact.path !== names[0].path),
    ...(scope?.evidence ?? []), ...candidates.flatMap(recorder => recorder.evidence)];
  const evidence = [...new Map(cited.map(fact => [JSON.stringify([fact.path, fact.quote]), fact])).values()];
  const issue = (status: "change" | "evidence", gap: string, nextStep: string): CheckDetails =>
    ({ status, gap, nextStep, evidence });
  const requiredRate = frequencySetting.value === "continuous" ? "continuous" : "continuous or daily";
  const recorderDetails = `Document an AWS Config configuration recorder in the same account and Region. Enable recording, set the frequency to ${requiredRate}, and include ${resource.type} in “Recorded resource types”.`;

  if (choice(settings).conflict || frequencySetting.conflict)
    return issue("evidence", "The saved configuration monitoring requirements conflict.",
      "Record one monitoring approach and one required recording frequency for this resource.");
  if (variant.conflict || variant.value !== resource.variant)
    return issue("evidence", "The saved design leaves the resource type unresolved.",
      `Confirm the resource type and identify it as ${resource.type} if that is the intended resource.`);
  if (!scope)
    return issue("evidence", "The monitored resource needs a saved AWS account and Region.",
      `Place this resource in its AWS account and Region on the diagram. ${recorderDetails}`);
  if (candidates.length === 0)
    return issue("evidence", "The design needs an AWS Config recorder for this resource’s account and Region.", recorderDetails);
  const [recorder] = candidates;
  if (candidates.length > 1 || recorder.conflict)
    return issue("evidence", "The saved recorder choices or settings conflict.",
      "Identify a single configuration recorder for this account and Region and reconcile its saved scope and recording settings.");
  if (frequency.length && !["continuous", "daily"].includes(frequencySetting.value ?? ""))
    return issue("evidence", "The required recording frequency is unclear.", "Record the required recording frequency as continuous or daily.");
  if (recorder.enabled === false)
    return issue("change", "The design disables the recorder for this resource.", recorderDetails);
  if (!recorder.complete)
    return issue("evidence", "The saved recorder needs its recording state, frequency and resource types.", recorderDetails);
  if (!recorder.includes(targetType) || recorder.excludes(targetType))
    return issue("change", `The saved recorder scope omits ${resource.type}.`,
      `Include ${resource.type} in the recorder’s coverage for this account and Region.`);
  if (frequencySetting.value === "continuous" && recorder.rate === "daily")
    return issue("change", "The design requires continuous recording and specifies daily recording.",
      "Set the recorder’s recording frequency to continuous for this resource type.");
  return { status: "supported", evidence, nextStep: "Keep the documented recording scope and frequency with this design." };
}

const precedence: Soc2Status[] = ["change", "evidence", "supported"];

export function evaluateSoc2Design(snapshot: DesignSnapshot): Soc2Report {
  const design = canReviewSoc2(snapshot);
  if (!design) throw Error("Choose a saved AWS architecture design.");
  const { nodes, edges } = design.graph;
  const services = new Map(design.services.map(service => [service.nodeId, service]));
  const custom = new Set(design.customServiceBindings?.map(binding => binding.nodeId));
  const identities = new Map(nodes.map(node => [node.id, resolveServiceIdentity(
    { ...services.get(node.id)!, label: node.label, customService: custom.has(node.id) }, "AWS",
  ).serviceKey]));
  const checks = new Map<string, Soc2DesignCheck[]>();
  const links = edges.map((edge, index) => ({ ...edge, index }));
  const topology = design.awsTopology;
  const placements = new Map(topology?.placements.map(placement => [placement.nodeId, placement]));
  const boundaries = new Map(topology?.boundaries.map(boundary => [boundary.id, boundary]));
  const enterprise = snapshot.revision.architecture.enterprise;
  function configScope(nodeId: string): ConfigScope | undefined {
    const ancestry = [];
    const placement = placements.get(nodeId);
    for (let boundary = placement && boundaries.get(placement.boundaryId); boundary && ancestry.length < 8;
      boundary = boundary.parentId ? boundaries.get(boundary.parentId) : undefined) ancestry.push(boundary);
    const account = ancestry.find(boundary => boundary.kind === "account");
    const region = ancestry.find(boundary => boundary.kind === "region");
    const owned = enterprise?.placements[nodeId];
    if (!placement || !account || !region || (enterprise && (!owned || !enterprise.ownedAccountIds.includes(owned)))) return;
    return {
      key: `${owned ?? account.id}/${account.id}/${region.id}`,
      evidence: [{ path: `awsTopology.placements[nodeId=${nodeId}].boundaryId`, quote: placement.boundaryId, nodeId }, ...[account, region].map(boundary => ({
        path: `awsTopology.boundaries[id=${boundary.id}].label`, quote: boundary.label, nodeId,
      }))],
    };
  }
  const recorderDesigns = nodes.filter(node => identities.get(node.id) === "config").map(node => {
    const service = services.get(node.id)!;
    const specified = declarations(designLines(service.description), node.id);
    return configRecorder((...keys) => keys.flatMap(key => specified.get(key) ?? []), [
      { path: `graph.nodes[id=${node.id}].label`, quote: node.label, nodeId: node.id },
      { path: `services[nodeId=${node.id}].role`, quote: service.role, nodeId: node.id },
    ], configScope(node.id));
  });
  const overview = designLines(design.summary);
  const origins = design.awsTechnicalFacts?.s3Origins ?? [];
  const edgeEvidence = ({ label, index, to }: typeof links[number]): Soc2Evidence =>
    ({ path: `graph.edges[${index}].label`, quote: label, nodeId: to, edgeIndex: index });
  const isDlq = (nodeId: string) => identities.get(nodeId) === "sqs" &&
    /\b(?:DLQ|dead[- ]letter(?: queue)?)\b/i.test(nodes.find(node => node.id === nodeId)?.label ?? "");

  for (const node of nodes) {
    const id = node.id, service = services.get(id)!, key = identities.get(id) ?? "";
    const lines = designLines(service.description);
    const specified = declarations(lines, id);
    const nodeEvidence = { path: `graph.nodes[id=${id}].label`, quote: node.label, nodeId: id };
    const facts: ReadFacts = (...keys) => keys.flatMap(name => specified.get(name) ?? []);
    const names = [nodeEvidence, { path: `services[nodeId=${id}].role`, quote: service.role, nodeId: id }];
    const add = (criteriaIds: readonly string[], rule: string, title: string, status: Soc2DesignCheck["status"],
      nextStep: string, evidence: Soc2Evidence[], gap?: string) => {
      const check = { id: `${rule}/${id}`, title, subject: node.label, status, nextStep, ...(gap ? { gap } : {}), evidence: [nodeEvidence, ...evidence] };
      for (const criterion of criteriaIds) {
        checks.set(criterion, [...(checks.get(criterion) ?? []), check]);
      }
    };

    if (key === "s3" || key === "cloudwatch") {
      const rule = configurationChecks.awsConfigRecording;
      const requirement = declarations(overview, id, "summary").get("configuration-monitoring") ?? [];
      const result = awsConfigRecording(monitoredTypes[key], facts, names, requirement, configScope(id), recorderDesigns);
      if (result) add(rule.criteria, rule.id, rule.title, result.status, result.nextStep, result.evidence, result.gap);
    }

    if (storageServices.has(key)) {
      const explicit = facts("storage-encryption", "storage-encrypted");
      const typed = origins.flatMap((origin, index): Fact[] => origin.to === id && origin.encryption ? [{
        value: origin.encryption, path: `awsTechnicalFacts.s3Origins[${index}].encryption`, quote: origin.encryption, nodeId: id, edgeIndex: origin.edgeIndex,
      }] : []);
      const all = [...explicit, ...typed];
      const off = all.some(({ value }) => /^(?:false|disabled|none)$/.test(value));
      const modes = new Set(all.filter(({ value }) => encryptionModes[key]?.test(value)).map(({ value }) => value));
      const on = all.some(({ value }) => /^(?:true|enabled)$/.test(value)) || modes.size > 0;
      const unknown = all.some(({ value }) => !/^(?:true|enabled|false|disabled|none)$/.test(value) && !encryptionModes[key]?.test(value));
      const conflict = (off && on) || modes.size > 1;
      add(["CC6.1", "C1.1"], "storage-encryption", "Encryption at rest",
        conflict || unknown ? "evidence" : off ? "change" : on ? "supported" : "evidence",
        conflict ? `Resolve conflicting encryption settings for ${node.label} and record one approved mode.`
          : off && !unknown ? `Enable encryption at rest for ${node.label}. Record the encryption mode and applicable key ownership or policy.`
          : on && !unknown ? "Verify the documented encryption mode and any key permissions in the infrastructure candidate."
          : `Record the encryption-at-rest decision for ${node.label}, including the key type where applicable.`,
        all);
    }

    if (key === "s3") {
      const variants = variantFacts(facts, names, s3Variants), variant = choice(variants);
      const variantEvidence = variants.filter(fact => fact.path !== nodeEvidence.path);
      const visibility = facts("bucket-access");
      const savedOrigins = origins.flatMap((origin, index) => {
        const edge = links[origin.edgeIndex];
        if (origin.to !== id || edge?.to !== id || edge.from !== origin.from || identities.get(edge.from) !== "cloudfront") return [];
        return [{ origin, index, edge }];
      });
      const originEvidence = savedOrigins.flatMap(({ origin, index, edge }) => (["access", "endpoint"] as const)
        .flatMap(field => origin[field] ? [{
          path: `awsTechnicalFacts.s3Origins[${index}].${field}`,
          quote: origin[field], nodeId: id, edgeIndex: edge.index,
        }] : []));
      const originAccess = savedOrigins.flatMap(({ origin }) =>
        origin.access === "public" ? ["public"] :
          origin.endpoint === "bucket-rest" && (origin.access === "oac" || origin.access === "oai") ? ["private"] : []);
      const access = new Set([...visibility.map(({ value }) => value), ...originAccess]);
      const privateBucket = access.size === 1 && access.has("private");
      const flags = s3PublicAccessFlags.map(([name, key]) => {
        const field = name.toLowerCase();
        const evidence = facts(field, key, `publicaccessblockconfiguration.${field}`);
        return { name, evidence, ...flag(evidence) };
      });
      const summary = facts("s3.8");
      const declared = flag(summary);
      const allEnabled = flags.every(({ value }) => value === true);
      const disabled = flags.filter(({ value }) => value === false).map(({ name }) => name);
      const conflict = variant.conflict || access.size > 1 || flags.some(({ conflict }) => conflict) ||
        declared.conflict || (declared.value === true && disabled.length > 0) || (declared.value === false && allEnabled) ||
        (privateBucket && savedOrigins.some(({ origin }) => origin.endpoint === "website")) ||
        (access.has("public") && allEnabled);
      const otherBucketType = variant.value !== "general-purpose" && s3Variants.some(([name]) => name === variant.value);
      const outsideScope = otherBucketType || (access.size === 1 && access.has("public"));
      if (conflict || !outsideScope) {
        const rule = configurationChecks.s3PublicAccessBlock;
        const applicable = !conflict && variant.value === "general-purpose" && privateBucket;
        const complete = applicable && flags.every(({ value }) => value !== undefined);
        add(rule.criteria, rule.id, rule.title, complete ? allEnabled ? "supported" : "change" : "evidence",
          conflict ? "Reconcile the saved bucket type, intended access and public-access settings."
            : !applicable ? "Confirm this is a private general-purpose S3 bucket and record the subtype and bucket-access fields in its description."
            : !complete ? `Record a Boolean for each bucket setting (${s3PublicAccessFlags.map(([name]) => name).join(", ")}).`
            : allEnabled ? "Carry the four recorded bucket settings into the infrastructure candidate for independent validation."
            : `Enable ${disabled.join(", ")} on this private bucket. Keep all four Block Public Access settings enabled.`,
          [...variantEvidence, ...visibility, ...originEvidence,
            ...summary, ...flags.flatMap(({ evidence }) => evidence)],
        );
      }
      if (!otherBucketType) {
        const rule = configurationChecks.s3TransportPolicy;
        const websiteOrigins = originEvidence.filter(evidence => evidence.path.endsWith(".endpoint") && evidence.quote === "website");
        const result = s3TransportPolicy(facts, variant, variantEvidence, websiteOrigins);
        add(rule.criteria, rule.id, rule.title, result.status, result.nextStep, result.evidence);
      }
    }

    if (key === "cloudwatch") {
      const rule = configurationChecks.cloudwatchLogRetention;
      const result = cloudwatchLogRetention(facts, names);
      if (result) add(rule.criteria, rule.id, rule.title, result.status, result.nextStep, result.evidence);
    }

    if (key === "rds" || key === "aurora") {
      const accessFacts = [...facts("publicly-accessible"), ...publicDatabaseAccess(lines, id)];
      const access = choice(accessFacts);
      const ingressFacts = facts("ingress-source");
      const ingress = choice(ingressFacts);
      const placement = placements.get(id);
      const placementIds = placement?.spans.length ? placement.spans : placement ? [placement.boundaryId] : [];
      const subnets = placementIds.flatMap(boundaryId => {
        const boundary = boundaries.get(boundaryId);
        return boundary?.kind === "subnet" ? [boundary] : [];
      });
      const link = links.find(edge => edge.from === ingress.value && edge.to === id && /\b(?:sql|postgres|mysql|database|db|3306|5432)\b/i.test(edge.label));
      const privatePlacement = subnets.length > 0 && subnets.length === placementIds.length &&
        subnets.every(subnet => subnet.tier === "private-data" || subnet.tier === "private-app");
      const publicIngress = ingressFacts.some(({ value }) => value === "0.0.0.0/0" || value === "::/0");
      const conflict = access.conflict || ingress.conflict;
      const restricted = access.value === "false" && privatePlacement && !!link && workloadSources.has(identities.get(link.from) ?? "");
      add(["CC6.6"], "database-access", "Database network exposure",
        conflict ? "evidence" : access.value === "true" || publicIngress ? "change" : restricted ? "supported" : "evidence",
        conflict ? `Reconcile the saved public-access or ingress settings for ${node.label}.`
          : access.value === "true" || publicIngress ? `Disable public database access for ${node.label}, place it in private subnets, and limit database-port ingress to the application security group. Record an approved exception if public access is required.`
          : restricted ? "Verify actual subnet routes and the source security group for the documented database connection."
          : `Document public-access and scoped ingress for ${node.label} using publicly-accessible and ingress-source, and place the database in private subnets on the diagram.`,
        [...accessFacts, ...ingressFacts, ...(placement ? [{
          path: `awsTopology.placements[nodeId=${id}]`,
          quote: JSON.stringify({ boundaryId: placement.boundaryId, spans: placement.spans }), nodeId: id,
        }] : []), ...subnets.map(subnet => ({
          path: `awsTopology.boundaries[id=${subnet.id}].tier`, quote: subnet.tier ?? "null", nodeId: id,
        })), ...(link ? [edgeEvidence(link)] : [])]);

      const retention = facts("backup-retention-days"), minimum = facts("backup-minimum-days");
      const actual = days(choice(retention).value), required = days(choice(minimum).value);
      const valid = actual !== undefined && actual <= 35 && (!minimum.length || (required !== undefined && required > 0 && required <= 35));
      const short = valid && required !== undefined && actual < required;
      add(["A1.2"], "database-retention", "Database backup retention",
        short ? "change" : valid && actual > 0 ? "supported" : "evidence",
        short ? `Set backup retention for ${node.label} to at least the documented ${required} days or document an approved alternative.`
          : valid && actual > 0 ? "Confirm the approved recovery objectives and test a restore within the documented retention window."
          : `Record a valid backup retention period for ${node.label} or describe and verify an alternative backup and restore design.`,
        [...retention, ...minimum]);
    }

    if (key === "dynamodb") {
      const pitr = facts("point-in-time-recovery"), { value } = choice(pitr);
      const enabled = value === "enabled" || value === "true";
      add(["A1.2"], "dynamodb-recovery", "DynamoDB point-in-time recovery", enabled ? "supported" : "evidence",
        enabled ? "Confirm that the selected recovery window meets the approved objectives and exercise a restore."
          : `Specify point-in-time recovery for ${node.label}, or record the alternative backup and restore design.`, pitr);
    }

    if (key === "cloudtrail") {
      const variants = variantFacts(facts, names, cloudtrailVariants), variant = choice(variants);
      if (variant.value === "event-data-store") continue;
      const events = facts("management-events"), destination = facts("log-destination"), logging = facts("logging");
      const { value: sink, conflict: destinationConflict } = choice(destination);
      const loggingSetting = flag(logging);
      const destinations = links.filter(edge => (
        (edge.from === id && identities.get(edge.to) === "s3") ||
        (edge.to === id && edge.from === sink && identities.get(edge.from) === "s3")
      ) && /^(?:(?:deliver|send|write|archive|publish|export)\b[^.!?]*\b(?:logs?|digests?)\b|(?:audit )?log delivery)\.?$/i.test(edge.label) &&
        !/\b(?:no|not|never|disabled|if|should|could|might)\b/i.test(edge.label));
      const deliveryConflict = variant.conflict || destinationConflict || loggingSetting.conflict ||
        (!!sink && destinations.some(edge => edge.from !== id || edge.to !== sink));
      const activeTrail = !deliveryConflict && variant.value === "trail" && loggingSetting.value === true &&
        destinations.some(edge => edge.from === id && edge.to === sink);
      const deliveryEvidence = [
        ...variants.filter(fact => fact.path !== nodeEvidence.path), ...logging, ...destination,
        ...destinations.map(({ index, from, to, label }) => ({
          path: `graph.edges[${index}]`, quote: JSON.stringify({ from, to, label }), nodeId: id, edgeIndex: index,
        })),
      ];
      const supported = activeTrail && choice(events).value === "read-write";
      add(["CC7.2"], "cloudtrail-delivery", "Management event log delivery", supported ? "supported" : "evidence",
        supported ? "Verify delivery, account and Region coverage, log controls, and configured detections for the recorded events."
          : deliveryConflict ? "Reconcile the saved trail type, logging configuration and directed log delivery."
          : `Identify the active trail and its S3 log delivery arrow, then record whether ${node.label} logs read and write management events.`,
        [...deliveryEvidence, ...events]);

      const validation = facts("enablelogfilevalidation", "enable-log-file-validation", "log-file-validation", "cloudtrail.4");
      const setting = flag(validation);
      const conflict = deliveryConflict || setting.conflict;
      const applicable = !conflict && activeTrail;
      const rule = configurationChecks.cloudtrailLogIntegrity;
      add(rule.criteria, rule.id, rule.title,
        applicable && setting.value !== undefined ? setting.value ? "supported" : "change" : "evidence",
        conflict ? "Reconcile the saved trail type, log delivery or log file validation declarations."
          : !applicable ? "Identify the CloudTrail trail, record logging as enabled, and set log-destination to the S3 node linked by a log delivery arrow."
          : setting.value === undefined ? "Record EnableLogFileValidation for this trail and assign an owner to verify delivered digests."
          : setting.value ? "Carry the recorded log file validation setting into the infrastructure candidate for independent validation."
          : "Enable CloudTrail log file validation on this trail and assign an owner to verify delivered digests.",
        [...deliveryEvidence, ...validation]);
    }

    if (key === "sqs" && !isDlq(id)) {
      const dlqLinks = links.filter(edge => edge.from === id && isDlq(edge.to));
      const redrive = dlqLinks.filter(edge => /^(?:redrive(?: to (?:the )?DLQ)?(?: after (?:[1-9]\d{0,2}|one|two|three|four|five|six|seven|eight|nine|ten) receives)?|dead[- ]letter(?: after (?:[1-9]\d{0,2}|one|two|three|four|five|six|seven|eight|nine|ten) receives)?)\.?$/i.test(edge.label));
      const receive = facts("max-receive-count");
      const receiveCount = days(choice(receive).value);
      const inRange = receiveCount !== undefined && receiveCount >= 1 && receiveCount <= 1000;
      const prose = lines.flatMap(line => line.match(/(?:^|\. )((?:A|The) redrive policy sends a message to the (?:[a-z0-9-]+ )?DLQ after (?:[1-9]\d{0,2}|one|two|three|four|five|six|seven|eight|nine|ten) receives\.)(?= |$)/gi) ?? [])
        .map(line => line.replace(/^\. /, ""));
      const phrase = /\b([1-9]\d{0,2}|one|two|three|four|five|six|seven|eight|nine|ten) receives\b/i;
      const words = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
      const thresholds = [...prose, ...redrive.map(edge => edge.label)].flatMap(line => {
        const value = line.match(phrase)?.[1]?.toLowerCase();
        return value ? [Number(value) || words.indexOf(value) + 1] : [];
      });
      if (inRange) thresholds.push(receiveCount);
      const supported = redrive.length === 1 && dlqLinks.length === 1 && new Set(thresholds).size === 1 && (!receive.length || inRange);
      add(["PI1.3"], "queue-redrive", "Failed-message routing", supported ? "supported" : "evidence",
        supported ? "Test exhausted retries and validate alerting, idempotency and an authorised replay process."
          : `Document the intended dead-letter queue for ${node.label}, its redrive connection and one consistent maximum receive count.`,
        [...dlqLinks.map(edgeEvidence), ...receive, ...prose.map(quote =>
          ({ ...nodeEvidence, path: `services[nodeId=${id}].description`, quote }))]);
    }
  }

  for (const edge of links) {
    if (identities.get(edge.from) !== "cloudfront" || identities.get(edge.to) !== "s3") continue;
    const index = origins.findIndex(origin => origin.edgeIndex === edge.index);
    const origin = origins[index];
    const grant = origin?.readGrant;
    const supported = origin?.access === "oac" && origin.endpoint === "bucket-rest" && grant?.principal === "cloudfront.amazonaws.com" &&
      grant.action.toLowerCase() === "s3:getobject" && grant.sourceDistribution === edge.from && grant.resourceNode === edge.to;
    const mismatch = origin?.access === "oac" && (origin.endpoint === "website" || !!grant && (
      grant.principal !== "cloudfront.amazonaws.com" || grant.action.toLowerCase() !== "s3:getobject" ||
      !!grant.sourceDistribution && grant.sourceDistribution !== edge.from || grant.resourceNode !== edge.to));
    const check: Soc2DesignCheck = {
      id: `s3-origin-grant/${edge.index}`, title: "CloudFront origin access grant",
      subject: `${nodes.find(node => node.id === edge.from)!.label} → ${nodes.find(node => node.id === edge.to)!.label}`,
      status: mismatch ? "change" : supported ? "supported" : "evidence",
      nextStep: supported ? "Verify effective S3 Block Public Access and policy settings alongside the documented distribution-specific grant."
        : origin?.access === "oac" ? "Use the S3 bucket REST endpoint with OAC and document a bucket s3:GetObject grant for cloudfront.amazonaws.com scoped to this distribution."
        : "Confirm whether the origin should be private and record the access configuration. For a private origin, specify the bucket REST endpoint, OAC and a grant scoped to this distribution.",
      evidence: [edgeEvidence(edge), ...(origin ? (["access", "endpoint", "readGrant"] as const).map(field => ({
        path: `awsTechnicalFacts.s3Origins[${index}].${field}`,
        quote: typeof origin[field] === "string" ? origin[field] : JSON.stringify(origin[field]),
        nodeId: edge.to, edgeIndex: edge.index,
      })) : [])],
    };
    checks.set("CC6.6", [...(checks.get("CC6.6") ?? []), check]);
  }

  const designSha256 = securityHash({ provider: snapshot.provider, region: snapshot.region, design, enterprise });
  const { projectId } = snapshot, { id: revisionId, number: revisionNumber } = snapshot.revision;
  return {
    id: securityHash([projectId, revisionId, designSha256, catalogueSha256]),
    projectId, revisionId, revisionNumber, region: snapshot.region,
    designSha256, catalogueVersion: soc2CatalogueVersion, catalogueSha256,
    findings: criteria.map(([id, title, sourcePage, owner]) => {
      const category = categoryFor(id);
      const mapped = checks.get(id) ?? [];
      const status = category === "Security"
        ? precedence.find(value => mapped.some(check => check.status === value)) ?? "review"
        : "review";
      const names = [...new Set(mapped.map(check => check.subject))];
      return { id, category, sourcePage, title, status, checks: mapped,
        subject: names.length === 1 ? names[0] : names.length > 1 ? `${names.length} design subjects` : owner,
        applicability: category === "Security"
          ? "Common criterion. Confirm the system boundary and responsibility with the control owner."
          : `Scope decision required. Confirm whether ${category} is in the examination scope and identify the applicable commitments and system components.`,
        nextStep: mapped.length ? "" : `Ask ${owner} which requirements this control places on the design, then document the agreed scope.`,
      };
    }),
  };
}

export const soc2IacCatalogueSha256 = securityHash(soc2IacCatalogue);

export function freezeSoc2IacApproval(snapshot: DesignSnapshot, decisions: string, revisionSha256: string): Soc2IacApproval | undefined {
  const selections = new Set(designLines(decisions).map(line => line.toLowerCase()).filter(line => /^soc 2 iac\s*:/.test(line)));
  if (!selections.has(soc2IacSelection.toLowerCase())) return undefined;
  if (selections.size !== 1) throw Error("Record one consistent SOC 2 IaC selection in the approval decisions.");
  const design = canReviewSoc2(snapshot);
  if (!design) throw Error("Choose a saved AWS architecture design for SOC 2 infrastructure checks.");
  const review = evaluateSoc2Design(snapshot);
  const requirements: Soc2IacRequirement[] = [];
  for (const [gate, criterion, rule] of [
    ["G05", "CC6.7", configurationChecks.s3TransportPolicy],
    ["G12", "CC2.1", configurationChecks.cloudwatchLogRetention],
  ] as const) {
    for (const check of review.findings.find(finding => finding.id === criterion)!.checks) {
      if (!check.id.startsWith(rule.id + "/")) continue;
      const nodeId = check.id.slice(rule.id.length + 1);
      const source = { nodeId, designPaths: [...new Set(check.evidence.map(item => item.path))] };
      if (check.status !== "supported") {
        requirements.push({ ...source, gate, state: "unresolved", detail: check.nextStep });
      } else if (gate === "G05") {
        requirements.push({ ...source, gate, state: "bound" });
      } else {
        const service = design.services.find(item => item.nodeId === nodeId)!;
        const saved = declarations(designLines(service.description), nodeId);
        const minimumDays = days(choice(saved.get("retention-minimum-days") ?? []).value);
        const maximumDays = days(choice(saved.get("retention-maximum-days") ?? []).value);
        requirements.push({
          ...source, gate, state: "bound",
          ...(minimumDays !== undefined ? { minimumDays } : {}),
          ...(maximumDays !== undefined ? { maximumDays } : {}),
          allowIndefinite: flag(saved.get("retention-indefinite-allowed") ?? []).value === true,
        });
      }
    }
  }
  return { catalogueVersion: soc2IacCatalogue.version, catalogueSha256: soc2IacCatalogueSha256, revisionSha256, requirements };
}
