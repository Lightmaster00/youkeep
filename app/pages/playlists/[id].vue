<template>
  <div class="playlist-detail-container">
    <div v-if="pending" class="loading-state">
      <div class="spinner"></div>
      <p>{{ t('playlists.detail.loading') }}</p>
    </div>

    <div v-else-if="error" class="error-state glass-panel">
      <h2>{{ t('playlists.detail.errorTitle') }}</h2>
      <p>{{ error }}</p>
      <button class="btn btn-secondary mt-4" @click="navigateTo('/playlists')">{{ t('playlists.detail.back') }}</button>
    </div>

    <div v-else-if="playlist" class="playlist-grid-layout">
      <!-- Sidebar Column -->
      <div class="sidebar-stack" style="display: flex; flex-direction: column; gap: 20px;">
        <!-- Sidebar Playlist Details -->
        <div class="playlist-sidebar-info glass-panel">
        <MediaFrame
          v-if="videos.length"
          class="sidebar-cover"
          kind="video"
          :src="videoThumbSrc(videos[0], 480)"
          :fallback="youtubeThumb(videos[0].id, videos[0].is_short ? 'short' : 'video')"
          img-class="playlist-cover-img"
          loading="eager"
          :alt="t('playlists.detail.coverAlt')"
        />
        <div v-else class="sidebar-cover sidebar-cover--empty">
          <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="color: rgba(255,255,255,0.6);"><line x1="8" y1="6" x2="21" y2="6"></line><line x1="8" y1="12" x2="21" y2="12"></line><line x1="8" y1="18" x2="21" y2="18"></line><line x1="3" y1="6" x2="3.01" y2="6"></line><line x1="3" y1="12" x2="3.01" y2="12"></line><line x1="3" y1="18" x2="3.01" y2="18"></line></svg>
        </div>
        <div class="sidebar-details">
          <h1 class="playlist-title">{{ playlist.title }}</h1>
          
          <div class="playlist-meta-tags">
            <span :class="['visibility-tag', playlist.visibility]">
              {{ playlist.rules ? t('smartPlaylist.badge') : visibilityLabel(playlist.visibility) }}
            </span>
            <span class="meta-item">{{ t('video.count', { count: videos.length.toLocaleString(locale) }, videos.length) }}</span>
          </div>

          <p v-if="playlist.description" class="playlist-desc">{{ playlist.description }}</p>
          
          <div class="playlist-author">
            <i18n-t keypath="playlists.detail.createdBy" tag="span" scope="global"><template #name><strong>{{ playlist.owner_name }}</strong></template></i18n-t>
          </div>

          <div class="sidebar-actions">
            <button 
              v-if="videos.length" 
              class="btn-play-all" 
              @click="playAll"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
              {{ t('playlists.detail.playAll') }}
            </button>

            <button
              v-if="isOwner && playlist.rules"
              class="btn btn-secondary"
              data-testid="edit-rules"
              style="width: 100%; justify-content: center; margin-top: 8px;"
              @click="showRules = true"
            >{{ t('smartPlaylist.edit') }}</button>

            <!-- Settings Modal Trigger -->
            <button 
              v-if="isOwner" 
              class="btn btn-secondary" 
              @click="showSettingsModal = true"
              style="width: 100%; justify-content: center; margin-top: 8px;"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
              {{ t('playlists.detail.settings') }}
            </button>
          </div>
        </div>
        </div>
      </div>

      <!-- Videos List -->
      <div class="playlist-videos-section">
        <EmptyState
          v-if="!videos.length"
          :title="t('playlists.detail.noVideosTitle')"
          :description="playlist.rules ? t('smartPlaylist.nothing') : t('playlists.detail.noVideosDesc')"
          icon="video"
          :action-text="t('playlists.detail.browse')"
          @action="navigateTo('/')"
        />

        <!-- Long videos, then Shorts in their own section (never interleaved);
             each row keeps its place number in the playlist. -->
        <div v-else class="videos-list">
          <div v-if="videos.length > 1" class="playlist-toolbar"><SortSelect v-model="sort" list="playlistItems" /></div>
          <section
            v-for="group in videoGroups"
            :key="group.kind"
            class="videos-list playlist-kind-section"
            :data-testid="`playlist-${group.kind}`"
          >
          <h2 v-if="videoGroups.length > 1" class="playlist-kind-title">{{ group.title }}</h2>
          <div 
            v-for="video in group.items" 
            :key="video.id" 
            class="video-row glass-panel"
            role="link"
            tabindex="0"
            :aria-label="t('playlists.detail.play', { title: video.title })"
            @click="playVideo(video.id)"
            @keydown.enter.self.prevent="playVideo(video.id)"
            @keydown.space.self.prevent="playVideo(video.id)"
          >
            <div class="video-index">{{ placeOf(video) }}</div>
            
            <MediaFrame
              class="video-thumbnail-container"
              :kind="video.is_short ? 'short' : 'video'"
              :src="videoThumbSrc(video, 320)"
              :fallback="youtubeThumb(video.id, video.is_short ? 'short' : 'video')"
              img-class="video-thumbnail"
              :alt="t('video.thumbnail')"
            >
              <span v-if="video.is_short" class="video-short-badge" data-testid="short-badge">{{ t('video.shortBadge') }}</span>
              <span class="video-duration">{{ formatDuration(video.duration) }}</span>
            </MediaFrame>

            <div class="video-info">
              <h3 class="video-title" :title="video.original_title || undefined">{{ video.title }}</h3>
              <p class="video-channel">{{ video.channel_title }}</p>
              <span class="video-views">{{ t('video.views', { views: formatNumber(video.view_count) }) }}</span>
            </div>

            <div class="video-row-actions">
              <button 
                v-if="!playlist.rules && (isAdmin || playlist.owner_name === user?.username)" 
                class="btn-remove-video" 
                @click.stop="removeVideo(video.id)"
                :title="t('playlists.detail.remove')"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
              </button>
            </div>
          </div>
          </section>
        </div>
      </div>
    </div>

    <SmartPlaylistModal v-if="playlist?.rules" :show="showRules" kind="video" :playlist="playlist" @close="showRules = false" @saved="onRulesSaved" />

    <!-- Settings Modal -->
    <BaseModal :show="showSettingsModal" :title="t('playlists.detail.settingsTitle')" @close="showSettingsModal = false">
      <div style="padding: 4px 0;">
        <div v-if="!playlist.rules" class="form-group mb-4">
          <label style="font-size: 13px; color: var(--text-muted); margin-bottom: 8px; display: block; font-weight: 600;">{{ t('playlists.detail.privacyMode') }}</label>
          <select v-model="playlist.visibility" @change="updateVisibility" class="form-input" style="width: 100%; background: rgba(0,0,0,0.3); padding: 12px; font-size: 14px; border: 1px solid rgba(255,255,255,0.1);">
            <option value="private">{{ t('playlists.detail.visPrivate') }}</option>
            <option value="unlisted">{{ t('playlists.detail.visUnlisted') }}</option>
            <option value="public">{{ t('playlists.detail.visPublic') }}</option>
          </select>
        </div>
        
        <div v-if="!playlist.rules" class="form-group" style="margin-top: 16px;">
          <label style="font-size: 13px; color: var(--text-muted); margin-bottom: 8px; display: block; font-weight: 600;">{{ t('playlists.detail.shareLink') }}</label>
          <button class="btn btn-secondary" @click="copyShareLink" style="width: 100%; justify-content: center; gap: 8px; display: flex; align-items: center;" :disabled="playlist.visibility === 'private'">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line></svg>
            {{ t('playlists.detail.copyLink') }}
          </button>
          <p v-if="playlist.visibility === 'private'" style="font-size: 12px; color: var(--text-muted); text-align: center; margin-top: 12px;">
            {{ t('playlists.detail.privateHint') }}
          </p>
        </div>
        <div class="form-group" style="margin-top: 24px; padding-top: 16px; border-top: 1px solid rgba(255,255,255,0.1);">
          <button class="btn" style="width: 100%; display: flex; align-items: center; justify-content: center; background: rgba(239, 68, 68, 0.1); color: #ef4444; border: 1px solid rgba(239, 68, 68, 0.2);" @click="showSettingsModal = false; showDeleteModal = true">
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 8px;"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>
            {{ t('playlists.detail.deleteBtn') }}
          </button>
        </div>
      </div>
      <template #footer>
        <button class="btn btn-primary" @click="showSettingsModal = false">{{ t('common.done') }}</button>
      </template>
    </BaseModal>

    <!-- Delete Confirmation Modal -->
    <BaseModal :show="showDeleteModal" :title="t('playlists.detail.deleteBtn')" @close="showDeleteModal = false">
      <p style="color: var(--text-secondary); line-height: 1.5; margin: 0;">
        <i18n-t keypath="playlists.detail.deleteConfirm" scope="global"><template #title><strong style="color: white;">"{{ playlist.title }}"</strong></template></i18n-t>
      </p>
      <template #footer>
        <button class="btn btn-secondary" @click="showDeleteModal = false">{{ t('common.cancel') }}</button>
        <button class="btn" style="background: #ef4444; color: white;" @click="deletePlaylist">{{ t('common.delete') }}</button>
      </template>
    </BaseModal>
  </div>
