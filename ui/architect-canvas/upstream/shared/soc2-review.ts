import { z } from "zod";

export const soc2Categories = ["Security", "Availability", "Confidentiality", "Processing Integrity", "Privacy"] as const;
export type Soc2Category = (typeof soc2Categories)[number];
export type Soc2Status = "supported" | "change" | "evidence" | "review";

export const soc2ReviewRoute = /^\/api\/projects\/([^/]+)\/soc2-review$/;
export const soc2ReviewRevisionSchema = z.object({ revisionId: z.string().uuid() }).strict();
export const soc2Source = {
  title: "AICPA Trust Services Criteria, 2017 with revised 2022 points of focus",
  url: "https://assets.ctfassets.net/rb9cdnjh59cm/5jT1narHNQNzt4JGlkd1gr/248661d08e42531329d147782a6f8854/Trust-services-criteria.pdf",
};

export type Soc2Evidence = {
  path: string;
  quote: string;
  nodeId?: string;
  edgeIndex?: number;
};

export type Soc2DesignCheck = {
  id: string;
  title: string;
  subject: string;
  status: Exclude<Soc2Status, "review">;
  evidence: Soc2Evidence[];
  gap?: string;
  nextStep: string;
};

export type Soc2Finding = {
  id: string;
  category: Soc2Category;
  sourcePage: number;
  title: string;
  subject: string;
  status: Soc2Status;
  applicability: string;
  checks: Soc2DesignCheck[];
  nextStep: string;
};

export type Soc2Report = {
  id: string;
  projectId: string;
  revisionId: string;
  revisionNumber: number;
  region: string;
  designSha256: string;
  catalogueVersion: string;
  catalogueSha256: string;
  findings: Soc2Finding[];
};
