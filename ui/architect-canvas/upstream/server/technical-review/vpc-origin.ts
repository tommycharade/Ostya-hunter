import type { AwsBoundary } from "../../shared/aws-topology.ts";
import type { VpcOriginFacts, TechnicalFinding, TechnicalReviewStatus } from "../../shared/aws-technical-review.ts";
import type { DesignSnapshot } from "../../shared/design-snapshot.ts";
import { resolveServiceIdentity, type ServiceSubject } from "../../shared/service-identity.ts";
import type { TechnicalCatalogue } from "./catalogue.ts";

type Design = NonNullable<DesignSnapshot["revision"]["architecture"]["design"]>;
type Listener = NonNullable<VpcOriginFacts["listener"]>;
type Edge = Design["graph"]["edges"][number];
type VpcCatalogue = TechnicalCatalogue["vpc"];

const alb = /\b(?:application load balancer|ALB)\b/i;
const otherBalancers = /\b(?:NLB|GWLB|(?:network|gateway|classic) load balancer)\b/i;
const vpcOrigin = /\bVPC[- ]origin\b/i;
const privateTiers = new Set(["private-app", "private-data"]);
const code = /\b[a-z]{2}(?:-[a-z]+)+-\d+\b/i;
const zoneId = /\b[a-z]+\d-az\d+\b/i;

function statements(text: string) {
  return text.split(/\n|(?<=[.!?])\s+|;\s*/).filter(part => part.trim() && !part.trim().endsWith("?") &&
    !/\b(?:not|never|no|without|if|may|might|could|option|alternative|assum\w*|unconfirmed|pending|unknown|to confirm|to decide|TBD)\b/i.test(part));
}

export function isAlbVpcOrigin(edge: Edge, target: ServiceSubject, facts?: VpcOriginFacts) {
  const name = `${target.label} ${target.role}`;
  if (!alb.test(name) || otherBalancers.test(name) || (!facts && !statements(edge.label).some(line => vpcOrigin.test(line)))) return false;
  // A role such as "Private CloudFront VPC origin" names the caller of the ALB.
  const role = target.role.replace(/\bCloudFront(?=\s+VPC[- ]origin\b)\s+/gi, "");
  return resolveServiceIdentity({ ...target, role }, "AWS").serviceKey === "elb";
}

function transportIn(text: string): Listener[] {
  return statements(text).flatMap(line => [...line.matchAll(/\b(https?)\s*(?:(?:on\s+)?port\s+|[:/]\s*)?(\d{1,5})\b/gi)]
    .map(match => ({ protocol: match[1].toLowerCase() as Listener["protocol"], port: Number(match[2]) }))
    .filter(listener => listener.port > 0 && listener.port <= 65535));
}

export function documentedVpcListenerPort(edge: Edge, description: string, facts?: VpcOriginFacts) {
  if (facts?.originPort != null || transportIn(edge.label).length) return undefined;
  const protocols = new Set(statements(edge.label).flatMap(line => line.match(/\bhttps?\b/gi) ?? []).map(value => value.toLowerCase()));
  const protocol = facts?.originProtocol ?? (protocols.size === 1 ? [...protocols][0] : undefined);
  const listeners = facts?.listener ? [facts.listener] : transportIn(description);
  const ports = [...new Set(listeners.filter(listener => listener.protocol === protocol).map(listener => listener.port))];
  return ports.length === 1 ? ports[0] : undefined;
}

export function reviewedVpcTransport(edge: Edge, description: string, facts?: VpcOriginFacts) {
  const originText = statements(edge.label).find(line => vpcOrigin.test(line));
  const protocols = [...new Set(originText?.match(/\bhttps?\b/gi)?.map(value => value.toLowerCase()))];
  const protocol = facts?.originProtocol ?? (protocols.length === 1 ? protocols[0] : undefined);
  const edgePort = transportIn(edge.label).find(item => item.protocol === protocol)?.port;
  const port = facts?.originPort ?? edgePort ?? (protocol === "https" ? 443 : protocol === "http" ? 80 : undefined);
  const listeners = transportIn(description);
  const listener = facts?.listener ?? listeners.find(item => item.protocol === protocol && item.port === port) ?? listeners[0];
  const conflict = !!facts?.originProtocol && protocols.length === 1 && protocol !== protocols[0] ||
    facts?.originPort != null && edgePort !== undefined && facts.originPort !== edgePort ||
    !!facts?.listener && listeners.length > 0 && !listeners.some(item => item.protocol === listener?.protocol && item.port === listener?.port);
  return { originText, protocol, port, listener, conflict, matches: !!port && !!listener && !conflict && listener.protocol === protocol && listener.port === port };
}

