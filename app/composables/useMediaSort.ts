import { computed } from 'vue';
import { isSort, type SortList } from '#shared/mediaSorts';

/**
 * The sort of a list, kept in the URL (?sort=) so that reload, Back and a
 * shared link find it again. The default one is left out of the URL.
 */
export function useMediaSort(list: () => SortList, fallback: () => string) {
  const route = useRoute();
  const router = useRouter();
  return computed<string>({
    get: () => (isSort(list(), route.query.sort) ? String(route.query.sort) : fallback()),
    set: (value) => {
      // The page number of the old order means nothing in the new one.
      router.replace({ query: { ...route.query, page: undefined, sort: value === fallback() ? undefined : value } });
    },
  });
}
