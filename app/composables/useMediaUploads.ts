import { ref } from 'vue';
import { IMPORT_CHUNK_BYTES, fileExtension, IMPORT_EXTENSIONS, type ImportItem, type ImportKind } from '#shared/mediaImports';

const BASE = '/api/admin/media-imports';
const RETRY_MS = [1000, 3000, 8000, 20_000];

// Module state: an upload goes on while the administrator looks at other pages.
const items = ref<ImportItem[]>([]);
const loaded = ref(false);
/** Files of this browser still to send, by import id. */
const files = new Map<string, File>();
const sending = ref<string | null>(null);
const refused = ref<string[]>([]);
/** Uploads whose connection keeps failing. */
const stuck = ref<Set<string>>(new Set());

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const keepOpen = (event: BeforeUnloadEvent) => { event.preventDefault(); };

function put(item: ImportItem) {
  const at = items.value.findIndex((i) => i.id === item.id);
  if (at < 0) items.value.unshift(item);
  else items.value[at] = item;
}

async function refresh() {
  const data = await $fetch<{ items: ImportItem[] }>(BASE);
  // The count of what is being sent here is ahead of the answer.
  items.value = data.items.map((item) => {
    const here = item.status === 'uploading' && items.value.find((i) => i.id === item.id);
    return here && here.received > item.received ? { ...item, received: here.received } : item;
  });
  loaded.value = true;
}

async function sendFile(id: string, file: File) {
  let item = items.value.find((i) => i.id === id);
  let failures = 0;
  while (item && item.status === 'uploading' && files.has(id)) {
    const offset: number = item.received;
    try {
      item = await $fetch<ImportItem>(`${BASE}/${id}/chunk`, {
        method: 'PUT', query: { offset }, headers: { 'Content-Type': 'application/octet-stream' },
        body: file.slice(offset, offset + IMPORT_CHUNK_BYTES), retry: 0,
      });
      put(item);
      failures = 0;
      stuck.value.delete(id);
    } catch (err: any) {
      const status = err?.statusCode ?? err?.response?.status;
      // The server tells how far it got (an answer lost on the way).
      const received = err?.data?.data?.received;
      if (status === 409 && typeof received === 'number') {
        put(item = { ...item, received });
        continue;
      }
      if (status && status !== 429 && status < 500) throw err;
      if (failures >= RETRY_MS.length) { stuck.value = new Set(stuck.value).add(id); }
      await sleep(RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]!);
    }
  }
}

async function sendAll(onError: (err: unknown, name: string) => void) {
  if (sending.value) return;
  window.addEventListener('beforeunload', keepOpen);
  try {
    for (let next = files.entries().next().value; next; next = files.entries().next().value) {
      const [id, file] = next;
      sending.value = id;
      try {
        await sendFile(id, file);
      } catch (err) {
        onError(err, file.name);
      }
      files.delete(id);
      stuck.value.delete(id);
    }
  } finally {
    sending.value = null;
    window.removeEventListener('beforeunload', keepOpen);
  }
}

async function add(list: File[], kind: ImportKind | null, onError: (err: unknown, name: string) => void) {
  refused.value = [];
  for (const file of list) {
    if (!IMPORT_EXTENSIONS.includes(fileExtension(file.name)) || file.size === 0) {
      refused.value.push(file.name);
      continue;
    }
    try {
      // The same file again after a cut: its upload goes on where it stopped.
      const cut = items.value.find((i) => i.status === 'uploading' && !files.has(i.id) && i.fileName === file.name.normalize('NFC') && i.size === file.size);
      const item = cut ?? await $fetch<ImportItem>(BASE, { method: 'POST', body: { fileName: file.name, size: file.size, ...(kind ? { kind } : {}) } });
      put(item);
      files.set(item.id, file);
    } catch (err) {
      onError(err, file.name);
      continue;
    }
    void sendAll(onError);
  }
}

async function remove(id: string, media = false) {
  files.delete(id);
  await $fetch(`${BASE}/${id}`, { method: 'DELETE', query: media ? { media: 1 } : {} });
  items.value = items.value.filter((i) => i.id !== id);
}

/** The uploads of files added by hand, and what becomes of them (administrators only). */
export function useMediaUploads() {
  return { items, loaded, sending, refused, stuck, isHere: (id: string) => files.has(id), refresh, add, remove, put, base: BASE };
}
