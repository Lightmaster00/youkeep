import { ref, computed } from 'vue';

const PAGE_SIZE = 30;

// "Load more" paging over a list route: each returns the page under `key` plus
// the `total` count (in `pagination` for /api/videos). `params` are the sort and
// the filters, read at every request; after a change, call reload(). A failed
// page keeps what was already loaded.
export function useRecentList(
  url: string,
  key: 'tracks' | 'episodes' | 'items' | 'albums' | 'videos',
  params: () => Record<string, string | undefined> = () => ({})
) {
  const items = ref<any[]>([]);
  const total = ref(0);
  const loading = ref(false);
  const error = ref(false);
  const loaded = ref(false);
  const hasMore = computed(() => items.value.length < total.value);
  // An answer to an older sort or filter is dropped.
  let generation = 0;

  async function load(offset: number) {
    const mine = generation;
    loading.value = true;
    error.value = false;
    try {
      const data = await $fetch<any>(url, { params: { ...params(), limit: PAGE_SIZE, offset } });
      if (mine !== generation) return;
      const page: any[] = data?.[key] || [];
      if (offset === 0) items.value = page;
      else items.value.push(...page);
      total.value = data?.total ?? data?.pagination?.total ?? 0;
      loaded.value = true;
    } catch {
      if (mine === generation) error.value = true;
    } finally {
      if (mine === generation) loading.value = false;
    }
  }

  async function loadMore() {
    if (!loading.value) await load(items.value.length);
  }

  /** Starts again from the first page; what is shown stays until it arrives. */
  async function reload() {
    generation++;
    await load(0);
  }

  return { items, total, loading, error, loaded, hasMore, loadMore, reload };
}
