import { sha256Hex } from "../review-hash.ts";
import type { TechnicalSource, TechnicalSourceStatus } from "../../shared/aws-technical-review.ts";

export const sha256 = sha256Hex;

export type SourceSpec = TechnicalSource & {
  markdownUrl: string;
  sections: readonly string[];
  approvedSha256: string;
};

export function sourceFingerprint(markdown: string, sections: readonly string[]) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const headings = lines.flatMap((line, index) => {
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    return heading ? [{ index, level: heading[1].length, title: heading[2].trim().replace(/\s+/g, " ") }] : [];
  });
  const text = sections.map(section => {
    const matches = headings.filter(h => h.title === section);
    if (matches.length !== 1) throw Error("A reviewed AWS source section is unavailable.");
    const { index, level } = matches[0];
    const end = headings.find(h => h.index > index && h.level <= level)?.index;
    const content = lines.slice(index + 1, end).join(" ").replace(/\s+/g, " ").trim();
    if (content.length < 40) throw Error("A reviewed AWS source section is incomplete.");
    return [section, content];
  });
  return sha256(JSON.stringify(text));
}

const s3Guide = "https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3";
const s3Source = {
  id: "cloudfront-s3-oac",
  title: "CloudFront access to an S3 origin",
  url: s3Guide + ".html",
  markdownUrl: s3Guide + ".md",
  sections: [
    "Prerequisites",
    "Grant CloudFront permission to access the S3 bucket",
  ],
  approvedSha256: "2dfcdba57d18c341062fac4f8d95f44d63136982370ce03be39d23ac8725db03",
  reviewedAt: "2026-11-20",
} satisfies SourceSpec;

const cloudFrontGuide = "https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/";
function reviewedSource(id: string, title: string, page: string, sections: string[], approvedSha256: string): SourceSpec {
  return { id, title, url: page + ".html", markdownUrl: page + ".md", sections, approvedSha256, reviewedAt: "2026-11-20" };
}

const vpcSources = {
  prerequisites: reviewedSource("cloudfront-vpc-origin", "CloudFront VPC origin prerequisites and Regions",
    cloudFrontGuide + "private-content-vpc-origins", ["Prerequisites", "Supported AWS Regions for VPC origins"],
    "5bc5401ce0cb522928b84c7f98eaf86ea014e0696362d73ab1f15c3f02205775"),
  endpoint: reviewedSource("cloudfront-vpc-origin-endpoint", "CloudFront VPC origin endpoint settings",
    "https://docs.aws.amazon.com/cloudfront/latest/APIReference/API_VpcOriginEndpointConfig", ["Contents"],
    "6dc5a4c61e18e7dc98270d7effbd0bdc7f15ccd58386c29428ec084cb066b632"),
  certificate: reviewedSource("cloudfront-origin-certificate", "CloudFront origin certificate requirements",
    cloudFrontGuide + "using-https-cloudfront-to-custom-origin", ["Install an SSL/TLS certificate on your custom origin"],
    "28e91b0c7560aa12f381490dea1945b60be89addfab4879185934d0530fa2104"),
  sharing: reviewedSource("cloudfront-vpc-origin-sharing", "CloudFront cross-account VPC origin sharing",
    cloudFrontGuide + "sharing-resources", ["Sharing a VPC origin", "Using a shared VPC origin"],
    "7e291fd48c768e0679d9654b5ae31494cd1b9e3f5cec407b8c0f431b791cff61"),
};

const regions = [
  "us-east-1", "us-east-2", "us-west-1", "us-west-2", "af-south-1", "ap-east-1", "ap-east-2",
  "ap-south-1", "ap-south-2", "ap-southeast-1", "ap-southeast-2", "ap-southeast-3", "ap-southeast-4",
  "ap-southeast-5", "ap-southeast-6", "ap-southeast-7", "ap-northeast-1", "ap-northeast-2", "ap-northeast-3",
  "ca-central-1", "ca-west-1", "eu-central-1", "eu-central-2", "eu-north-1", "eu-south-1", "eu-south-2",
  "eu-west-1", "eu-west-2", "eu-west-3", "il-central-1", "me-central-1", "me-south-1", "sa-east-1", "mx-central-1",
];
const zoneExceptions: Record<string, string> = {
  "us-east-1": "use1-az3", "us-west-1": "usw1-az2", "ap-northeast-1": "apne1-az3", "ca-central-1": "cac1-az3",
};

export const technicalCatalogue = {
  version: "aws-technical-v2.4",
  source: s3Source,
  ruleVersions: { origin: 2, read: 1, encryption: 2, kms: 1 },
  vpc: {
    applicabilityVersion: 1,
    sources: vpcSources,
    regions,
    zoneExceptions,
    ruleVersions: { placement: 1, location: 1, gateway: 1, addresses: 1, transport: 1, ingress: 4, certificate: 2, account: 1 },
  },
};
export type TechnicalCatalogue = typeof technicalCatalogue;
export const catalogueDigest = (catalogue: TechnicalCatalogue) => sha256(JSON.stringify(catalogue));
export const sourceDigest = (source: SourceSpec) => sha256(JSON.stringify(source));
export const sourceSpecs = [technicalCatalogue.source, ...Object.values(technicalCatalogue.vpc.sources)];
export const refreshMs = 60 * 60 * 1000;
export const staleMs = 48 * 60 * 60 * 1000;

export function sourceStatus(source: SourceSpec, status?: Omit<TechnicalSourceStatus, "id">, now = Date.now()): TechnicalSourceStatus {
  // A later outage or delay must not hide an outstanding material change.
  if (status?.observedSha256 && status.observedSha256 !== source.approvedSha256)
    return { ...status, id: source.id, state: "changed" };
  const checked = status?.lastSuccessAt || source.reviewedAt;
  if (status?.state === "unavailable" || now - Date.parse(checked) > staleMs)
    return { ...status, id: source.id, state: "unavailable" };
  return { ...status, id: source.id, state: "reviewed" };
}

export async function fetchSource(source: SourceSpec, request = fetch) {
  const response = await request(source.markdownUrl, {
    signal: AbortSignal.timeout(8000),
    redirect: "error",
    headers: { accept: "text/markdown, text/plain;q=0.9" },
  });
  if (!response.ok || !response.body || !/^text\/(?:markdown|plain)\b/i.test(response.headers.get("content-type") || ""))
    throw Error("AWS documentation is unavailable.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let markdown = "", size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 262144) throw Error("AWS documentation returned more content than expected.");
      markdown += decoder.decode(value, { stream: true });
    }
    return sourceFingerprint(markdown + decoder.decode(), source.sections);
  } finally {
    await reader.cancel().catch(() => {});
  }
}
