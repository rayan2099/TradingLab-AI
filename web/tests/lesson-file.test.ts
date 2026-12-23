import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decode, imageType, readLesson } from '../src/lib/lesson-file';
import { LONGEST, split } from '../src/lib/passages';

const at = (body: string, a: number, z: number) => [...body].slice(a, z).join('');
const bytes = (s: string) => new TextEncoder().encode(s);

describe('passages', () => {
  it('keeps the exact place of every passage, counted in characters', () => {
    const body = 'فقرة أولى 📈\n\n\nثانية\n \t\nثالثة\n\n';
    const p = split(body);
    expect(p.map((x) => x[2])).toEqual(['فقرة أولى 📈', 'ثانية', 'ثالثة']);
    for (const [a, z, text] of p) expect(at(body, a, z)).toBe(text);
  });
  it('cuts a transcript without blank lines between sentences and loses nothing', () => {
    const body = 'جملة قصيرة عن السعر 📉. '.repeat(700);
    const p = split(body);
    expect(p.length).toBeGreaterThan(4);
    expect(p.map((x) => x[2]).join('')).toBe(body);
    for (const [a, z, text] of p) {
      expect(z - a).toBeLessThanOrEqual(LONGEST);
      expect(at(body, a, z)).toBe(text);
      expect(text.trimEnd().endsWith('.')).toBe(true);
    }
    expect(split('س'.repeat(LONGEST + 1)).map((x) => x[1] - x[0])).toEqual([LONGEST, 1]);
  });
  it('reads the fictional lesson as six passages', () => {
    const text = readFileSync('../worker/tests/fixtures/TradingLab_QA_001_AR.txt', 'utf8');
    const { body, passages } = readLesson('TradingLab_QA_001_AR.txt', text);
    expect(body).toBe(text);
    expect(passages).toHaveLength(6);
    expect(passages[3].body.startsWith('قاعدة:')).toBe(true);
    expect(passages[4].body.startsWith('استثناء:')).toBe(true);
  });
});

describe('lesson files', () => {
  it('keeps the time of subtitles and drops their numbering', () => {
    const srt =
      '\uFEFF1\r\n00:00:01,000 --> 00:00:03,500\r\nننتظر <i>إغلاق</i> الشمعة\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\nثم نراجع الحجم\r\n\r\n3\r\n01:12:30,000 --> 01:12:33,000\r\nقاعدة: لا ندخل قبل الإغلاق\r\n';
    const { body, passages } = readLesson('درس.srt', srt);
    expect(passages.map((p) => p.locator)).toEqual(['00:00:01–00:00:06', '01:12:30–01:12:33']);
    expect(body).toBe('ننتظر إغلاق الشمعة\nثم نراجع الحجم\n\nقاعدة: لا ندخل قبل الإغلاق');
    for (const p of passages) expect(at(body, p.start, p.end)).toBe(p.body);
    const vtt = 'WEBVTT\n\nNOTE x\n\n00:05.000 --> 00:07.000 align:start\nHello\n\n00:07.100 --> 00:09.000\nHello\n';
    expect(readLesson('a.vtt', vtt)).toMatchObject({ body: 'Hello', passages: [{ locator: '00:00:05–00:00:07' }] });
  });
  it('reads UTF-8, UTF-16 and old Arabic Windows text, and refuses what is not text', () => {
    expect(decode(bytes('درس'))).toEqual({ text: 'درس', encoding: 'utf-8' });
    expect(decode(new Uint8Array([0xff, 0xfe, 0x2f, 0x06]))?.text).toBe('د');
    expect(decode(new Uint8Array([0xe3, 0xd1, 0xcd, 0xc8, 0xc7]))).toEqual({ text: 'مرحبا', encoding: 'windows-1256' });
    expect(decode(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0, 1, 2]))).toBeNull();
    expect(decode(new Uint8Array([0x80, 0x81, 0xfe, 0x41]))).toBeNull();
  });
  it('knows a picture by its bytes and never accepts SVG', () => {
    expect(imageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d]))).toBe('image/png');
    expect(imageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(imageType(bytes('RIFF1234WEBPVP8 '))).toBe('image/webp');
    expect(imageType(bytes('<svg onload="x()"/>'))).toBeNull();
  });
});
