import { Suspense, type ReactElement } from "react";

import { AlertBell } from "@/app/(prowler)/alerts/_components/alert-bell";
import { FeedsServer } from "@/components/feeds";
import { isCloud } from "@/lib/shared/env";

import { FeedsLoadingFallback, NavbarClient } from "./navbar-client";

interface NavbarProps {
  title: string;
  icon?: ReactElement;
}

export function Navbar({ title, icon }: NavbarProps) {
  return (
    <NavbarClient
      title={title}
      icon={icon}
      feedsSlot={
        <Suspense key="feeds" fallback={<FeedsLoadingFallback />}>
          {isCloud() ? (
            <FeedsServer limit={15} />
          ) : (
            <>
              <div className="hidden lg:block">
                <FeedsServer limit={15} />
              </div>
              <AlertBell />
            </>
          )}
        </Suspense>
      }
    />
  );
}