</template>

<script setup lang="ts">
import { sortItems } from '#shared/mediaSorts';
import { useMediaSort } from '~/composables/useMediaSort';
import { apiErrorMessage } from '~/utils/apiError';
import { copyToClipboard } from '~/utils/clipboard';
import { confirmAction } from '~/composables/useConfirm';
import { videoThumbSrc, youtubeThumb } from '~/utils/thumb';
import { ref, computed, onMounted } from 'vue';
import { formatViewCount } from '~/utils/formatCount';
import { splitShorts } from '~/utils/videoKinds';
import { useRoute } from 'vue-router';
import { useAuth } from '~/composables/useAuth';
import { useToast } from '~/composables/useToast';
import { isUnauthorizedError } from '~/utils/sessionExpiry';

const route = useRoute();
const { t, locale } = useI18n();
const { user, isAdmin } = useAuth();
const toast = useToast();

const playlist = ref<any>(null);
useHead({ title: computed(() => playlist.value?.title || t('playlists.detail.title')) });
const videos = ref<any[]>([]);
const sort = useMediaSort(() => 'playlistItems', () => 'manual');
const sortedVideos = computed(() => sortItems(videos.value, sort.value));
const videoGroups = computed(() => {
  const { videos: long, shorts } = splitShorts(sortedVideos.value);
  return [
    { kind: 'videos', title: t('playlists.detail.kindVideos'), items: long },
    { kind: 'shorts', title: t('playlists.detail.kindShorts'), items: shorts },
  ].filter((g) => g.items.length > 0);
});
const placeOf = (video: any) => sortedVideos.value.indexOf(video) + 1;
const pending = ref(true);
const error = ref<string | null>(null);
const showSettingsModal = ref(false);
const showDeleteModal = ref(false);
const showRules = ref(false);
const onRulesSaved = () => {
  showRules.value = false;
  fetchPlaylistDetails();
};