const ingressSubject = /\b(?:inbound|ingress)\b|\bsecurity group\b/i;
const cloudFrontGroup = /\bCloudFront[- ]VPC[- ]origin(?:s)?(?:[- ]Service[- ]SG| (?:service )?security group)\b/i;
const documentedSource = [
  /\b(?:allows?|permits?|allowing|permitting)\b.*\b(?:inbound|ingress)\b/i,
  /\b(?:inbound|ingress)\b.*(?:\b(?:limited|restricted) to\b|\b(?:only|solely|exclusively) from\b)/i,
  /\b(?:only|solely|exclusively)\b.*\b(?:inbound|ingress)\b.*\bfrom\b/i,
  /\b(?:inbound|ingress)(?: traffic)? source\s*(?:is\b|:)/i,
  /\b(?:accepts?|admits?|receives?)\b.*\b(?:traffic|requests?|connections?)\b.*\bfrom\b/i,
];
const differentSource = /\b(?:prefix list|anywhere|any source|public ingress|another security group|additional security group)\b|0\.0\.0\.0\/0|::\/0/i;
export const hasVpcIngressStatement = (description: string) => ingressSubject.test(description);

export function documentedVpcIngress(description: string, listener?: Listener | null) {
  const allowed = statements(description).filter(line => cloudFrontGroup.test(line) && documentedSource.some(pattern => pattern.test(line)));
  const possibleConflicts = description.split(/\n|(?<=[.!?])\s+|;\s*/).filter(line => ingressSubject.test(line));
  const opposite = possibleConflicts.some(line => cloudFrontGroup.test(line) && /\b(?:deny|denies|denied|blocks?|not|never)\b/i.test(line)) ||
    (allowed.length > 0 && possibleConflicts.some(line => differentSource.test(line)) ||
      possibleConflicts.some(line => /\b(?:allows?|permits?)\b/i.test(line) && differentSource.test(line) && !/\bprefix list\b/i.test(line)));
  const ports = new Set(allowed.flatMap(line => {
    const position = line.search(/\b(?:inbound|ingress)\b/i);
    const inbound = line.slice(Math.max(position, 0));
    const explicit = [...inbound.matchAll(/\b(?:TCP|port)\s+(\d{1,5})\b/gi)].map(match => Number(match[1]));
    return explicit.length ? explicit : transportIn(line).map(item => item.port);
  }));
  const listenerPorts = new Set(transportIn(description).map(item => item.port));
  if (allowed.length && !ports.size && listener && listenerPorts.size <= 1) ports.add(listener.port);
  const [port] = ports;
  return { evidence: allowed[0], conflict: opposite || ports.size > 1,
    ingress: !opposite && ports.size === 1 && port > 0 && port <= 65535
      ? { source: "service-security-group" as const, port } : undefined };
}

function dnsName(value: string, allowWildcard = false) {
  const name = value.toLowerCase().replace(/\.$/, "");
  const dns = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/;
  return dns.test(allowWildcard && name.startsWith("*.") ? name.slice(2) : name) ? name : undefined;
}

function dnsMatch(host: string, name: string) {
  if (name.startsWith("*.")) {
    return host.slice(host.indexOf(".") + 1) === name.slice(2);
  }
  return host === name;
}

