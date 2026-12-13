import { ScanSearch } from "lucide-react";

import { OrganisationBoundary } from "@/app/(prowler)/agents/_components/organisation-boundary";
import { ContentLayout } from "@/components/shadcn/content-layout";

import { sources } from "./_actions";
import { discoveryAccess, saveDiscoveryAccess } from "./_actions/access";
import {
  beginHandoff,
  finishHandoff,
  listInventory,
  revisitScope,
  prepareScope,
  approveScope,
  disconnectSource,
} from "./_actions/setup";
import { AccessEditor } from "./_components/access-editor";
import { Discovery } from "./_components/discovery";

export const metadata = { title: "Data Discovery" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ asset?: string }>;
}) {
  const [{ asset }, current] = await Promise.all([
    searchParams,
    discoveryAccess(),
  ]);
  const access = current?.access;
  const rights = access?.rights ?? [];
  const rows = rights.includes("read") ? await sources() : null;
  return (
    <ContentLayout title="Data Discovery" icon={<ScanSearch />}>
      <OrganisationBoundary scope={current?.scope ?? null} discovery>
        {access?.roles && current && (
          <AccessEditor
            access={access}
            save={saveDiscoveryAccess.bind(null, current.scope)}
          />
        )}
        {access && !rights.includes("read") ? (
          <p role="status">
            Data Discovery is unavailable for your role. An organisation
            administrator can grant metadata access.
          </p>
        ) : (
          <Discovery
            key={current?.scope + "/" + rights.join(",") + "/" + Boolean(rows)}
            setup={
              current && rights.includes("configure")
                ? {
                    begin: beginHandoff.bind(null, current.scope),
                    finish: finishHandoff.bind(null, current.scope),
                    list: listInventory.bind(null, current.scope),
                    revisit: revisitScope.bind(null, current.scope),
                    prepare: prepareScope.bind(null, current.scope),
                    approve: approveScope.bind(null, current.scope),
                    disconnect: disconnectSource.bind(null, current.scope),
                  }
                : undefined
            }
            rows={rows}
            asset={asset}
            manage={rights.includes("scan")}
            connect={rights.includes("configure")}
            review={rights.includes("review")}
            inspectEvidence={rights.includes("evidence")}
            download={rights.includes("export")}
          />
        )}
      </OrganisationBoundary>
    </ContentLayout>
  );
}
