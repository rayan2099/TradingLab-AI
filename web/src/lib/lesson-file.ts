import { clean, split } from './passages';

/** Reads one lesson file. Runs in the browser before sending and in the tests; nothing here trusts the content. */
export const TEXT_FILES = ['txt', 'md', 'srt', 'vtt'];
export const IMAGE_FILES = ['png', 'jpg', 'jpeg', 'webp'];
export const RECORDINGS = ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'mp3', 'm4a', 'wav', 'ogg', 'aac'];
export const ext = (name: string) => (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
export const stem = (name: string) => name.replace(/\.[^.]+$/, '');

/** UTF-8 or UTF-16, else the older Arabic Windows encoding. Null when it is not text. */
export function decode(bytes: Uint8Array): { text: string; encoding: string } | null {
  const as = (encoding: string, fatal = true) => {
    try {
      return { text: new TextDecoder(encoding, { fatal }).decode(bytes), encoding };
    } catch {
      return null;
    }
  };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return as('utf-16le');
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return as('utf-16be');
  if (bytes.includes(0)) return null;
  const utf8 = as('utf-8');
  if (utf8) return utf8;
  const old = as('windows-1256');
  return old && /[\u0600-\u06FF]{3}/.test(old.text) ? old : null;
}

export type Passage = { start: number; end: number; body: string; locator: string | null };
const seconds = (s: string) => {
  const p = s.replace(',', '.').split(':').map(Number);
  return Math.floor(p.reduce((a, x) => a * 60 + x, 0));
};
export const clock = (s: number) => [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((x) => String(x).padStart(2, '0')).join(':');

/** The words to store, and passages that keep their place in the text and, for subtitles, their time in the recording. */
export function readLesson(name: string, raw: string): { body: string; passages: Passage[] } {
  const text = clean(raw);
  if (!['srt', 'vtt'].includes(ext(name))) return { body: text, passages: split(text).map(([start, end, body]) => ({ start, end, body, locator: null })) };
  const time = /^\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})/;
  const cues: { a: number; z: number; text: string }[] = [];
  for (const block of text.split(/\n[ \t]*\n/)) {
    const lines = block.split('\n');
    const at = lines.findIndex((l) => time.test(l));
    if (at < 0) continue; // the WEBVTT head, notes and styles
    const [, a, z] = time.exec(lines[at])!;
    const words = lines
      .slice(at + 1)
      .map((l) => l.replace(/<[^>]*>/g, '').trim())
      .filter(Boolean)
      .join('\n');
    if (words && words !== cues.at(-1)?.text) cues.push({ a: seconds(a), z: seconds(z), text: words }); // rolling captions repeat a line
  }
  const passages: Passage[] = [];
  let body = '';
  let length = 0;
  for (let i = 0; i < cues.length;) {
    const group = [cues[i++]];
    while (i < cues.length && cues[i].a - group[group.length - 1].z < 4 && group.reduce((n, c) => n + c.text.length, 0) < 500) group.push(cues[i++]);
    if (body) {
      body += '\n\n';
      length += 2;
    }
    const part = group.map((c) => c.text).join('\n');
    const n = [...part].length;
    for (const [s, e, t] of split(part))
      passages.push({ start: length + s, end: length + e, body: t, locator: `${clock(group[0].a)}–${clock(group[group.length - 1].z)}` });
    body += part;
    length += n;
  }
  return { body, passages };
}

const MAGIC: [string, (b: Uint8Array) => boolean][] = [
  ['image/png', (b) => [0x89, 0x50, 0x4e, 0x47].every((x, i) => b[i] === x)],
  ['image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/webp', (b) => String.fromCharCode(...b.slice(0, 4), ...b.slice(8, 12)) === 'RIFFWEBP'],
];
/** What the bytes are, whatever the file name says. SVG is refused because it can carry a script. */
export const imageType = (b: Uint8Array) => MAGIC.find(([, test]) => test(b))?.[0] ?? null;
