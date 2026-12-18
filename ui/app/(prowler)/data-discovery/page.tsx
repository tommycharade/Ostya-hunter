import { ScanSearch } from "lucide-react";

import { OrganisationBoundary } from "@/app/(prowler)/agents/_components/organisation-boundary";
import { ContentLayout } from "@/components/shadcn/content-layout";

import { sources } from "./_actions";
import { discoveryAccess, saveDiscoveryAccess } from "./_actions/access";
import {
  listDetectors,
  draftDetector,
  testDetector,
  publishDetector,
} from "./_actions/detectors";
import {
  beginHandoff,
  finishHandoff,
  listInventory,
  revisitScope,
  prepareScope,
  approveScope,
  disconnectSource,
  connectSupabase,
} from "./_actions/setup";
import { AccessEditor } from "./_components/access-editor";
import { Discovery } from "./_components/discovery";

export const metadata = { title: "Data Discovery" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ asset?: string; source?: string }>;
}) {
  const [{ asset, source }, current] = await Promise.all([
    searchParams,
    discoveryAccess(),
  ]);
  const access = current?.access;
  const rights = access?.rights ?? [];
  const [rows, detectors] = await Promise.all([
    rights.includes("read") ? sources() : null,
    current && (rights.includes("configure") || rights.includes("scan"))
      ? listDetectors(current.scope)
      : undefined,
  ]);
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
            key={[
              current?.scope,
              rights.join(","),
              Boolean(rows),
              asset,
              source,
            ].join("/")}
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
            detectors={detectors}
            editor={
              current && rights.includes("configure")
                ? {
                    suggest: draftDetector.bind(null, current.scope),
                    test: testDetector.bind(null, current.scope),
                    publish: publishDetector.bind(null, current.scope),
                  }
                : undefined
            }
            registerTable={
              current && rights.includes("configure")
                ? connectSupabase.bind(null, current.scope)
                : undefined
            }
            asset={asset}
            sourceFilter={source}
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
