// Modified for Ostya-hunter. See NOTICE.
import Link from "next/link";

import { siteConfig } from "@/config/site";
import { isCloud } from "@/lib/shared/env";

export function EditionIndicator() {
  if (isCloud()) return null;

  return (
    <Link
      href={siteConfig.repository}
      className="border-border-neutral-secondary hover:bg-bg-neutral-tertiary hidden items-center gap-2 rounded-full border px-3 py-1 text-xs transition-colors md:flex"
    >
      <span
        aria-hidden="true"
        className="bg-text-neutral-tertiary size-1.5 rounded-full"
      />
      <span className="text-text-neutral-secondary">Ostya · Open source</span>
    </Link>
  );
}
