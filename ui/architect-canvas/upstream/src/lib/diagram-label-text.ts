// Label cleanup operates on text leaves only. Never decode an SVG string as
// markup: punctuation such as <script> must remain visible, inert label text.
const xmlCharacter = (point: number) => point === 9 || point === 10 || point === 13 ||
  (point >= 0x20 && point <= 0xd7ff) || (point >= 0xe000 && point <= 0xfffd) ||
  (point >= 0x10000 && point <= 0x10ffff);
const named: Record<string, string> = { quot: '"', amp: '&', apos: "'", lt: '<', gt: '>', nbsp: '\u00a0' };
export function readableDiagramLabel(value: string) {
  return value.replace(/&#(x[\da-f]+|\d+);/gi, (entity, code: string) => {
    const point = code[0].toLowerCase() === 'x' ? Number.parseInt(code.slice(1), 16) : Number(code);
    return xmlCharacter(point) ? String.fromCodePoint(point) : entity;
  });
}
/** Read only quoted compiler data; images/configuration are not label authority.
 * Decode once, preserving a user's literal entity notation rather than guessing
 * that every #47; or &#47; in the final SVG was intended to mean a slash. */
export function diagramSourceLabels(source: string): string[] {
  const result = new Set<string>();
  for (const match of source.matchAll(/"([^"\n]*)"/g)) {
    if (match[1].length > 1200 || /^data:/i.test(match[1])) continue;
    const value = match[1].replace(/<br\s*\/?>/gi, ' ').replace(/#(x[\da-f]+|\d+|quot|amp|apos|lt|gt|nbsp);/gi, (entity, code: string) => {
      if (Object.hasOwn(named, code.toLowerCase())) return named[code.toLowerCase()];
      return readableDiagramLabel('&' + entity);
    });
    if (value.trim()) result.add(value);
  }
  return [...result];
}
export type LabelReplacement = { start: number; end: number; text: string };
const compact = (value: string) => value.replace(/\s/g, '');
/** Recognize escaped spellings only when the entire label matches compiler data.
 * This also handles Mermaid's internal ﬂ°°…¶ß markers, including tokens split
 * across tspans. Backtracking distinguishes an intended '&' from '&#38;'. */
export function diagramLabelReplacements(value: string, expectedLabels: readonly string[]): LabelReplacement[] {
  if (value.length > 5000 || !/[&#ﬂ¶]/u.test(value)) return [];
  const whitespace = (text: string, offset: number) => { while (/\s/.test(text[offset] || '') && offset < text.length) offset++; return offset; };
  if (expectedLabels.some(expected => compact(value) === compact(expected))) return [];
  for (const expected of expectedLabels) {
    if (expected.length > 1200) continue;
    const failed = new Set<string>();
    function match(v: number, e: number): LabelReplacement[] | null {
      v = whitespace(value, v); e = whitespace(expected, e);
      if (e === expected.length) return whitespace(value, v) === value.length ? [] : null;
      const key = v + ':' + e;
      if (failed.has(key) || failed.size > 10000) return null;
      const point = expected.codePointAt(e)!;
      const char = String.fromCodePoint(point);
      if (!xmlCharacter(point)) return null;
      const names = Object.entries(named).filter(([, c]) => c === char).map(([name]) => name);
      const forms = [char, `&#${point};`, `#${point};`, `&#x${point.toString(16)};`, `#x${point.toString(16)};`, `ﬂ°°${point}¶ß`, ...names.flatMap(name => [`&${name};`, `#${name};`, `ﬂ°${name}¶ß`])];
      // A rendered ampersand may itself have been escaped once more.
      for (const form of [...forms].slice(1)) if (form.startsWith('&')) for (const amp of ['&amp;', '&#38;', '&#x26;']) forms.push(amp + form.slice(1));
      for (const form of new Set(forms)) {
        let end = v;
        const folded = /^&?#x/i.test(form);
        for (const symbol of form) {
          if (form !== char) end = whitespace(value, end);
          const actual = value.slice(end, end + symbol.length);
          if ((folded ? actual.toLowerCase() : actual) !== (folded ? symbol.toLowerCase() : symbol)) { end = -1; break; }
          end += symbol.length;
        }
        if (end < 0) continue;
        const rest = match(end, e + char.length);
        if (rest) return form === char ? rest : [{ start: v, end, text: char }, ...rest];
      }
      failed.add(key);
      return null;
    }
    const replacements = match(0, 0);
    if (replacements) return replacements;
  }
  return [];
}
export function readableDiagramSvg(svg: string, source?: string) {
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
  if (parsed.querySelector('parsererror')) throw new Error('The rendered diagram is not valid SVG.');
  const expected = source === undefined ? null : diagramSourceLabels(source);
  for (const label of parsed.querySelectorAll('text')) {
    const walker = parsed.createTreeWalker(label, NodeFilter.SHOW_TEXT);
    const leaves: { node: Node; start: number; end: number }[] = [];
    let node: Node | null, value = '';
    while ((node = walker.nextNode())) { const start = value.length; value += node.nodeValue || ''; leaves.push({ node, start, end: value.length }); }
    const replacements = expected ? diagramLabelReplacements(value, expected) :
      [...value.matchAll(/&#(x[\da-f]+|\d+);/gi)].flatMap(match => {
        const text = readableDiagramLabel(match[0]);
        return text === match[0] ? [] : [{ start: match.index, end: match.index + match[0].length, text }];
      });
    // Edit backwards so offsets stay valid and existing line geometry/styles survive.
    for (const { start, end, text: decoded } of [...replacements].reverse()) {
      let inserted = false;
      for (const leaf of leaves) {
        if (leaf.end <= start || leaf.start >= end) continue;
        const text = leaf.node.nodeValue || '', from = Math.max(0, start - leaf.start), to = Math.min(leaf.end - leaf.start, end - leaf.start);
        leaf.node.nodeValue = text.slice(0, from) + (inserted ? '' : decoded) + text.slice(to); inserted = true;
      }
    }
  }
  return new XMLSerializer().serializeToString(parsed.documentElement);
}
