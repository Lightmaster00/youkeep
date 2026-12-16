import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { parseCsv, parseTakeoutSubscriptions, parseOpml, parseSubscriptionFile, decodeXmlEntities, ImportFileError } from '../../server/utils/importParsers';

const fixture = (name: string) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures', name), 'utf8');

describe('parseCsv', () => {
  it('handles quotes, embedded commas and doubled quotes', () => {
    expect(parseCsv('a,b\n"c,1","say ""hi"""\n')).toEqual([['a', 'b'], ['c,1', 'say "hi"']]);
  });
});

describe('parseTakeoutSubscriptions', () => {
  it('reads a real Takeout export: ids, urls, titles, quoted commas', () => {
    const { items, problems } = parseTakeoutSubscriptions(fixture('takeout-subscriptions.csv'));
    expect(items.map((i) => i.name)).toContain('Linus Tech Tips');
    expect(items.find((i) => i.channelId === 'UCXuqSBlHAE6Xw-yeJA0Tunw')).toMatchObject({ name: 'Linus Media Group, Inc.' });
    expect(items.find((i) => i.name.includes('"quotes"'))).toBeTruthy();
    // The row without an address is a problem, not an item.
    expect(problems).toHaveLength(1);
    expect(problems[0]!.reason).toMatch(/no channel address/);
    expect(items.every((i) => i.kind === 'channel' && /^https?:/.test(i.url))).toBe(true);
  });

  it('maps translated headers (French)', () => {
    const text = 'Id de la chaîne,URL de la chaîne,Titre de la chaîne\nUCabc123,https://www.youtube.com/channel/UCabc123,Chaîne Test';
    const { items } = parseTakeoutSubscriptions(text);
    expect(items).toEqual([{ kind: 'channel', name: 'Chaîne Test', url: 'https://www.youtube.com/channel/UCabc123', channelId: 'UCabc123' }]);
  });

  it('falls back to the positional order when no header is known', () => {
    const text = 'foo,bar,baz\nUCxyz,https://www.youtube.com/channel/UCxyz,Named\n';
    const { items } = parseTakeoutSubscriptions(text);
    expect(items[0]).toMatchObject({ channelId: 'UCxyz', name: 'Named' });
  });

  it('refuses an empty file and flags non-http addresses', () => {
    expect(() => parseTakeoutSubscriptions('')).toThrow(ImportFileError);
    const { items, problems } = parseTakeoutSubscriptions('Channel Id,Channel Url,Channel Title\nUCa,ftp://example.com/x,Ftp Channel');
    expect(items).toEqual([]);
    expect(problems[0]!.reason).toMatch(/not an http\(s\) URL/);
  });
});

describe('parseOpml', () => {
  it('reads an AntennaPod export: feeds only, folders skipped, entities decoded', () => {
    const { items } = parseOpml(fixture('antennapod.opml'));
    expect(items.map((i) => i.name)).toEqual(['Syntax', 'The Changelog', 'Hacker News Podcast & Co']);
    // The &amp; in the address is decoded back to &.
    expect(items[2]!.url).toBe('https://feeds.example.com/hn-podcast?a=1&b=2');
    expect(items.every((i) => i.kind === 'feed')).toBe(true);
  });

  it('reads a Pocket Casts export (OPML 1, single-quoted attributes, no title)', () => {
    const { items } = parseOpml(fixture('pocketcasts.opml'));
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ name: 'The Comedy Hour', url: 'https://feeds.example.com/comedy-hour' });
    // An outline without text or title falls back to its address.
    expect(items[1]!.name).toBe('https://notacommonpodcast.example.com/feed.xml');
  });

  it('refuses DTDs and external entities', () => {
    expect(() => parseOpml('<?xml version="1.0"?><!DOCTYPE opml [<!ENTITY x "y">]><opml><body><outline xmlUrl="https://a.b/c"/></body></opml>')).toThrow(/DTD or external entities/);
    expect(() => parseOpml('<opml><!ENTITY x "y"><body/></opml>')).toThrow(ImportFileError);
  });

  it('refuses a file with no feed at all', () => {
    expect(() => parseOpml('<opml version="2.0"><head/><body><outline text="folder"/></body></opml>')).toThrow(/No feed found/);
  });
});

describe('parseSubscriptionFile', () => {
  it('auto-detects OPML from its declaration and defaults to CSV otherwise', () => {
    expect(parseSubscriptionFile('auto', fixture('antennapod.opml')).items[0]!.kind).toBe('feed');
    expect(parseSubscriptionFile('auto', 'Channel Id,Channel Url,Channel Title\nUCa,https://www.youtube.com/channel/UCa,A').items[0]!.kind).toBe('channel');
    expect(() => parseSubscriptionFile('takeout', fixture('antennapod.opml'))).not.toThrow(); // a CSV parser never crashes on XML text
  });
});

describe('decodeXmlEntities', () => {
  it('decodes the predefined and numeric entities, leaving unknown ones alone', () => {
    expect(decodeXmlEntities('&lt;a&gt; &quot;q&quot; &apos;s&apos; &#65;&#x42; &nbsp; &amp;')).toBe('<a> "q" \'s\' AB &nbsp; &');
  });
});

describe('Takeout headers in other languages', () => {
  it.each([
    ['Japanese', 'チャンネル ID,チャンネル URL,チャンネル名'],
    ['Japanese, full width', 'チャンネル ＩＤ,チャンネルＵＲＬ,チャンネル名'],
    ['Russian', 'Идентификатор канала,URL канала,Название канала'],
    ['Chinese', '频道 ID,频道网址,频道名称'],
    ['only the title known', 'x,y,Channel Title'],
    ['nothing known', 'ID des chaînes,URL des chaînes,Titres des chaînes'],
  ])('%s', (_label, header) => {
    const { items, problems } = parseTakeoutSubscriptions(`${header}\nUCabc,http://www.youtube.com/channel/UCabc,Chan\n`);
    expect(problems).toEqual([]);
    expect(items).toEqual([{ kind: 'channel', name: 'Chan', url: 'http://www.youtube.com/channel/UCabc', channelId: 'UCabc' }]);
  });

  it('columns in another order are still followed', () => {
    const { items } = parseTakeoutSubscriptions('Channel Title,Channel Id,Channel Url\nChan,UCabc,http://www.youtube.com/channel/UCabc\n');
    expect(items[0]).toMatchObject({ name: 'Chan', channelId: 'UCabc' });
  });
});
