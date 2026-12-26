<template>
  <div class="security-log-panel" data-testid="security-log-panel">
    <div class="security-log-head">
      <p class="section-desc security-log-intro">{{ t('admin.failedSignInsSignInsFrom') }}</p>
      <button type="button" class="btn btn-secondary-dark btn-icon-sm" :disabled="loading" data-testid="security-log-refresh" @click="load">
        {{ loading ? t('admin.loading') : t('admin.refresh') }}
      </button>
    </div>
    <p v-if="errorMessage" class="settings-error-msg" data-testid="security-log-error">{{ errorMessage }}</p>
    <p v-else-if="loaded && events.length === 0" class="section-desc" data-testid="security-log-empty">{{ t('admin.noSecurityEventsRecordedYet') }}</p>
    <div v-else-if="events.length > 0" class="security-log-scroll">
      <table class="security-log-table">
        <thead>
          <tr>
            <th scope="col">{{ t('admin.when') }}</th>
            <th scope="col">{{ t('admin.event') }}</th>
            <th scope="col">{{ t('admin.user') }}</th>
            <th scope="col">{{ t('admin.address') }}</th>
            <th scope="col">{{ t('admin.details') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="e in events" :key="e.id" data-testid="security-log-row" :class="{ 'is-failure': e.type === 'login_failed' }">
            <td class="nowrap">{{ formatTime(e.createdAt) }}</td>
            <td class="nowrap">{{ typeLabel(e.type) }}</td>
            <td>{{ e.username || '—' }}</td>
            <td class="nowrap mono">{{ e.ip || '—' }}</td>
            <td>{{ describe(e) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue';

const { t } = useI18n();
// Compact view of GET /api/admin/security-events (server/utils/securityLog.ts).
interface SecurityEvent {
  id: number;
  createdAt: number;
  type: string;
  ip: string | null;
  userId: string | null;
  username: string | null;
  details: Record<string, unknown>;
}

const LIMIT = 100;
const events = ref<SecurityEvent[]>([]);
const loading = ref(false);
const loaded = ref(false);
const errorMessage = ref('');

const TYPE_LABELS: Record<string, string> = {
  login_failed: t('admin.failedLogin'),
  login_new_ip: t('admin.loginFromANewAddress'),
  password_changed: t('admin.passwordChanged'),
  password_reset: t('admin.passwordReset2'),
  totp_enabled: t('admin.twoFactorTurnedOn'),
  totp_disabled: t('admin.twoFactorTurnedOff'),
  totp_codes_regenerated: t('admin.recoveryCodesRegenerated'),
  totp_reset: t('admin.twoFactorReset'),
  token_created: t('admin.apiTokenCreated'),
  token_revoked: t('admin.apiTokenRevoked'),
  device_connected: t('admin.phoneConnected'),
  device_removed: t('admin.phoneDisconnected'),
  tv_link_approved: t('admin.tvConnected'),
  tv_link_refused: t('admin.tvConnectionRefused'),
  user_created: t('admin.userCreated'),
  user_deleted: t('admin.userDeleted2'),
  user_role_changed: t('admin.roleChanged'),
  library_wipe_started: t('admin.libraryWipeStarted'),
  library_tidy_started: t('admin.libraryTidyStarted'),
  backup_downloaded: t('admin.databaseBackupDownloaded'),
  backup_restore_prepared: t('admin.databaseRestorePrepared'),
};

function typeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type;
}

function describe(e: SecurityEvent): string {
  const d = e.details || {};
  const parts: string[] = [];
  if (typeof d.reason === 'string') parts.push(d.reason.replace(/_/g, ' '));
  if (typeof d.targetName === 'string') parts.push(`user ${d.targetName}`);
  else if (typeof d.targetId === 'string' && d.targetId !== e.userId) parts.push(t('admin.userId', { targetId: d.targetId }));
  if (typeof d.from === 'string' && typeof d.to === 'string') parts.push(`${d.from} → ${d.to}`);
  if (typeof d.role === 'string') parts.push(d.role);
  if (typeof d.tokenLabel === 'string') parts.push(`"${d.tokenLabel}"`);
  if (typeof d.deviceName === 'string') parts.push(`"${d.deviceName}"`);
  if (d.scope === 'read' || d.scope === 'full') parts.push(d.scope === 'read' ? 'read-only' : t('admin.fullAccess'));
  if (d.by === 'admin') parts.push(t('admin.byAnAdmin'));
  return parts.join(', ') || '—';
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

async function load() {
  if (loading.value) return;
  loading.value = true;
  try {
    const data = await $fetch<{ events: SecurityEvent[] }>('/api/admin/security-events', { query: { limit: LIMIT } });
    events.value = Array.isArray(data?.events) ? data.events : [];
    errorMessage.value = '';
    loaded.value = true;
  } catch {
    errorMessage.value = t('admin.couldNotReadTheSecurityLog');
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<style scoped>
.security-log-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 10px;
}

.security-log-intro {
  flex: 1 1 240px;
  margin: 0;
}

.security-log-scroll {
  margin-top: 12px;
  max-height: 360px;
  overflow: auto;
  border: 1px solid var(--glass-border);
  border-radius: 8px;
}

.security-log-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}

.security-log-table th,
.security-log-table td {
  padding: 6px 10px;
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid var(--glass-border);
}

.security-log-table th {
  position: sticky;
  top: 0;
  background: var(--bg-elevated-2);
  color: var(--text-secondary);
  font-weight: 600;
}

.security-log-table tr.is-failure td:nth-child(2) {
  color: #f87171;
}

.nowrap {
  white-space: nowrap;
}

.mono {
  font-family: monospace;
}
</style>
