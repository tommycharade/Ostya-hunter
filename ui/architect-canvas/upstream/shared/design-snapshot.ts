import {enterpriseContextSchema} from './enterprise.ts';
import {securityPolicySchema} from './design-security.ts';
import {z} from "zod";
import {architectDesignSchema} from "./architecture.ts";
import {architecturalProfileSchema} from "./architectural-profiles.ts";
import {projectKindSchema} from "./agent.ts";
import type {Project,Revision} from "../src/lib/demo.ts";

const identifier = z.string().uuid();
export const designSnapshotSchema = z
  .object({
    projectId: identifier,
    name: z.string().trim().min(1).max(100),
    description: z.string().max(4000),
    provider: z.enum(["AWS", "Azure"]),
    kind: projectKindSchema.optional(),
    region: z.string().trim().min(1).max(80),
    revision: z
      .object({
        id: identifier,
        number: z.number().int().min(1),
        title: z.string().min(1).max(200),
        createdAt: z.iso.datetime(),
        architecture: z
          .object({
            enterprise: enterpriseContextSchema.optional(),
            securityPolicy: securityPolicySchema.optional(),
            multiZone: z.boolean(),
            cache: z.boolean(),
            firewall: z.boolean(),
            design: architectDesignSchema.optional(),
            region: z.string().trim().min(1).max(80).optional(),
            profile: architecturalProfileSchema.nullable().optional(),
          })
          .strict(),
      })
      .strict(),
  })
  .strict().superRefine((s, ctx) => {
    if (s.revision.architecture.design?.awsTopology && (s.provider !== "AWS" || s.kind === "agent"))
      ctx.addIssue({ code: "custom", message: "Structured AWS topology applies only to AWS architecture designs." });
    if (s.revision.architecture.design?.awsTechnicalFacts && (s.provider !== "AWS" || s.kind === "agent"))
      ctx.addIssue({ code: "custom", message: "AWS technical facts apply only to AWS architecture designs." });
    const enterprise=s.revision.architecture.enterprise;
    if(enterprise&&(s.provider!=="AWS"||s.kind==="agent"))ctx.addIssue({code:"custom",message:"Enterprise organisations apply only to AWS architecture designs."});
    const policy=s.revision.architecture.securityPolicy;
    if(policy?.baseline&&policy.baseline.provider!==s.provider||policy?.profile&&policy.profile.provider!==s.provider)ctx.addIssue({code:'custom',message:'The saved security policy belongs to a different provider.'});
    const profile = s.revision.architecture.profile;
    if (profile && profile.provider !== s.provider) ctx.addIssue({ code: "custom", message: "The saved architectural profile belongs to a different cloud." });
    if ((s.revision.architecture.region && s.revision.architecture.region !== s.region) || (profile?.region && profile.region !== s.region))
      ctx.addIssue({ code: "custom", message: "The saved design region does not match its architectural profile or revision." });
  });
export type DesignSnapshot = z.infer<typeof designSnapshotSchema>;

/** Parse both browser and server snapshots identically before hashing approved bytes. */
export function snapshotForProject(project:Project,revision:Revision=project.revisions.at(-1)!):DesignSnapshot {
  if (project.accountMap) throw new Error("Imported AWS account maps are read-only.");
  return designSnapshotSchema.parse({projectId:project.id,name:project.name,description:project.description,provider:project.provider,...(project.kind?{kind:project.kind}:{}),region:revision.architecture.region||project.region,revision});
}