const fetchPlaylistDetails = async () => {
  pending.value = true;
  error.value = null;
  
  const tokenQuery = route.query.token ? `?token=${route.query.token}` : '';
  try {
    const data = await $fetch<any>(`/api/playlists/personal/${route.params.id}${tokenQuery}`);
    playlist.value = data.playlist;
    videos.value = data.videos || [];
  } catch (e: any) {
    error.value = apiErrorMessage(e, t, 'playlists.detail.loadFailed');
    // A 401 is reported once by the session-expiry handler (plugins/csrf.client.ts).
    if (!isUnauthorizedError(e)) toast.error(error.value || t('playlists.detail.loadFailedToast'));
  } finally {
    pending.value = false;
  }
};

const isOwner = computed(() => {
  return playlist.value && user.value && playlist.value.owner_name === user.value.username;
});

const updateVisibility = async () => {
  try {
    await $fetch(`/api/playlists/personal/${route.params.id}`, {
      method: 'PUT',
      body: { visibility: playlist.value.visibility }
    });
    toast.success(t('playlists.detail.visUpdated'));
  } catch (e: any) {
    toast.error(t('playlists.detail.visFailed'));
  }
};

const removeVideo = async (videoId: string) => {
  if (!(await confirmAction({ title: t('playlists.detail.removeTitle'), message: t('playlists.detail.removeMessage'), confirmLabel: t('common.remove') }))) {
    return;
  }
  
  try {
    await $fetch(`/api/playlists/personal/${route.params.id}/videos`, {
      method: 'POST',
      body: { action: 'remove', videoId }
    });
    toast.success(t('playlists.detail.removed'));
    await fetchPlaylistDetails();
  } catch (e: any) {
    toast.error(e.message || t('playlists.detail.removeFailed'));
  }
};

