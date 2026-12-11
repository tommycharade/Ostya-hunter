// Modified for Ostya-hunter. See NOTICE.
const repository = "https://github.com/tommycharade/Ostya-hunter";

export type SiteConfig = typeof siteConfig;

export const siteConfig = {
  name: "Ostya",
  description:
    "Scan connected cloud accounts, review security findings and document deployed workloads.",
  icon: "/ostya.svg",
  repository,
  documentation: `${repository}/blob/master/docs/ostya-hunter-local.md`,
  support: `${repository}/issues`,
};
