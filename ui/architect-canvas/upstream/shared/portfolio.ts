import { z } from "zod";

export const folderNameKey = (name: string) => name.normalize("NFKC").trim().toLocaleLowerCase("en");
export const folderNameSchema = z.string().trim().min(1, "Give the folder a name.").max(64, "Use 64 characters or fewer.")
  .regex(/^[^\p{Cc}]+$/u, "Use a single line for the folder name.")
  .refine(name => /[^\p{Z}\p{C}]/u.test(name), "Give the folder a visible name.")
  .refine(name => !["all projects", "unfiled"].includes(folderNameKey(name)), "Choose another name; this name is reserved.");
export const portfolioFolderSchema = z.object({ id: z.string().uuid(), name: folderNameSchema }).strict();
export const portfolioFoldersSchema = z.array(portfolioFolderSchema).max(100, "You can create up to 100 folders.")
  .superRefine((folders, ctx) => {
    if (new Set(folders.map(f => f.id)).size !== folders.length) ctx.addIssue({ code: "custom", message: "Folder IDs must be unique." });
    if (new Set(folders.map(f => folderNameKey(f.name))).size !== folders.length) ctx.addIssue({ code: "custom", message: "A folder with this name already exists." });
  });
export type PortfolioFolder = z.infer<typeof portfolioFolderSchema>;
export type ProjectPlacement = { folderId: string | null; newFolder?: PortfolioFolder };
export function checkedFolderName(name: string, folders: PortfolioFolder[], exceptId?: string) {
  const parsed = folderNameSchema.safeParse(name);
  if (!parsed.success) throw new Error(parsed.error.issues[0].message);
  if (folders.some(f => f.id !== exceptId && folderNameKey(f.name) === folderNameKey(parsed.data))) throw new Error("A folder with this name already exists.");
  return parsed.data;
}
export const validPortfolioFolders = (value: unknown): value is PortfolioFolder[] => portfolioFoldersSchema.safeParse(value).success;
