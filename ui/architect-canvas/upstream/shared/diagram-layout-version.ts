import { canonicalLayoutJson, checkLayoutBytes, LayoutFailure, layoutDigest } from "./diagram-layout.ts";
import type { CustomLayout, LayoutPresentation, LayoutSave, LayoutVersion } from "./diagram-layout.ts";
import { composeLayout } from "./diagram-layout-geometry.ts";
import { verifyLayoutBasis } from "./diagram-layout-identity.ts";
import type { DesignSnapshot } from "./design-snapshot.ts";

export const sameLayout = (a:unknown,b:unknown) => canonicalLayoutJson(a)===canonicalLayoutJson(b);
export const automaticLayout = {mode:"automatic"} as const;
export const presentationDigest = (p:LayoutPresentation) => layoutDigest(p);

export async function verifyCustomLayout(snapshot:DesignSnapshot,presentation:CustomLayout) {
  const basis=await verifyLayoutBasis(snapshot,presentation);
  return composeLayout(basis,presentation.overrides);
}
export async function verifyLayoutSave(snapshot:DesignSnapshot,request:LayoutSave) {
  checkLayoutBytes(request);
  if (request.change.action==="save") {
    if (await presentationDigest(request.change.presentation)!==request.change.draftDigest)
      throw new LayoutFailure("staleBasis","This save no longer matches the draft. Try saving the current layout.");
    if (request.change.presentation.mode==="custom") await verifyCustomLayout(snapshot,request.change.presentation);
  }
  return layoutDigest(request);
}
export function nextLayoutVersion(
  projectId:string,revisionId:string,head:LayoutVersion|null,request:LayoutSave,restore:LayoutVersion|null,now:string,
) {
  if ((head?.layoutVersion??0)!==request.expectedLayoutVersion)
    throw new LayoutFailure("staleBasis","Another session saved a layout. Reload the saved layout before reapplying your edits.");
  if (request.change.action==="restore" && !restore)
    throw new LayoutFailure("staleBasis","The requested layout version is unavailable.");
  const presentation = request.change.action==="restore" ? restore!.presentation : request.change.presentation;
  if (sameLayout(presentation,head?.presentation??automaticLayout)) return {saved:head,changed:false as const};
  const saved:LayoutVersion={
    schemaVersion:1,projectId,revisionId,viewId:"architecture",
    layoutVersion:(head?.layoutVersion??0)+1,parentVersion:head?.layoutVersion??0,mutationId:request.mutationId,savedAt:now,
    presentation,draftDigest:request.change.action==="restore"?restore!.draftDigest:request.change.draftDigest,
    ...(request.change.action==="save"&&request.change.proposalRunId?{proposalRunId:request.change.proposalRunId}:{}),
  };
  return {saved,changed:true as const};
}
