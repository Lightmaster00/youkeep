import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { flushPromises } from '@vue/test-utils';
import LyricsPanel from '../../app/components/LyricsPanel.vue';

let answer: any;
beforeEach(() => {
  answer = { synced: [{ time: 1, text: 'one' }, { time: 5, text: '' }, { time: 9, text: 'three' }], plain: 'x', instrumental: false };
  vi.stubGlobal('$fetch', vi.fn(async () => { if (answer instanceof Error) throw answer; return answer; }));
});
afterEach(() => vi.unstubAllGlobals());
const mount = async () => {
  const w = await mountSuspended(LyricsPanel, { props: { track: { id: 't1', title: 'Song' }, currentTime: 0 } });
  await flushPromises();
  return w;
};

describe('lyrics panel', () => {
  it('marks the line being sung, and a click goes to it', async () => {
    const w = await mount();
    const current = () => w.findAll('.lyrics-line').findIndex((l) => l.attributes('aria-current') === 'true');
    expect(w.findAll('.lyrics-line').map((l) => l.text())).toEqual(['one', '♪', 'three']);
    expect(current()).toBe(-1);
    await w.setProps({ currentTime: 5.5 });
    expect(current()).toBe(1);
    await w.findAll('.lyrics-line')[2]!.trigger('click');
    expect(w.emitted('seek')).toEqual([[9]]);
    await w.trigger('keydown', { key: 'Escape' });
    expect(w.emitted('close')).toHaveLength(1);
  });

  it('shows plain text, instrumental, none, and an error that can be retried', async () => {
    answer = { synced: null, plain: 'just words', instrumental: false };
    const w = await mount();
    expect(w.text()).toContain('just words');
    const next = async (value: any, id: string) => { answer = value; await w.setProps({ track: { id, title: id } }); await flushPromises(); };
    await next({ synced: null, plain: null, instrumental: true }, 't2');
    expect(w.text()).toContain('instrumental');
    await next({ synced: null, plain: null, instrumental: false }, 't3');
    expect(w.text()).toContain('No lyrics were found');
    await next(new Error('down'), 't4');
    expect(w.text()).toContain('could not be loaded');
    answer = { synced: null, plain: 'back', instrumental: false };
    await w.find('.lyrics-body .btn').trigger('click');
    await flushPromises();
    expect(w.text()).toContain('back');
  });
});
