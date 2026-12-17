<template>
  <BaseModal :show="show" :title="playlist ? t('smartPlaylist.edit') : t('smartPlaylist.new')" @close="emit('close')">
    <form :id="formId" class="smart-form" data-testid="smart-form" @submit.prevent="save">
      <p class="smart-hint">{{ t('smartPlaylist.intro') }}</p>

      <label class="smart-field" :for="`${formId}-title`"><span>{{ t('playlists.fieldTitle') }}</span>
        <input :id="`${formId}-title`" v-model="title" type="text" class="form-input" maxlength="100" required />
      </label>

      <template v-if="kind === 'video'">
        <div class="smart-field"><label :for="`${formId}-channels`">{{ t('smartPlaylist.channels') }}</label>
          <ChipPicker :id="`${formId}-channels`" v-model="rules.channels" :options="sources" :placeholder="t('smartPlaylist.anyChannel')" />
        </div>
        <div class="smart-field"><label :for="`${formId}-categories`">{{ t('smartPlaylist.categories') }}</label>
          <ChipPicker :id="`${formId}-categories`" v-model="rules.categories" :options="labels" :placeholder="t('smartPlaylist.anyCategory')" />
        </div>
        <label class="smart-check"><input v-model="rules.followedOnly" type="checkbox" /> {{ t('smartPlaylist.followedOnly') }}</label>
        <label class="smart-field"><span>{{ t('smartPlaylist.words') }}</span>
          <input v-model="rules.words" type="text" class="form-input" maxlength="100" />
        </label>
        <div class="smart-row">
          <label class="smart-field"><span>{{ t('smartPlaylist.watched') }}</span>
            <select v-model="rules.watched" class="form-input" data-testid="smart-watched">
              <option v-for="v in VIDEO_WATCHED" :key="v" :value="v">{{ t(`smartPlaylist.watchedOption.${v}`) }}</option>
            </select>
          </label>
          <label class="smart-field"><span>{{ t('smartPlaylist.kind') }}</span>
            <select v-model="rules.kind" class="form-input">
              <option v-for="v in VIDEO_KINDS" :key="v" :value="v">{{ t(`smartPlaylist.kindOption.${v}`) }}</option>
            </select>
          </label>
        </div>
      </template>

      <template v-else>
        <div class="smart-field"><label :for="`${formId}-artists`">{{ t('smartPlaylist.artists') }}</label>
          <ChipPicker :id="`${formId}-artists`" v-model="rules.artists" :options="sources" :placeholder="t('smartPlaylist.anyArtist')" />
        </div>
        <div class="smart-field"><label :for="`${formId}-genres`">{{ t('smartPlaylist.genres') }}</label>
          <ChipPicker :id="`${formId}-genres`" v-model="rules.genres" :options="labels" :placeholder="t('smartPlaylist.anyGenre')" />
        </div>
        <label class="smart-check"><input v-model="rules.likedOnly" type="checkbox" data-testid="smart-liked" /> {{ t('smartPlaylist.likedOnly') }}</label>
        <label class="smart-field"><span>{{ t('smartPlaylist.played') }}</span>
          <select v-model="rules.played" class="form-input">
            <option v-for="v in MUSIC_PLAYED" :key="v" :value="v">{{ t(`smartPlaylist.playedOption.${v}`, { days: NOT_LATELY_DAYS }) }}</option>
          </select>
        </label>
      </template>

      <div class="smart-row">
        <label class="smart-field"><span>{{ t('smartPlaylist.minMinutes') }}</span>
          <input v-model="rules.minMinutes" type="number" min="0" max="1440" class="form-input" />
        </label>
        <label class="smart-field"><span>{{ t('smartPlaylist.maxMinutes') }}</span>
          <input v-model="rules.maxMinutes" type="number" min="1" max="1440" class="form-input" data-testid="smart-max" />
        </label>
        <label class="smart-field"><span>{{ kind === 'video' ? t('smartPlaylist.publishedWithin') : t('smartPlaylist.addedWithin') }}</span>
          <input v-model="rules.withinDays" type="number" min="1" max="3650" class="form-input" />
        </label>
      </div>

      <div class="smart-row">
        <label class="smart-field"><span>{{ t('smartPlaylist.sort') }}</span>
          <select v-model="rules.sort" class="form-input">
            <option v-for="v in kind === 'video' ? VIDEO_SORTS : MUSIC_SORTS" :key="v" :value="v">{{ t(`smartPlaylist.sortOption.${v}`) }}</option>
          </select>
        </label>
        <label class="smart-field"><span>{{ t('smartPlaylist.limit') }}</span>
          <select v-model.number="rules.limit" class="form-input">
            <option v-for="n in limits" :key="n" :value="n">{{ n }}</option>
          </select>
        </label>
      </div>
    </form>
    <template #footer>
      <span class="smart-count" role="status" data-testid="smart-count">{{ count === null ? '' : kind === 'video' ? t('video.count', { count }, count) : t('music.songCount', { count }, count) }}</span>
      <button type="button" class="btn btn-secondary" @click="emit('close')">{{ t('common.cancel') }}</button>
      <button type="submit" :form="formId" class="btn btn-primary" :disabled="saving || !title.trim()">{{ playlist ? t('common.save') : t('common.create') }}</button>
    </template>
  </BaseModal>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import {
  DEFAULT_MUSIC_RULES, DEFAULT_VIDEO_RULES, MUSIC_PLAYED, MUSIC_SORTS, NOT_LATELY_DAYS, SMART_LIMITS, VIDEO_KINDS, VIDEO_SORTS, VIDEO_WATCHED,
} from '#shared/smartPlaylists';
import { apiErrorMessage } from '~/utils/apiError';
import { categoryLabel } from '~/utils/categoryLabel';
import { useToast } from '~/composables/useToast';