const deletePlaylist = async () => {
  try {
    await $fetch(`/api/playlists/personal/${route.params.id}`, { method: 'DELETE' });
    toast.success(t('playlists.detail.deleted'));
    navigateTo('/playlists');
  } catch (e: any) {
    toast.error(e.message || t('playlists.detail.deleteFailed'));
  }
};

const playVideo = (videoId: string) => {
  const tokenQuery = route.query.token ? `&token=${route.query.token}` : '';
  navigateTo(`/watch/${videoId}?playlistId=${playlist.value.id}${tokenQuery}${sort.value === 'manual' ? '' : `&sort=${sort.value}`}`);
};

const playAll = () => {
  if (videos.value.length) {
    playVideo(sortedVideos.value[0]!.id);
  }
};

const copyShareLink = () => {
  let shareUrl = `${window.location.origin}/playlists/${playlist.value.id}`;
  if (playlist.value.visibility !== 'public' && playlist.value.share_token) {
    shareUrl += `?token=${playlist.value.share_token}`;
  }
  
  copyToClipboard(shareUrl).then((result) => {
    if (result === 'copied') toast.success(t('common.shareLinkCopied'));
  });
};

const formatDuration = (seconds?: number) => {
  if (!seconds) return '0:00';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hrs > 0) {
    return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins}:${secs.toString().padStart(2, '0')}`;
};

const visibilityLabel = (v: string) => t(`home.visibility.${['private', 'public', 'unlisted'].includes(v) ? v : 'playlist'}`);

// English keeps its "1.5K" spelling; other languages get Intl's compact notation.
const formatNumber = (num?: number) => {
  if (!num) return '0';
  if (!locale.value.startsWith('en')) return formatViewCount(num, locale.value);
  if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}K`;
  return String(num);
};

onMounted(() => {
  fetchPlaylistDetails();
});
</script>

<style scoped>
.playlist-toolbar {
  display: flex;
  justify-content: flex-end;
}
.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  width: 100vw;
  height: 100vh;
  background: rgba(0, 0, 0, 0.7);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
  animation: fadeIn 0.2s ease-out;
}

.modal-card {
  width: 90%;
  max-width: 500px;
  background: #0b0b0d; /* slightly dark background */
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 12px;
  overflow: hidden;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
  transform: scale(1);
  animation: modalPop 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275);
}

@keyframes modalPop {
  0% { transform: scale(0.95); opacity: 0; }
  100% { transform: scale(1); opacity: 1; }
}

.modal-header {
  padding: 16px 20px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.modal-header h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.close-modal-btn {
  background: none;
  border: none;
  color: var(--text-secondary);
  font-size: 24px;
  line-height: 1;
  cursor: pointer;
  transition: color 0.2s;
}

.close-modal-btn:hover {
  color: white;
}

.modal-footer {
  padding: 16px 20px;
  border-top: 1px solid rgba(255, 255, 255, 0.1);
  display: flex;
  justify-content: flex-end;
}



.playlist-detail-container {
  max-width: 1200px;
  margin: 0 auto;
  animation: fadeIn 0.3s ease-out;
}

.loading-state, .error-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 80px 0;
  gap: 16px;
  color: var(--text-secondary);
}

.spinner {
  width: 40px;
  height: 40px;
  border: 3px solid rgba(255, 255, 255, 0.1);
  border-radius: 50%;
  border-top-color: var(--accent-primary);
  animation: spin 1s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.playlist-grid-layout {
  display: grid;
  /* minmax(0, 1fr): a long unbroken word must not widen the track. */
  grid-template-columns: 320px minmax(0, 1fr);
  gap: 30px;
}

.playlist-grid-layout > * {
  min-width: 0;
}

@media (max-width: 768px) {
  .playlist-grid-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}

.playlist-sidebar-info {
  background: rgba(255, 255, 255, 0.03);
  border-radius: var(--border-radius-lg);
  padding: 24px;
  height: fit-content;
  display: flex;
  flex-direction: column;
  gap: 20px;
  position: sticky;
  top: 100px;
}

/* With a video: a 16:9 media frame (main.css). Without: the same box, empty. */
.sidebar-cover {
  border-radius: var(--border-radius-md);
  border: 1px solid rgba(255, 255, 255, 0.05);
}

.sidebar-cover--empty {
  aspect-ratio: 16 / 9;
  background: linear-gradient(135deg, rgba(255, 255, 255, 0.138) 0%, rgba(255, 255, 255, 0.138) 100%);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-secondary);
  overflow: hidden;
}

