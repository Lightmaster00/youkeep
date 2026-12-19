<template>
  <div class="channel-videos-section">
    <!-- Playlist List View -->
    <template v-if="!selectedPlaylistId">
      <div class="videos-section-header" style="display: flex; align-items: center; justify-content: space-between;">
        <h2 class="section-title">{{ t('channels.tabPlaylists') }}</h2>
        <button
          @click="handleSyncPlaylists"
          class="btn btn-secondary btn-sm"
          :disabled="syncingPlaylists"
        >
          {{ syncingPlaylists ? 'Syncing...' : 'Sync Playlists' }}
        </button>
      </div>

      <div v-if="playlistsPending" class="videos-loading">
        <div class="spinner"></div>
      </div>

      <EmptyState
        v-else-if="channelPlaylists.length === 0"
        :title="t('channels.noPlaylistsTitle')"
        :description="t('channels.noPlaylistsDesc')"
        icon="folder"
      />

      <div v-else class="video-grid playlists-video-grid">
        <div
          v-for="playlist in channelPlaylists"
          :key="playlist.id"
          class="video-card premium-card"
          @click="openPlaylist(playlist.id)"
          style="cursor: pointer;"
        >
          <MediaFrame class="thumbnail-wrapper" kind="video" :src="playlist.thumbnail_url" img-class="thumbnail-img" :alt="t('channels.tabPlaylists')">
            <!-- Overlay to make it look like a playlist card -->
            <div style="position: absolute; right: 0; top: 0; bottom: 0; width: 40%; background: rgba(0, 0, 0, 0.7); backdrop-filter: blur(2px); z-index: 2; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; border-top-right-radius: inherit; border-bottom-right-radius: inherit;">
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color: white;"><line x1="8" y1="6" x2="21" y2="6"></line><line x1="8" y1="12" x2="21" y2="12"></line><line x1="8" y1="18" x2="21" y2="18"></line><line x1="3" y1="6" x2="3.01" y2="6"></line><line x1="3" y1="12" x2="3.01" y2="12"></line><line x1="3" y1="18" x2="3.01" y2="18"></line></svg>
              <span style="font-size: 12px; font-weight: 700; color: white;">{{ playlist.video_count }}</span>
            </div>
          </MediaFrame>
          <div class="video-info" style="padding: 10px; display: flex; flex-direction: column; flex: 1;">
            <h4 class="video-title" style="font-size: 14px; font-weight: 600; line-height: 1.4; color: white; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;">
              {{ playlist.title }}
            </h4>
            <p v-if="playlist.description" style="font-size: 12px; color: var(--text-secondary); margin-top: 6px; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;">
              {{ playlist.description }}
            </p>
          </div>
        </div>
      </div>
    </template>

    <!-- Playlist Detail View -->
    <template v-else>
      <div class="videos-section-header" style="display: flex; align-items: center; gap: 12px;">
        <button @click="closePlaylist" class="btn btn-secondary btn-sm" style="display: inline-flex; align-items: center; gap: 6px;">
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg>
          {{ t('channels.backToPlaylists') }}
        </button>
        <h2 class="section-title" style="margin-left: 8px;">{{ selectedPlaylistData?.playlist?.title }}</h2>
      </div>

      <div v-if="loadingPlaylistDetail" class="videos-loading">
        <div class="spinner"></div>
      </div>

      <EmptyState
        v-else-if="!selectedPlaylistData?.videos?.length"
        :title="t('channels.emptyPlaylistTitle')"
        :description="t('channels.emptyPlaylistDesc')"
        icon="video"
      />

      <!-- Long videos, then Shorts in their own section, never interleaved. -->
      <template v-else>
      <section
        v-for="group in playlistGroups"
        :key="group.kind"
        class="channel-playlist-kind"
        :data-testid="`channel-playlist-${group.kind}`"
      >
        <h3 v-if="playlistGroups.length > 1" class="section-title channel-playlist-kind-title">{{ group.title }}</h3>
      <div :class="group.kind === 'shorts' ? 'shorts-grid' : 'video-grid'">
        <VideoCard
          v-for="video in group.items"
          :key="video.id"
          :video="video"
          :show-channel-info="false"
          :clickable="video.download_status === 'completed'"
          :to="`/watch/${video.id}?playlistId=${selectedPlaylistId}`"
          @hidden="onVideoHidden"
        >
          <template #thumbnail-overlay>
            <span class="badge queue-status-badge" :class="getBadgeClass(video.download_status)" style="top: 8px; right: 8px;">
              {{ formatStatus(video.download_status) }}
            </span>
            <span class="badge" style="position: absolute; bottom: 8px; left: 8px; background: rgba(0, 0, 0, 0.7); font-size: 11px; padding: 2px 6px; border-radius: 4px; font-weight: 700; z-index: 2;">
              #{{ video.position }}
            </span>
          </template>
        </VideoCard>
      </div>
      </section>
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onUnmounted } from 'vue';
import { useToast } from '~/composables/useToast';
import { useChannelDetail } from '~/composables/useChannelDetail';
import { splitShorts } from '~/utils/videoKinds';

