import type { RenderedDiagram } from "./mermaid-renderer";

const palette: Record<string, string> = {
  "#fff": "#172331",
  "#ffffff": "#172331",
  "#eff4e7": "#203126",
  "#e3f3f4": "#18333b",
  "#f5f7fb": "#222c39",
  "#f5f7fa": "#222c39",
  "#fff8ec": "#352c20",
  "#fbf8fd": "#2d2536",
  "#f2f5fc": "#233147",
  "#f7f9fc": "#1d2938",
  "#edf4fb": "#293a50",
  "#182638": "#e1eaf2",
  "#182a3f": "#c6d6e9",
  "#35465c": "#b9c9df",
  "#087d88": "#69c6ce",
  "#7540d8": "#b59aee",
  "#2780aa": "#76bddb",
  "#457000": "#add47e",
  "#136e90": "#81cce0",
  "#4b6487": "#a2b8ce",
  "#344d69": "#c5d4e4",
  "#6d7e94": "#c4d1dd",
  "#985517": "#efb97e",
  "#42536a": "#bdcbdc",
  "#c5d0de": "#495b6c",
  "#cad5e3": "#495b6c",
};

function darkColor(color: string) {
  if (palette[color]) return palette[color];
  const channels = color.slice(1).match(/../g);
  if (channels?.length !== 3) return color;
  return (
    "#" +
    channels
      .map((hex) =>
        Math.round(128 + parseInt(hex, 16) * 0.5)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

// Theme the image itself so the minimap, focused artwork and SVG export agree.
export function withCanvasTheme(diagram: RenderedDiagram, theme: "light" | "dark" = "light"): RenderedDiagram {
  if (theme === "light") return diagram;
  const doc = new DOMParser().parseFromString(diagram.svg, "image/svg+xml");
  const root = doc.documentElement as unknown as SVGSVGElement;
  root.dataset.canvasTheme = theme;
  root.style.backgroundColor = "#101922";
  if (root.hasAttribute("data-aws-topology")) {
    for (const el of root.querySelectorAll("[fill], [stroke]")) {
      if (el.closest("mask, clipPath")) continue;
      for (const attr of ["fill", "stroke"]) {
        const color = el.getAttribute(attr);
        if (color && /^#[0-9a-f]{3,6}$/i.test(color)) el.setAttribute(attr, darkColor(color.toLowerCase()));
      }
    }
    // Flood the alpha mask of transparent resource icons. A brightness adjustment
    // alone would leave black strokes invisible on the dark drawing surface.
    const defs = root.querySelector("defs")!;
    for (const [kind, color] of Object.entries({ actor: "#d2dfe9", gateway: "#b89bff", storage: "#c2da86" })) {
      const id = "ostya-dark-ink-" + kind;
      const filter = doc.createElementNS(root.namespaceURI, "filter");
      filter.id = id;
      const ink = doc.createElementNS(root.namespaceURI, "feFlood");
      ink.setAttribute("flood-color", color);
      const mask = doc.createElementNS(root.namespaceURI, "feComposite");
      mask.setAttribute("in2", "SourceAlpha");
      mask.setAttribute("operator", "in");
      filter.append(ink, mask);
      defs.append(filter);
      root
        .querySelectorAll(`[data-outline-icon="${kind}"] > image`)
        .forEach((image) => image.setAttribute("filter", `url(#${id})`));
    }
  } else {
    // Mermaid supplies inline class styles, including hidden layout links. Keep those
    // links hidden and tint only visible artwork and the backgrounds behind its text.
    const paint = (selector: string, attr: string, value: string) =>
      root.querySelectorAll<SVGElement>(selector).forEach((el) => el.style.setProperty(attr, value, "important"));
    paint("g.cluster > rect", "fill", "#172331");
    paint("g.cluster > rect", "stroke", "#697f99");
    paint("g.node .basic.label-container, g.node > rect, g.node > polygon", "fill", "#273849");
    paint("g.node .basic.label-container, g.node > rect, g.node > polygon", "stroke", "#839ab2");
    paint(".labelBkg, .edgeLabel rect", "fill", "#1d2938");
    paint("text, tspan", "fill", "#e1eaf2");
    paint(".flowchart-link", "stroke", "#a9bed2");
    paint("marker path", "fill", "#a9bed2");
    paint("marker path", "stroke", "#a9bed2");
  }
  const svg = new XMLSerializer().serializeToString(root);
  return { ...diagram, svg, url: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg) };
}
