export type OfficialIcon = { body: string; width: number; height: number };

// The official catalogue includes xlink gradient references. Each embedded
// image is its own XML document and cannot inherit namespaces from the page.
export function officialIconSvg(icon: OfficialIcon) {
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${icon.width} ${icon.height}">${icon.body}</svg>`;
}
