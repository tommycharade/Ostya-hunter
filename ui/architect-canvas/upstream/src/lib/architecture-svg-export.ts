const SVG_NS = "http://www.w3.org/2000/svg";
const FONT = "Arial, Helvetica, sans-serif";

// Preserve the complete name, including unbroken words and Unicode graphemes.
export function exportTitleLines(name: string, maxWidth: number, measure: (text: string) => number): string[] {
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const lines: string[] = [];
  let line = "";
  for (const { segment } of segments.segment(name.replace(/\s+/gu, " ").trim())) {
    if (line && measure(line + segment) > maxWidth) {
      const breakAt = line.lastIndexOf(" ");
      if (breakAt > 0) {
        lines.push(line.slice(0, breakAt));
        line = line.slice(breakAt + 1);
      } else {
        lines.push(line);
        line = "";
      }
    }
    line += segment;
  }
  if (line.trim()) lines.push(line.trim());
  return lines.length ? lines : ["Untitled design"];
}

/** Export-only presentation. The renderer, canonical design and saved SVG stay unchanged. */
export function architectureSvgExport(svg: string, designName: string, revisionNumber: number): string {
  const document = new DOMParser().parseFromString(svg, "image/svg+xml");
  const diagram = document.documentElement;
  if (document.querySelector("parsererror") || diagram.localName !== "svg" || diagram.namespaceURI !== SVG_NS)
    throw new Error("The diagram could not be prepared for export.");
  const bounds = diagram.getAttribute("viewBox")?.trim().split(/[\s,]+/u).map(Number);
  if (!bounds || bounds.length !== 4 || !bounds.every(Number.isFinite) || bounds[2] <= 0 || bounds[3] <= 0)
    throw new Error("The diagram has invalid export dimensions.");
  if (!Number.isSafeInteger(revisionNumber) || revisionNumber < 1)
    throw new Error("The diagram has no saved version to export.");

  const [, , diagramWidth, diagramHeight] = bounds;
  const scale = Math.max(1, diagramWidth / 1600);
  const margin = 32 * scale;
  const width = Math.max(720, diagramWidth + margin * 2);
  const fontSize = 28 * scale;
  const context = window.document.createElement("canvas").getContext("2d");
  if (!context) throw new Error("The diagram title could not be prepared for export.");
  context.font = `600 ${fontSize}px ${FONT}`;
  const lines = exportTitleLines(designName, width - margin * 2 - 180 * scale, text => context.measureText(text).width);
  const headerHeight = Math.max(104 * scale, (52 + 36 * lines.length) * scale);
  const contentY = headerHeight + margin;
  const footerY = contentY + diagramHeight + margin;
  const height = footerY + 68 * scale;
  const root = document.createElementNS(SVG_NS, "svg");
  root.setAttribute("xmlns", SVG_NS);
  root.setAttribute("width", String(width));
  root.setAttribute("height", String(height));
  root.setAttribute("viewBox", `0 0 ${width} ${height}`);
  root.setAttribute("role", "img");

  const add = (tag: string, attrs: Record<string, string | number> = {}, text?: string, parent: Element = root) => {
    const element = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
    if (text !== undefined) element.textContent = text;
    parent.append(element);
    return element;
  };
  // Every export owns its definitions, avoiding collisions with Mermaid IDs.
  let patternId = "ostya-export-watermark";
  while (document.getElementById(patternId)) patternId += "-export";
  add("title", {}, `${designName} — Version ${revisionNumber}`);
  add("desc", {}, "Architecture exported from ostya.ai. Design name and saved version appear in the title band; the diagram includes a repeated ostya.ai watermark.");
  const dark = diagram.getAttribute("data-canvas-theme") === "dark";
  add("rect", { width, height, fill: dark ? "#101922" : "#ffffff" });
  add("rect", { width, height: headerHeight, fill: dark ? "#172331" : "#f8f7fc" });
  for (const [index, line] of lines.entries())
    add("text", { x: margin, y: (49 + index * 36) * scale, fill: dark ? "#e1eaf2" : "#302b45", "font-family": FONT, "font-size": fontSize, "font-weight": 600 }, line);
  add("text", { x: width - margin, y: 49 * scale, fill: dark ? "#c4d1dd" : "#62577e", "font-family": FONT, "font-size": 17 * scale, "text-anchor": "end" }, `Version ${revisionNumber}`);
  add("path", { d: `M0 ${headerHeight}H${width}`, stroke: dark ? "#495b6c" : "#e5e0ef", "stroke-width": scale });

  // Keep the original viewBox, IDs, styles, embedded official icons and dimensions.
  diagram.setAttribute("x", String((width - diagramWidth) / 2));
  diagram.setAttribute("y", String(contentY));
  diagram.setAttribute("width", String(diagramWidth));
  diagram.setAttribute("height", String(diagramHeight));
  root.append(diagram);
  const defs = add("defs");
  const pattern = add("pattern", { id: patternId, patternUnits: "userSpaceOnUse", width: 300 * scale, height: 170 * scale }, undefined, defs);
  add("text", { x: 150 * scale, y: 85 * scale, transform: `rotate(-25 ${150 * scale} ${85 * scale})`, "text-anchor": "middle", "font-family": FONT, "font-size": 25 * scale, "font-weight": 600, fill: "#7560a6", "fill-opacity": 0.09 }, "ostya.ai", pattern);
  add("rect", { x: margin, y: contentY, width: width - margin * 2, height: diagramHeight, fill: `url(#${patternId})`, "pointer-events": "none", "aria-hidden": "true" });
  add("path", { d: `M${margin} ${footerY}H${width - margin}`, stroke: dark ? "#495b6c" : "#e5e0ef", "stroke-width": scale });
  add("text", { x: margin, y: footerY + 42 * scale, fill: dark ? "#c4d1dd" : "#62577e", "font-family": FONT, "font-size": 15 * scale }, `Architecture · Version ${revisionNumber}`);
  add("text", { x: width - margin, y: footerY + 42 * scale, fill: dark ? "#c1abff" : "#62509a", "font-family": FONT, "font-size": 21 * scale, "font-weight": 600, "text-anchor": "end" }, "ostya.ai");
  return new XMLSerializer().serializeToString(root);
}