export function reviewAlbVpcOrigin(design: Design, enterprise: DesignSnapshot["revision"]["architecture"]["enterprise"],
  edge: Edge, index: number, facts: VpcOriginFacts | undefined, catalogue: VpcCatalogue): TechnicalFinding[] {
  const { from, to } = edge;
  const findings: TechnicalFinding[] = [];
  const add = (rule: keyof VpcCatalogue["ruleVersions"], title: string, status: TechnicalReviewStatus, detail: string,
    evidence: Array<string | null | undefined> = [], reference: keyof VpcCatalogue["sources"] = "prerequisites") => {
    const { id, title: sourceTitle, url, reviewedAt } = catalogue.sources[reference];
    findings.push({ id: `edge:${index}:vpc-${rule}`, from, to, edgeIndex: index, status, title, detail,
      evidence: [...new Set(evidence.filter((item): item is string => !!item))],
      rule: { id: `cloudfront-alb-vpc.${rule}`, version: catalogue.ruleVersions[rule], source: { id, title: sourceTitle, url, reviewedAt } },
    });
  };
  const topology = design.awsTopology;
  const boundaries = new Map(topology?.boundaries.map(boundary => [boundary.id, boundary]));
  const placements = new Map(topology?.placements.map(placement => [placement.nodeId, placement]));
  function ancestry(id: string | undefined) {
    const chain: AwsBoundary[] = [];
    for (let position = id && boundaries.get(id); position && chain.length < 8;
      position = position.parentId ? boundaries.get(position.parentId) : undefined) chain.push(position);
    return chain;
  }
  const targetPlacement = placements.get(to);
  const originChain = ancestry(targetPlacement?.boundaryId);
  const sourceChain = ancestry(placements.get(from)?.boundaryId);
  const subnets = targetPlacement?.spans.length
    ? targetPlacement.spans.map(id => boundaries.get(id)!)
    : originChain.filter(boundary => boundary.kind === "subnet");
  const vpc = originChain.find(boundary => boundary.kind === "vpc");
  const targetLabel = design.graph.nodes.find(node => node.id === to)!.label;
  const target = design.services.find(service => service.nodeId === to)!;
  const targetText = `${targetLabel}\n${target.role}\n${target.description}`;
  const targetStatements = statements(targetText);

  const internal = targetStatements.find(line => /\binternal (?:ALB|application load balancer)\b/i.test(line));
  const publicAlb = targetStatements.find(line => /\binternet[- ]facing (?:ALB|application load balancer)\b/i.test(line));
  const publicSubnet = subnets.some(subnet => subnet.tier === "public");
  const placement = !!internal && !!vpc && subnets.length > 0 && subnets.every(subnet => privateTiers.has(subnet.tier ?? ""));
  add("placement", "Private ALB placement", publicSubnet || (publicAlb && !internal) ? "incompatible" : placement && !publicAlb ? "supported" : "missing",
    publicSubnet || (publicAlb && !internal) ? "A public subnet or an internet-facing ALB conflicts with the private ALB path being reviewed. Document the internal ALB and its private subnets."
      : placement && !publicAlb ? "This path targets an internal ALB placed in the documented private subnets."
        : "Identify the internal ALB and its private subnets in the origin VPC. Resolve any conflicting placement details.",
    [internal, publicAlb, ...subnets.map(subnet => `Saved subnet: ${subnet.label}`)]);

  const regionBoundary = originChain.find(boundary => boundary.kind === "region");
  const region = regionBoundary?.label.match(code)?.[0].toLowerCase();
  const zoneException = region && catalogue.zoneExceptions[region];
  const zones = subnets.map(subnet => (boundaries.get(subnet.parentId!)?.label.match(zoneId)?.[0] ?? subnet.label.match(zoneId)?.[0])?.toLowerCase());
  const zonePrefix = zoneException && zoneException.split("-az")[0];
  const badZone = !!zonePrefix && zones.some(zone => zone && (!zone.startsWith(`${zonePrefix}-az`) || zone === zoneException));
  const unsupportedLocation = !!region && (!catalogue.regions.includes(region) || badZone);
  const located = !!region && (!zoneException || (zones.length > 0 && zones.every(Boolean)));
  add("location", "VPC origin Region and zones", unsupportedLocation ? "incompatible" : located ? "supported" : "missing",
    unsupportedLocation ? "The documented origin Region or Availability Zone is outside the published CloudFront VPC origin list."
      : located ? "The ALB is placed in a Region supported by CloudFront VPC origins and no documented zone exception applies."
        : zoneException ? `Record the physical Availability Zone IDs for the ALB subnets in ${region}. The published exception is ${zoneException}.`
          : "Identify the AWS Region of the ALB's origin VPC.",
    [regionBoundary?.label, ...zones.filter(Boolean).map(zone => `Saved zone ID: ${zone}`)]);

  const gateway = vpc && design.services.find(service => {
    const node = design.graph.nodes.find(node => node.id === service.nodeId);
    if (design.customServiceBindings?.some(binding => binding.nodeId === service.nodeId)) return false;
    return /\binternet gateway\b/i.test(`${node?.label} ${service.role}`) &&
      placements.get(service.nodeId)?.boundaryId === vpc.id &&
      statements(service.description).some(line => /\battach(?:ed|ment)?\b/i.test(line));
  });
  const attached = !!gateway || facts?.internetGatewayAttached === true;
  const missingGateway = facts?.internetGatewayAttached === false;
  add("gateway", "Internet gateway attachment", missingGateway ? gateway ? "missing" : "incompatible" : attached ? "supported" : "missing",
    missingGateway && gateway ? "The saved path and topology disagree on internet gateway attachment."
      : missingGateway ? "The origin VPC is documented without the internet gateway that CloudFront requires."
        : attached ? "The design attaches an internet gateway to the origin VPC. CloudFront reaches the ALB privately."
          : "Document an internet gateway attached to the ALB's VPC.",
    [vpc?.label, gateway && statements(gateway.description).find(line => /\battach(?:ed|ment)?\b/i.test(line)),
      facts?.internetGatewayAttached == null ? undefined : `Internet gateway attached: ${facts.internetGatewayAttached ? "yes" : "no"}`]);

  const dualStack = facts?.ipMode === "dual-stack";
  const noAddresses = facts?.ipMode === "ipv6-only" || facts?.freeSubnetIpv4 === false || (dualStack && facts?.freeSubnetIpv6 === false);
  const addresses = facts?.ipMode && facts.freeSubnetIpv4 && (!dualStack || facts.freeSubnetIpv6);
  add("addresses", "Private subnet address capacity", noAddresses ? "incompatible" : addresses ? "supported" : "missing",
    noAddresses ? "The documented address plan has no capacity for a required address family in the origin subnets."
      : addresses ? "The design reserves subnet address capacity for the CloudFront-managed network interface."
        : "Specify IPv4 or dual-stack and reserve a free private IPv4 address in each selected origin subnet. Reserve IPv6 capacity as well for dual-stack.",
    [facts?.ipMode && `Saved origin address mode: ${facts.ipMode}`,
      facts?.freeSubnetIpv4 == null ? undefined : `IPv4 capacity planned: ${facts.freeSubnetIpv4 ? "yes" : "no"}`,
      facts?.freeSubnetIpv6 == null ? undefined : `IPv6 capacity planned: ${facts.freeSubnetIpv6 ? "yes" : "no"}`]);

  const { originText, protocol, port: originPort, listener, conflict: conflictingTransport } = reviewedVpcTransport(edge, target.description, facts);
  const comparable = !!protocol && protocol !== "match-viewer" && !!originPort && !!listener && !conflictingTransport;
  const transportsMatch = comparable && listener!.protocol === protocol && listener!.port === originPort;
  add("transport", "Origin protocol and listener port", comparable ? transportsMatch ? "supported" : "incompatible" : "missing",
    conflictingTransport ? "Saved path and listener details disagree. Confirm the intended origin protocol, port and ALB listener."
      : transportsMatch ? "CloudFront's origin protocol and port match the saved ALB listener."
        : comparable ? "The CloudFront origin protocol or port does not match the documented ALB listener."
          : "Specify the CloudFront origin protocol and the matching ALB listener port. For Match Viewer, document which viewer protocols can reach this origin.",
    [originText, protocol && originPort ? `CloudFront origin: ${protocol.toUpperCase()} ${originPort}` : undefined,
      listener && `ALB listener: ${listener.protocol.toUpperCase()} ${listener.port}`], "endpoint");

  const documented = documentedVpcIngress(targetText, transportsMatch ? listener : undefined);
  const ingress = facts?.ingress ?? documented.ingress;
  const wrongIngress = ingress?.source === "blocked" || (!!ingress && !!originPort && ingress.port !== originPort) ||
    (dualStack && ingress?.source === "ipv4-prefix-list");
  const disagrees = documented.conflict || !!facts?.ingress && !!documented.ingress &&
    (facts.ingress.port !== documented.ingress.port || facts.ingress.source !== documented.ingress.source);
  const correctIngress = !!ingress && !!originPort && !conflictingTransport && !wrongIngress && !disagrees &&
    (ingress.source !== "ipv4-prefix-list" || facts?.ipMode === "ipv4");
  add("ingress", "ALB security group ingress", wrongIngress ? "incompatible" : correctIngress ? "supported" : "missing",
    wrongIngress ? "The documented ingress does not admit this CloudFront VPC origin on the required listener port and address family."
      : disagrees ? "Saved ingress details disagree. Confirm the source and listener port for this origin."
        : correctIngress ? "The saved ALB security group permits CloudFront VPC origin traffic on the listener port."
        : "Record the ALB security group rule for the origin port. Use the CloudFront VPC-origin service security group or the applicable CloudFront origin-facing prefix list or lists.",
    [documented.evidence, ingress && `Saved ingress source: ${ingress.source} on TCP ${ingress.port}`]);

  if (protocol === "https" || protocol === "match-viewer") {
    const cert = facts?.certificate;
    const host = cert && dnsName(cert.validationHost);
    const names = cert?.certificateNames.map(name => dnsName(name, true)) ?? [];
    const matches = !!host && names.some(name => !!name && dnsMatch(host, name));
    const mismatch = cert?.trusted === false || (!!host && names.every(Boolean) && !matches);
    const trustedMatch = cert?.trusted === true && matches;
    const binding = design.graph.edges.find(link => link.to === to && /\b(?:TLS|HTTPS|ACM)\b.*\bcertificate\b/i.test(link.label));
    add("certificate", "HTTPS origin certificate", mismatch ? "incompatible" : trustedMatch ? "supported" : "missing",
      mismatch ? "The documented listener certificate is untrusted or its names do not cover the hostname CloudFront verifies."
        : trustedMatch ? "The documented trusted listener certificate covers the hostname that CloudFront verifies."
          : "Record the origin domain or forwarded Host name and confirm that the ALB listener's trusted certificate covers it.",
      [binding && `Saved listener connection: ${binding.label}`, cert && `Hostname CloudFront verifies: ${cert.validationHost}`,
        cert && `Listener certificate names: ${cert.certificateNames.join(", ")}`], "certificate");
  }

  const fromAccount = sourceChain.find(boundary => boundary.kind === "account");
  const toAccount = originChain.find(boundary => boundary.kind === "account");
  const ownerFrom = enterprise ? enterprise.placements[from] : fromAccount?.id;
  const ownerTo = enterprise ? enterprise.placements[to] : toAccount?.id;
  const fromName = enterprise ? enterprise.accounts.find(account => account.id === ownerFrom)?.name : fromAccount?.label;
  const toName = enterprise ? enterprise.accounts.find(account => account.id === ownerTo)?.name : toAccount?.label;
  const known = ownerFrom && ownerTo && ownerFrom !== "external" && ownerTo !== "external";
  const same = known && ownerFrom === ownerTo;
  const share = facts?.ramShare;
  const shareBlocked = share?.coversDistributionAccount === false || share?.endpointProvided === false;
  const shareReady = share?.coversDistributionAccount && share.endpointProvided && !!share.invitation;
  add("account", "VPC origin account and sharing", !known ? "missing" : same || shareReady ? "supported" : shareBlocked ? "incompatible" : "missing",
    !known ? "Identify the AWS accounts that own this distribution and the origin ALB."
      : same ? "The saved distribution and ALB are in the same AWS account."
        : shareReady ? "The design documents a cross-account AWS RAM share, endpoint handoff and how the consumer gains access."
          : shareBlocked ? "The documented AWS RAM share excludes the distribution account or does not provide its origin endpoint."
            : "For this cross-account origin, document the AWS RAM share covering the distribution account, its endpoint and how the consumer gets access.",
    [fromName && `Distribution account: ${fromName}`, toName && `Origin account: ${toName}`,
      share?.coversDistributionAccount == null ? undefined : `RAM share covers consumer: ${share.coversDistributionAccount ? "yes" : "no"}`,
      share?.endpointProvided == null ? undefined : `Origin endpoint provided: ${share.endpointProvided ? "yes" : "no"}`,
      share?.invitation && `Consumer invitation: ${share.invitation}`], "sharing");
  return findings;
}
