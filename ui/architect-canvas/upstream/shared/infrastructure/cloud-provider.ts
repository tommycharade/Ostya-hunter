export type CloudProvider = "aws" | "azure";
export const cloudName = (provider?: CloudProvider) =>
  provider === "azure" ? "Microsoft Azure" : "AWS";
