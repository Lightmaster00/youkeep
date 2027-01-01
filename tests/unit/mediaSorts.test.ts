import { describe, it, expect } from 'vitest';
import { nameKey, sortItems, sortPlaylists } from '../../shared/mediaSorts';

const ACCENTED_E = String.fromCharCode(0xc9);
const items = [
  { id: 'a', title: 'Part 10', upload_date: '20240101', view_count: 5, duration: 60 },
  { id: 'b', title: 'Part 2', upload_date: null, view_count: null, duration: null },
  { id: 'c', title: `"${ACCENTED_E}lan"`, upload_date: '20250101', view_count: 50, duration: 600 },
];
const order = (sort: string) => sortItems(items, sort).map((i) => i.id).join('');

describe('sortItems', () => {
  it('leaves the playlist as it is for its own order or an unknown one', () => {
    expect(sortItems(items, 'manual')).toBe(items);
    expect(sortItems(items, 'constructor_desc')).toBe(items);
    expect(sortItems(items, '')).toBe(items);
  });

  it('keeps unknown values last whatever the direction', () => {
    expect([order('date_desc'), order('date_asc')]).toEqual(['cab', 'acb']);
    expect([order('duration_desc'), order('duration_asc')]).toEqual(['cab', 'acb']);
    expect(order('popular')).toBe('cab');
  });

  it('sorts names as a person does: numbers by value, accents and quotes ignored', () => {
    expect([order('name_asc'), order('name_desc')]).toEqual(['cba', 'abc']);
    expect(nameKey(`"${ACCENTED_E}lan"`)).toBe('elan"');
  });
});

it('sorts playlists by name and size, newest first otherwise', () => {
  const lists = [{ title: 'b', n: 1 }, { title: 'A', n: 2 }];
  expect(sortPlaylists(lists, 'added_desc', (p) => p.n)).toBe(lists);
  expect(sortPlaylists(lists, 'name_asc', (p) => p.n).map((p) => p.title)).toEqual(['A', 'b']);
  expect(sortPlaylists(lists, 'items_desc', (p) => p.n).map((p) => p.title)).toEqual(['A', 'b']);
});
