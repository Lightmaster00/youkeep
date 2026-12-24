import { describe, expect, it } from 'vitest';
import cors from '../../server/middleware/1.cors';
import { mockEvent } from '../helpers/testDb';

const call = (opts: { path: string; method?: string; origin?: string; host?: string }) => {
  const e = mockEvent('', { path: opts.path, method: opts.method ?? 'GET', headers: { ...(opts.origin ? { origin: opts.origin } : {}), host: opts.host ?? 'tv.example.org' } }) as any;
  const result = (cors as any)(e);
  return { result, headers: e.node.res.headers as Record<string, string>, status: e.node.res.statusCode };
};

describe('calls from TV web apps', () => {
  it('lets other origins call the API and the files, without credentials', () => {
    const { headers } = call({ path: '/api/videos', origin: 'null' });
    expect(headers['access-control-allow-origin']).toBe('*');
    expect(headers['access-control-allow-credentials']).toBeUndefined();
    expect(call({ path: '/downloads/a/b.mp4', origin: 'file://' }).headers['access-control-allow-origin']).toBe('*');
  });

  it('answers the browser question before a call with a token', () => {
    const { result, headers, status } = call({ path: '/api/videos', method: 'OPTIONS', origin: 'http://192.168.1.50:8080' });
    expect(result).toBe('');
    expect(status).toBe(204);
    expect(headers['access-control-allow-headers']).toContain('Authorization');
  });

  it('leaves the site itself, pages and same-origin calls as they were', () => {
    expect(call({ path: '/api/videos', origin: 'https://tv.example.org' }).headers['access-control-allow-origin']).toBeUndefined();
    expect(call({ path: '/api/videos' }).headers['access-control-allow-origin']).toBeUndefined();
    expect(call({ path: '/watch/abc', origin: 'null' }).headers['access-control-allow-origin']).toBeUndefined();
  });
});
