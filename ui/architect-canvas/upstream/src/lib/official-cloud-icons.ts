import awsPack from "../assets/official-cloud-icons/aws-icons.json" with { type: "json" };
import azurePack from "../assets/official-cloud-icons/azure-icons.json" with { type: "json" };
import { officialIconSvg } from "./icon-svg.ts";
import type { OfficialIcon } from "./icon-svg.ts";

// The catalogue is bundled artwork, preserving the publisher's fills and paths.
const dataUri = (svg: string) => `data:image/svg+xml;base64,${btoa(String.fromCharCode(...new TextEncoder().encode(svg)))}`;
const catalogue: Record<string, OfficialIcon> = { ...awsPack.icons, ...azurePack.icons };
const iconCache = new Map<string, string>();
export function officialIcon(key: string) {
  const icon = catalogue[key];
  if (!icon) return undefined;
  if (!iconCache.has(key)) iconCache.set(key, dataUri(officialIconSvg(icon)));
  return iconCache.get(key)!;
}
