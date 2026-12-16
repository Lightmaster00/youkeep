/**
 * The tracking state of a subscription import batch: which items were queued,
 * which are done or failed and why. Kept in memory (like the download workers'
 * state) — a restart loses the counters, but every channel and show keeps its
 * own import status in the database either way. Only recent batches are kept.
 */

export type ImportItemStatus = 'queued' | 'done' | 'failed';
export type ImportItemKind = 'channel' | 'feed';

export interface ImportBatchItem {
  key: string;
  kind: ImportItemKind;
  name: string;
  url: string;
  channelId?: string;
  status: ImportItemStatus;
  error?: string;
}

/** The common options every item of a batch is imported with. */
export interface ImportBatchOptions {
  downloadVideos?: boolean;
  downloadShorts?: boolean;
  downloadLives?: boolean;
  dateAfter?: string | null;
  visibility?: string;
  syncStatus?: string;
  quality?: string;
}

export interface ImportBatch {
  id: string;
  createdAt: number;
  options: ImportBatchOptions;
  items: ImportBatchItem[];
}

const MAX_BATCHES_KEPT = 20;

interface BatchState { batches: Map<string, ImportBatch>; order: string[] }

// Global-backed so development hot reloads keep one registry (the queue's pattern).
const G_IMPORT_BATCHES = Symbol.for('YouKeep.importBatches');
const _g = globalThis as any;
if (!(G_IMPORT_BATCHES in _g)) {
  _g[G_IMPORT_BATCHES] = { batches: new Map(), order: [] } satisfies BatchState;
}
const state: BatchState = _g[G_IMPORT_BATCHES];

export function createImportBatch(options: ImportBatchOptions, items: Omit<ImportBatchItem, 'status'>[]): ImportBatch {
  const batch: ImportBatch = {
    id: crypto.randomUUID(),
    createdAt: Date.now(),
    options,
    items: items.map((item) => ({ ...item, status: 'queued' as const })),
  };
  state.batches.set(batch.id, batch);
  state.order.push(batch.id);
  while (state.order.length > MAX_BATCHES_KEPT) {
    const oldest = state.order.shift()!;
    state.batches.delete(oldest);
  }
  return batch;
}

export function getImportBatch(id: string): ImportBatch | undefined {
  return state.batches.get(id);
}

/** Records the outcome of one item (a failure keeps its reason for the screen). */
export function markImportItem(batchId: string, key: string, status: ImportItemStatus, error?: string): void {
  const batch = state.batches.get(batchId);
  if (!batch) return;
  const item = batch.items.find((i) => i.key === key);
  if (!item) return;
  item.status = status;
  item.error = error;
}

/** The items of a batch that failed, for the "Retry failures" button. */
export function failedImportItems(batchId: string): ImportBatchItem[] {
  return (state.batches.get(batchId)?.items ?? []).filter((item) => item.status === 'failed');
}