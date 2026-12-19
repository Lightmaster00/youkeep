// What GET /api/channels/:id answers (the list endpoint answers without stats).
export interface ChannelStats {
  totalCount: number;
  completedCount: number;
  completedVideosCount: number;
  completedShortsCount: number;
  pendingVideosCount: number;
  pendingShortsCount: number;
  downloadingVideosCount: number;
  downloadingShortsCount: number;
  failedVideosCount: number;
  failedShortsCount: number;
  livesCount: number;
  completedLivesCount: number;
  totalDuration: number;
  totalViews: number;
  totalSize: number;
}

export interface ChannelDetailResponse {
  channel?: any;
  stats?: ChannelStats;
}

export async function useChannelDetail() {
  // The channel's videos are loaded per tab, a page at a time, by
  // useChannelVideoPages (ChannelVideoGrid). useFetch forwards the viewer's
  // cookies during SSR, so a private channel renders for whoever may see it.
  const route = useRoute();
  const channelId = ref(route.query.channelId ? String(route.query.channelId) : '');

  watch(() => route.query.channelId, (newId) => {
    // Only update if we are still on the channels page to prevent transition flash
    if (route.path === '/channels') {
      channelId.value = newId ? String(newId) : '';
    }
  });

  // A plain string URL (not Nitro's typed route union) keeps the type checker
  // from expanding every API route, which made it give up on this call.
  const url = computed<string>(() => channelId.value ? `/api/channels/${encodeURIComponent(channelId.value)}` : '/api/channels');
  const { data: singleChannelData, error: channelError, refresh: refreshSingleChannel } = await useFetch<ChannelDetailResponse>(url as Ref<string>);
  const channel = computed(() => {
    if (!channelId.value) return null;
    return singleChannelData.value?.channel || null;
  });
  // Unknown and inaccessible channels both answer 404: one "not found" state.
  const channelNotFound = computed(() => !!channelId.value && !!channelError.value);

  return {
    channelId, channel, channelNotFound, singleChannelData, refreshSingleChannel,
  };
}
