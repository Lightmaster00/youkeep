import { isSort } from '#shared/mediaSorts';

// The channel page's sort lives in the URL (?sort=), so reload and Back keep
// it; the search box is session state, reset when the channel changes.

export function useChannelVideoFilters() {
  const route = useRoute();
  const router = useRouter();
  const videoSearchQuery = useState<string>('channel_video_search_query', () => '');

  const sortBy = computed<string>({
    get: () => {
      const s = String(route.query.sort || '');
      return isSort('videos', s) ? s : 'date_desc';
    },
    set: (value) => {
      router.replace({ query: { ...route.query, sort: value === 'date_desc' ? undefined : value } });
    },
  });

  watch(() => route.query.channelId, () => {
    // Only reset while still on the channels page, matching useChannelDetail's guard
    // against a navigation-transition flash.
    if (route.path === '/channels') {
      videoSearchQuery.value = '';
    }
  });

  return { videoSearchQuery, sortBy };
}
