import { z } from "zod";

export const labels = {
  read: "Read metadata",
  configure: "Configure sources",
  scan: "Run scans",
  evidence: "Inspect evidence",
  review: "Review findings",
  export: "Export reports",
} as const;

export type Right = keyof typeof labels;
export const rights = Object.keys(labels) as Right[];

const ids = z.array(z.uuid());
export const rules = z.strictObject({
  enabled: z.boolean(),
  read: ids,
  configure: ids,
  scan: ids,
  evidence: ids,
  review: ids,
  export: ids,
});
export type Rules = z.infer<typeof rules>;

const roleSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  manage_providers: z.boolean(),
  manage_scans: z.boolean(),
  manage_account: z.boolean(),
});

export const accessSchema = z.object({
  rights: z.array(z.enum(rights)),
  roles: z.array(roleSchema).optional(),
  rules: z
    .union([rules, z.strictObject({}).transform(() => undefined)])
    .optional(),
  frozen: z.boolean().optional(),
});

export type Access = z.infer<typeof accessSchema>;
export function permitted(role: z.infer<typeof roleSchema>, right: Right) {
  switch (right) {
    case "configure":
      return role.manage_providers && role.manage_scans;
    case "scan":
    case "evidence":
      return role.manage_scans;
    case "review":
      return role.manage_account;
    default:
      return true;
  }
}
