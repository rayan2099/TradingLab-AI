/** Longest passage stored as one piece. Transcripts often have no blank lines at all. */
export const LONGEST = 3000;

/** The text as stored: one kind of line break, no byte order mark, nothing PostgreSQL refuses. */
export const clean = (body: string) =>
  body
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replaceAll('\0', '');

/**
 * Paragraphs with their place in the text. A line holding only spaces ends a paragraph too, and a very long one is
 * cut at a line, a sentence or a word. Offsets count characters the way PostgreSQL does (code points), not UTF-16 units.
 */
export function split(body: string): [number, number, string][] {
  const out: [number, number, string][] = [];
  let pos = 0;
  const add = (part: string) => {
    const chars = [...part];
    for (let a = 0; a < chars.length;) {
      let z = chars.length;
      if (z - a > LONGEST) {
        const piece = chars.slice(a, a + LONGEST);
        const last = (test: (i: number) => boolean) => {
          for (let i = piece.length - 1; i > LONGEST / 3; i--) if (test(i)) return i + 1;
          return 0;
        };
        z = a + (last((i) => piece[i] === '\n') || last((i) => piece[i] === ' ' && '.!?؟؛'.includes(piece[i - 1])) || last((i) => piece[i] === ' ') || LONGEST);
      }
      const text = chars.slice(a, z).join('');
      if (text.trim()) out.push([pos + a, pos + z, text]);
      a = z;
    }
    pos += chars.length;
  };
  let at = 0;
  for (const gap of body.matchAll(/\n(?:[ \t\u00A0]*\n)+/g)) {
    add(body.slice(at, gap.index));
    pos += gap[0].length; // line breaks and spaces only, one code unit each
    at = gap.index + gap[0].length;
  }
  add(body.slice(at));
  return out;
}
