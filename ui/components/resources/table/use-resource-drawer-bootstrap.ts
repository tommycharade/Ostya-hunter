"use client";

import { useEffect, useState } from "react";

import { getResourceDrawerData } from "@/actions/resources";
import { sources } from "@/app/(prowler)/data-discovery/_actions";
import {
  coverageLabel,
  date,
  entity,
  readable,
} from "@/app/(prowler)/data-discovery/_lib/assessment";
import { applyOptimisticFindingTriageRowsUpdate } from "@/lib/finding-triage";
import { MetaDataProps } from "@/types";
import type { UpdateFindingTriageInput } from "@/types/findings-triage";
import { OrganizationResource } from "@/types/organizations";
import type { ResourceFinding } from "@/types/resources";

interface UseResourceDrawerBootstrapOptions {
  resourceId: string;
  resourceUid: string;
  providerId: string;
  providerType: string;
  currentPage: number;
  pageSize: number;
  searchQuery: string;
  findingsReloadNonce: number;
}

interface UseResourceDrawerBootstrapReturn {
  discovery: string;
  findingsData: ResourceFinding[];
  findingsMetadata: MetaDataProps | null;
  findingsLoading: boolean;
  hasInitiallyLoaded: boolean;
  providerOrg: OrganizationResource | null;
  resourceTags: Record<string, string>;
  patchTriageUpdate: (input: UpdateFindingTriageInput) => void;
}

export function useResourceDrawerBootstrap({
  resourceId,
  resourceUid,
  providerId,
  providerType,
  currentPage,
  pageSize,
  searchQuery,
  findingsReloadNonce,
}: UseResourceDrawerBootstrapOptions): UseResourceDrawerBootstrapReturn {
  const discoveryKey = JSON.stringify([
    providerId,
    providerType,
    resourceId,
    resourceUid,
  ]);
  const [evidence, setEvidence] = useState<{
    key: string;
    label: string;
  } | null>(null);
  const [findingsData, setFindingsData] = useState<ResourceFinding[]>([]);
  const [findingsMetadata, setFindingsMetadata] =
    useState<MetaDataProps | null>(null);
  const [resourceTags, setResourceTags] = useState<Record<string, string>>({});
  const [findingsLoading, setFindingsLoading] = useState(true);
  const [hasInitiallyLoaded, setHasInitiallyLoaded] = useState(false);
  const [providerOrg, setProviderOrg] = useState<OrganizationResource | null>(
    null,
  );

  const patchTriageUpdate = (input: UpdateFindingTriageInput) => {
    setFindingsData((findings) =>
      applyOptimisticFindingTriageRowsUpdate(findings, input),
    );
  };

  useEffect(() => {
    let cancelled = false;
    const setDiscovery = (label: string) =>
      setEvidence({ key: discoveryKey, label });
    if (providerType === "aws" && /^arn:aws:(s3|logs):/.test(resourceUid)) {
      void sources(resourceId)
        .then((rows) => {
          if (cancelled) return;
          if (!rows) {
            setDiscovery("Unavailable");
            return;
          }
          const latest = rows
            .flatMap((row) => row.attributes.overview.latest ?? [])
            .sort((a, b) => b.at.localeCompare(a.at))[0];
          setDiscovery(
            latest
              ? [
                  date(latest.at),
                  readable(latest.coverage),
                  coverageLabel(latest.coverage, latest.summary.matches ?? {}),
                  ...Object.keys(latest.summary.matches ?? {}).map((key) =>
                    entity(key, latest.detector_labels),
                  ),
                ].join(" · ")
              : "Unassessed",
          );
        })
        .catch(() => {
          if (!cancelled) setDiscovery("Unavailable");
        });
    }

    const loadResourceDrawerData = async () => {
      setFindingsLoading(true);

      try {
        const drawerData = await getResourceDrawerData({
          resourceId,
          resourceUid,
          providerId,
          providerType,
          page: currentPage,
          pageSize,
          query: searchQuery,
        });

        if (cancelled) return;

        setResourceTags(drawerData.resourceTags);
        setProviderOrg(drawerData.providerOrg);
        setFindingsMetadata(drawerData.findingsMeta as MetaDataProps | null);
        setFindingsData(drawerData.findings as ResourceFinding[]);
      } catch (error) {
        if (cancelled) return;
        console.error("Error loading resource drawer data:", error);
        setResourceTags({});
        setProviderOrg(null);
        setFindingsData([]);
        setFindingsMetadata(null);
      } finally {
        if (!cancelled) {
          setFindingsLoading(false);
          setHasInitiallyLoaded(true);
        }
      }
    };

    if (resourceUid) {
      loadResourceDrawerData();
    }

    return () => {
      cancelled = true;
    };
  }, [
    discoveryKey,
    currentPage,
    findingsReloadNonce,
    pageSize,
    providerId,
    providerType,
    resourceId,
    resourceUid,
    searchQuery,
  ]);

  return {
    discovery: evidence?.key === discoveryKey ? evidence.label : "",
    findingsData,
    findingsMetadata,
    findingsLoading,
    hasInitiallyLoaded,
    providerOrg,
    resourceTags,
    patchTriageUpdate,
  };
}
