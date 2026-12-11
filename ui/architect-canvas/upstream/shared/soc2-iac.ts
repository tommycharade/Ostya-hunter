export const soc2IacSelection = "SOC 2 IaC: enabled";
export const soc2IacCheckName = "Approved SOC 2 infrastructure gates";
export const cloudwatchRetentionDays = [1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1096, 1827, 2192, 2557, 2922, 3288, 3653] as const;
export const soc2IacCatalogue = {
  version: "ostya-soc2-iac-v1",
  gates: {
    G05: { title: "S3 transport policy", criteria: ["CC6.1", "CC6.6", "CC6.7", "C1.1"], predicate: "Same-bucket deny for all principals and S3 actions on bucket and objects when aws:SecureTransport=false." },
    G12: { title: "CloudWatch log retention", criteria: ["CC2.1", "CC7.2", "CC7.3", "P4.2", "P6.2", "P6.3"], predicate: "Standard log group with an AWS-supported duration inside the approved bounds or explicitly permitted indefinite retention.", durations: cloudwatchRetentionDays },
  },
} as const;

export type Soc2GateId = keyof typeof soc2IacCatalogue.gates;
type RequirementSource = { nodeId: string; designPaths: string[] };
export type Soc2IacRequirement = RequirementSource & (
  | { gate: Soc2GateId; state: "unresolved"; detail: string }
  | { gate: "G05"; state: "bound" }
  | { gate: "G12"; state: "bound"; minimumDays?: number; maximumDays?: number; allowIndefinite: boolean }
);
export type Soc2IacApproval = {
  catalogueVersion: typeof soc2IacCatalogue.version;
  catalogueSha256: string;
  revisionSha256: string;
  requirements: Soc2IacRequirement[];
};
export type Soc2IacFinding = {
  gate: Soc2GateId;
  nodeId: string;
  status: "passed" | "failed" | "unresolved";
  paths: string[];
  detail: string;
};
export type Soc2IacReport = {
  catalogueVersion: string;
  catalogueSha256: string;
  approvalId: string;
  revisionSha256: string;
  designSha256: string;
  sourceSha256: string | null;
  mappingsSha256: string;
  mode: "terraform" | "cloudformation";
  status: "passed" | "blocked" | "not-assessed";
  findings: Soc2IacFinding[];
  reportSha256: string;
};

export const soc2IacAuthoringGuidance = {
  scope: "Use the requirements frozen in the approval. Map each subject to the same single unconditional native resource in every approved diagram.",
  G05: "Attach one native bucket policy to the mapped S3 bucket with a direct resource reference. Deny s3:* for Principal * with Bool aws:SecureTransport=false for the mapped bucket ARN and the same ARN with /*. In Terraform use aws_s3_bucket_policy, a direct bucket ID reference and typed jsonencode. In CloudFormation use AWS::S3::BucketPolicy, Ref, GetAtt Arn and Fn::Sub or Fn::Join for the object ARN. Keep any existing grants and their scope.",
  G12: "Use the mapped Standard CloudWatch log group and a literal supported retention duration inside the approved bounds. Terraform uses retention_in_days and CloudFormation uses RetentionInDays. Use indefinite retention only when the frozen requirement explicitly allows it. Adjustable inputs cannot establish these gates.",
} as const;
