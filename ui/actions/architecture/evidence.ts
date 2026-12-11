"use server";

import { apiBaseUrl, getAuthHeaders } from "@/lib";
import { parseArchitectureEvidence } from "@/lib/architecture/evidence";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export async function getScanArchitectureEvidence(
  scanId: string,
  version?: string,
) {
  if (!uuid.test(scanId) || (version && !uuid.test(version))) return null;

  const path = `scans/${scanId}/architecture-evidence${version ? `/${version}` : ""}`;
  const response = await fetch(`${apiBaseUrl}/${path}`, {
    headers: await getAuthHeaders(),
    cache: "no-store",
  });
  if (response.status === 403 || response.status === 404) return null;
  if (!response.ok) throw new Error("Unable to load architecture evidence.");

  const { data } = await response.json();
  const evidence = parseArchitectureEvidence(data?.attributes?.payload);
  if (
    evidence.source.scanId !== scanId ||
    data?.type !== "architecture-snapshots" ||
    typeof data?.id !== "string" ||
    !uuid.test(data.id) ||
    (version && data.id !== version) ||
    typeof data.attributes.digest !== "string" ||
    !/^[0-9a-f]{64}$/.test(data.attributes.digest)
  ) {
    throw new Error("Architecture evidence does not match the requested scan.");
  }
  return {
    id: data.id as string,
    digest: data.attributes.digest as string,
    evidence,
  };
}
