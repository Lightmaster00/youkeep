import { describe, it, expect } from 'vitest';
import { buildPassages, foldWords, parseVtt } from '../../server/utils/subtitleText';
import { locateMoment, subtitleMatchQueries, subtitleTerms } from '../../server/utils/subtitleSearch';

// The shape YouTube gives automatic captions: a blank first row, word timings,
// and each line written again while it scrolls.
const AUTO = `WEBVTT
Kind: captions
Language: fr

00:00:00.160 --> 00:00:02.310 align:start position:0%
 
bonjour<00:00:00.480><c> à</c><00:00:00.640><c> tous</c>

00:00:02.310 --> 00:00:02.320 align:start position:0%
bonjour à tous
 

00:00:02.320 --> 00:00:05.110 align:start position:0%
bonjour à tous
aujourd'hui<00:00:02.800><c> on</c><00:00:03.000><c> répare</c>

00:00:05.110 --> 00:00:05.120 align:start position:0%
aujourd'hui on répare
 

00:00:05.120 --> 00:00:07.000 align:start position:0%
aujourd'hui on répare
une<00:00:05.500><c> moto</c>
`;

describe('parseVtt', () => {
  it('keeps each scrolling line once, at the time it is first said', () => {
    expect(parseVtt(AUTO)).toEqual([
      { start: 0.16, text: 'bonjour à tous' },
      { start: 2.32, text: "aujourd'hui on répare" },
      { start: 5.12, text: 'une moto' },
    ]);
  });

  it('reads hand-made files: BOM, CRLF, short times, cue numbers, notes, styles, entities', () => {
    const vtt = '﻿WEBVTT\r\n\r\nNOTE not said\r\n\r\nSTYLE\r\n::cue { color: red }\r\n\r\n12\r\n01:02.5 --> 01:04.000\r\n<i>Rock &amp; roll</i>\r\n- Yes\r\n\r\n01:00:00,250 --> 01:00:02,000\r\n{\\an8}Later\r\n';
    expect(parseVtt(vtt)).toEqual([{ start: 62.5, text: 'Rock & roll' }, { start: 62.5, text: '- Yes' }, { start: 3600.25, text: 'Later' }]);
  });

  it('returns nothing for something else', () => {
    for (const s of ['', 'WEBVTT', 'hello\nworld', '<html></html>']) expect(parseVtt(s)).toEqual([]);
  });
});

describe('buildPassages', () => {
  it('covers every word and repeats the next 8 at the end', () => {
    const lines = Array.from({ length: 20 }, (_, i) => ({ start: i * 2, text: `a${i} b${i} c${i} d${i} e${i}` })); // 100 words
    const p = buildPassages(lines);
    expect(p.map((x) => x.text.split(' ').length)).toEqual([48, 48, 20]);
    expect(p[0]!.text.split(' ').slice(40)).toEqual(p[1]!.text.split(' ').slice(0, 8));
    expect(p[0]).toMatchObject({ start: 0, end: 18 });
    expect(buildPassages([])).toEqual([]);
  });
});

describe('search words', () => {
  it('ignores case, accents and punctuation, and never holds FTS syntax', () => {
    expect(foldWords("L'Été à Noël!").map((w) => w.word)).toEqual(['l', 'ete', 'a', 'noel']);
    expect(subtitleTerms('on "répare" OR moto*')).toEqual(['on', 'repare', 'or', 'moto']);
    expect(subtitleMatchQueries(['on', 'repare'])).toEqual(['"on repare"*', '"on" AND "repare"*']);
    expect(subtitleMatchQueries(['une'])).toEqual(['"une"']);
  });

  it('needs three letters and keeps eight words', () => {
    for (const q of ['', 'a', 'on', '!?', undefined]) expect(subtitleTerms(q)).toEqual([]);
    expect(subtitleTerms('a b c d e f g h i j')).toHaveLength(8);
    expect(subtitleTerms('x'.repeat(5000))[0]).toHaveLength(200);
  });
});

describe('locateMoment', () => {
  const lines = parseVtt(AUTO);
  const shown = (m: any) => m.excerpt.map((p: any) => (p.match ? `[${p.text}]` : p.text)).join('');

  it('finds a phrase across two lines, at the line where it starts', () => {
    const m = locateMoment(lines, subtitleTerms('on repare une moto'), 0, 99);
    expect(m!.start).toBe(2.32);
    expect(shown(m)).toBe("bonjour à tous aujourd'hui [on] [répare] [une] [moto]");
  });

  it('prefers the phrase, else the closest words', () => {
    const l = [{ start: 0, text: 'red car' }, { start: 5, text: 'blue house red' }, { start: 9, text: 'blue car red house' }];
    expect(locateMoment(l, ['red', 'house'], 0, 99)!.start).toBe(9);
    const apart = locateMoment(l, ['house', 'blue'], 0, 99)!;
    expect(apart.start).toBe(5);
    expect(shown(apart)).toContain('[blue] [house]');
  });

  it('looks only between the two times, and says so when it is not there', () => {
    expect(locateMoment(lines, ['moto'], 0, 3)).toBeNull();
    expect(locateMoment([], ['moto'], 0, 3)).toBeNull();
  });
});