.sidebar-details {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.playlist-title {
  overflow-wrap: anywhere;
  font-size: 22px;
  font-weight: 800;
  color: white;
  margin: 0;
  line-height: 1.2;
}

.playlist-meta-tags {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.meta-item {
  color: var(--text-secondary);
}

.playlist-desc {
  overflow-wrap: anywhere;
  font-size: 13.5px;
  color: var(--text-secondary);
  line-height: 1.5;
  white-space: pre-wrap;
}

.playlist-author {
  font-size: 13px;
  color: var(--text-secondary);
  border-top: 1px solid rgba(255, 255, 255, 0.05);
  padding-top: 16px;
}

.sidebar-actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 8px;
}

.btn-play-all {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background: white;
  color: black;
  border: none;
  padding: 12px;
  border-radius: 40px;
  font-weight: 700;
  cursor: pointer;
  transition: all 0.2s;
}

.btn-play-all:hover {
  transform: scale(1.02);
  background: rgba(255, 255, 255, 0.9);
}

.btn-share {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background: rgba(255, 255, 255, 0.05);
  color: white;
  border: 1px solid rgba(255, 255, 255, 0.1);
  padding: 11px;
  border-radius: 40px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.2s;
}

.btn-share:hover {
  background: rgba(255, 255, 255, 0.1);
}

.visibility-tag {
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  padding: 2px 6px;
  border-radius: 4px;
}

.visibility-tag.public {
  background: rgba(16, 185, 129, 0.15);
  color: #10b981;
}

.visibility-tag.unlisted {
  background: rgba(245, 158, 11, 0.15);
  color: #f59e0b;
}

.visibility-tag.private {
  background: rgba(239, 68, 68, 0.15);
  color: #ef4444;
}

.playlist-videos-section {
  display: flex;
  flex-direction: column;
}



.videos-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.videos-list:has(> .playlist-kind-section) {
  gap: 28px;
}

.playlist-kind-title {
  font-size: 16px;
  font-weight: 700;
  color: white;
  margin: 0;
}

.video-row {
  display: flex;
  align-items: center;
  padding: 12px 16px;
  border-radius: var(--border-radius-md);
  cursor: pointer;
  transition: box-shadow var(--duration-base) var(--ease-standard), background-color var(--duration-base) var(--ease-standard);
  gap: 16px;
}

.video-row:hover {
  background: rgba(255, 255, 255, 0.05);
  box-shadow: none;
}

.video-index {
  width: 24px;
  color: var(--text-secondary);
  font-weight: 600;
  text-align: center;
  font-size: 14px;
}

/* Ratio and cropping come from .media-frame (main.css). */
.video-thumbnail-container {
  width: 120px;
  border-radius: 6px;
  flex-shrink: 0;
}

.video-thumbnail-container.media-frame--short {
  width: 54px;
}

.video-short-badge {
  position: absolute;
  top: 3px;
  left: 3px;
  background: #ffc247;
  color: white;
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.05em;
  padding: 1px 4px;
  border-radius: 3px;
  z-index: 2;
}

.video-thumbnail-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  color: var(--text-secondary);
}

.video-duration {
  position: absolute;
  bottom: 4px;
  right: 4px;
  background: rgba(0, 0, 0, 0.8);
  color: white;
  font-size: 12px;
  padding: 2px 4px;
  border-radius: 4px;
  font-weight: 600;
}

.video-info {
  flex: 1;
  min-width: 0;
}

.video-title {
  font-size: 14px;
  font-weight: 600;
  color: white;
  margin: 0 0 4px 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.video-channel {
  font-size: 12px;
  color: var(--text-secondary);
  margin: 0 0 2px 0;
}

.video-views {
  font-size: 12px;
  color: var(--text-secondary);
}

.btn-remove-video {
  background: none;
  border: none;
  color: var(--text-secondary);
  cursor: pointer;
  transition: color 0.2s;
  padding: 6px;
  border-radius: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.btn-remove-video:hover {
  color: #ef4444;
  background: rgba(239, 68, 68, 0.1);
}



.mt-4 {
  margin-top: 16px;
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}
</style>