const props = defineProps<{
  show: boolean;
  kind: 'video' | 'music';
  /** The playlist to change; none to make a new one. */
  playlist?: { id: string; title: string; rules: any } | null;
}>();
const emit = defineEmits<{ close: []; saved: [] }>();

const { t } = useI18n();
const toast = useToast();
const formId = `smart-${props.kind}`;
const base = props.kind === 'video' ? '/api/playlists' : '/api/music/user-playlists';
const saved = props.kind === 'video' ? '/api/playlists/personal' : base;

const title = ref('');
const rules = ref<any>({});
const sources = ref<{ value: string; label: string }[]>([]);
const labels = ref<{ value: string; label: string }[]>([]);
const count = ref<number | null>(null);
const saving = ref(false);
const limits = computed(() => [...new Set([...SMART_LIMITS, Number(rules.value.limit) || 100])].sort((a, b) => a - b));

// An emptied number field gives ''.
const number = (v: unknown) => (v === '' || v === null || v === undefined ? null : Number(v));
const body = () => ({
  ...rules.value, minMinutes: number(rules.value.minMinutes), maxMinutes: number(rules.value.maxMinutes), withinDays: number(rules.value.withinDays),
});

async function loadChoices() {
  const get = <T>(url: string): Promise<T | null> => $fetch<T>(url).then((data) => data as T).catch(() => null);
  if (props.kind === 'video') {
    const [channels, categories] = await Promise.all([get<any>('/api/channels'), get<any>('/api/channels/categories')]);
    sources.value = (channels?.channels ?? []).map((c: any) => ({ value: c.id, label: c.title }));
    labels.value = (categories?.categories ?? []).map((c: any) => ({ value: c.name, label: categoryLabel(c.name, t) }));
  } else {
    const [artists, genres] = await Promise.all([get<any>('/api/music/artists'), get<any>('/api/music/genres')]);
    sources.value = (artists?.artists ?? []).map((a: any) => ({ value: a.id, label: a.name }));
    labels.value = (genres?.genres ?? []).map((g: any) => ({ value: g.genre, label: g.genre }));
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
let asked = 0;
async function preview() {
  const mine = ++asked;
  const answer = await $fetch<{ count: number }>(`${base}/smart-preview`, { method: 'POST', body: { rules: body() } }).catch(() => null);
  if (mine === asked) count.value = answer?.count ?? null;
}

watch(() => props.show, (show) => {
  if (!show) return;
  title.value = props.playlist?.title ?? '';
  rules.value = JSON.parse(JSON.stringify({ ...(props.kind === 'video' ? DEFAULT_VIDEO_RULES : DEFAULT_MUSIC_RULES), ...props.playlist?.rules }));
  count.value = null;
  if (sources.value.length === 0) loadChoices();
}, { immediate: true });
watch(rules, () => {
  if (!props.show) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(preview, 300);
}, { deep: true, immediate: true });
onBeforeUnmount(() => { if (timer) clearTimeout(timer); });

async function save() {
  if (saving.value || !title.value.trim()) return;
  saving.value = true;
  try {
    await $fetch(props.playlist ? `${saved}/${encodeURIComponent(props.playlist.id)}` : saved, {
      method: props.playlist ? 'PUT' : 'POST', body: { title: title.value.trim(), rules: body() },
    });
    emit('saved');
  } catch (err) {
    toast.error(apiErrorMessage(err, t, 'smartPlaylist.saveFailed'));
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.smart-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.smart-hint {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.smart-field {
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: 6px;
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
}

.smart-field .form-input {
  width: 100%;
  font-weight: 400;
}

.smart-check {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
}

.smart-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 12px;
}

.smart-count {
  margin-right: auto;
  align-self: center;
  font-size: 13px;
  color: var(--text-secondary);
}
</style>