const toast = useToast();
const { t } = useI18n();

const { channelId } = await useChannelDetail();
// Shared with the video grids of this page, which drop these ids too.
const hiddenIds = useState<string[]>('channel_hidden_video_ids', () => []);

// A plain string URL keeps the type checker from expanding every API route.
const playlistsUrl = computed<string>(() => channelId.value ? `/api/channels/${encodeURIComponent(channelId.value)}/playlists` : '/api/channels');
const { data: playlistsData, pending: playlistsPending, refresh: refreshPlaylists } = await useFetch<{ playlists?: any[] }>(playlistsUrl as Ref<string>);
const channelPlaylists = computed(() => {
  if (!channelId.value) return [];
  return playlistsData.value?.playlists || [];
});

const selectedPlaylistId = ref('');
const selectedPlaylistData = ref<any>(null);
const playlistGroups = computed(() => {
  const { videos, shorts } = splitShorts<any>(selectedPlaylistData.value?.videos);
  return [
    { kind: 'videos', title: t('channels.tabVideos'), items: videos },
    { kind: 'shorts', title: t('channels.tabShorts'), items: shorts },
  ].filter((g) => g.items.length > 0);
});
const loadingPlaylistDetail = ref(false);
const syncingPlaylists = ref(false);

const openPlaylist = async (playlistId: string) => {
  selectedPlaylistId.value = playlistId;
  loadingPlaylistDetail.value = true;
  try {
    selectedPlaylistData.value = await $fetch(`/api/playlists/${playlistId}`);
  } catch (err) {
    toast.error(t('channels.playlistLoadFailed'));
  } finally {
    loadingPlaylistDetail.value = false;
  }
};

const closePlaylist = () => {
  selectedPlaylistId.value = '';
  selectedPlaylistData.value = null;
};

watch(channelId, () => {
  closePlaylist();
});

let syncPlaylistsRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let unmounted = false;

async function handleSyncPlaylists() {
  if (!channelId.value) return;
  syncingPlaylists.value = true;
  try {
    const res = await $fetch<any>(`/api/admin/channels/${channelId.value}/sync-playlists`, {
      method: 'POST'
    });
    toast.success(res.message || 'Playlist sync started.');
    if (unmounted) return;
    // The sync runs in the background on the server; give it a moment before refreshing.
    syncPlaylistsRefreshTimer = setTimeout(() => {
      syncPlaylistsRefreshTimer = null;
      refreshPlaylists();
    }, 5000);
  } catch (err: any) {
    toast.error(err.data?.statusMessage || 'Failed to start playlist sync.');
  } finally {
    syncingPlaylists.value = false;
  }
}

onUnmounted(() => {
  unmounted = true;
  if (syncPlaylistsRefreshTimer) {
    clearTimeout(syncPlaylistsRefreshTimer);
    syncPlaylistsRefreshTimer = null;
  }
});

const onVideoHidden = (id: string) => {
  if (selectedPlaylistData.value && selectedPlaylistData.value.videos) {
    selectedPlaylistData.value.videos = selectedPlaylistData.value.videos.filter((v: any) => v.id !== id);
  }
  if (!hiddenIds.value.includes(id)) hiddenIds.value = [...hiddenIds.value, id];
};

const formatStatus = (status: string): string => {
  switch (status) {
    case 'pending': return t('channels.status.pending');
    case 'downloading': return t('channels.status.downloading');
    case 'completed': return t('channels.status.completed');
    case 'failed': return t('channels.status.failed');
    default: return status;
  }
};

const getBadgeClass = (status: string): string => {
  switch (status) {
    case 'pending': return 'badge-pending';
    case 'downloading': return 'badge-downloading';
    case 'completed': return 'badge-completed';
    case 'failed': return 'badge-failed';
    default: return '';
  }
};

defineExpose({ channelPlaylists, closePlaylist });
</script>
