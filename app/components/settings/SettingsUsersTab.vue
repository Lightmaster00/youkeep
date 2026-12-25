<template>
  <div class="tab-pane">
    <div class="users-dashboard-layout">
      <!-- Left Side: User profile config (40% width) -->
      <div class="user-config-col">
        <div class="user-form-panel glass-panel">
          <div class="section-title-row">
            <div class="icon-orb bg-purple">
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><polyline points="16 11 18 13 22 9"></polyline></svg>
            </div>
            <div>
              <h3>{{ editingUserId ? t('admin.editUser') : t('admin.addAUser') }}</h3>
              <p class="section-desc" data-testid="user-form-desc">{{ editingUserId
                ? t('admin.changeThisPersonSRolePassword')
                : t('admin.createAccountsChooseEachPersonS') }}</p>
            </div>
          </div>

          <form @submit.prevent="handleSaveUser" class="user-form mt-4">
            <div class="form-group">
              <label class="form-label" for="u_username">{{ t('admin.username') }}</label>
              <input
                type="text"
                id="u_username"
                v-model="userForm.username"
                class="form-input"
                :placeholder="t('admin.eGPaul')"
                required
                :disabled="!!editingUserId"
              />
            </div>

            <div v-if="!editingSelf" class="form-group">
              <label class="form-label" for="u_password">
                {{ editingUserId ? t('admin.newPasswordLeaveEmptyToKeep') : t('admin.passwordLeaveEmptyToGenerateOne') }}
              </label>
              <input
                type="password"
                id="u_password"
                v-model="userForm.password"
                class="form-input"
                :placeholder="t('admin.optional')"
              />
            </div>

            <div class="form-group">
              <label class="form-label">{{ t('admin.role') }}</label>
              <div class="role-selector-premium">
                <label class="role-card" :class="{ active: userForm.role === 'user' }">
                  <input type="radio" v-model="userForm.role" value="user" style="display: none;" />
                  <div class="role-card-inner">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path><circle cx="12" cy="7" r="4"></circle></svg>
                    <span>{{ t('admin.user') }}</span>
                  </div>
                </label>
                <label class="role-card" :class="{ active: userForm.role === 'child' }">
                  <input type="radio" v-model="userForm.role" value="child" style="display: none;" data-testid="role-child" />
                  <div class="role-card-inner">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0"></path><line x1="9" y1="9.5" x2="9.01" y2="9.5"></line><line x1="15" y1="9.5" x2="15.01" y2="9.5"></line></svg>
                    <span>{{ t('admin.child') }}</span>
                  </div>
                </label>
                <label class="role-card" :class="{ active: userForm.role === 'admin' }">
                  <input type="radio" v-model="userForm.role" value="admin" style="display: none;" />
                  <div class="role-card-inner">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"></path></svg>
                    <span>{{ t('admin.admin') }}</span>
                  </div>
                </label>
              </div>
            </div>

            <!-- Access checklist for user role -->
            <div v-if="userForm.role === 'user'" class="permissions-section-premium mt-3">
              <h4>{{ t('admin.channelAccess') }}</h4>

              <div class="form-group mt-2">
                <label class="checkbox-container">
                  <input type="checkbox" v-model="fullChannelAccess" />
                  <span class="checkmark"></span>
                  {{ t('admin.canSeeEveryChannel') }}
                </label>
              </div>

              <!-- Channels list (only if NOT full access) -->
              <div v-if="!fullChannelAccess" class="perm-col mt-2">
                <span class="perm-label">{{ t('admin.channelsThisUserCanAccess') }}</span>
                <span class="section-desc">{{ t('admin.grantsAccessToPrivateAndUltra') }}</span>
                <div class="checklist-container-premium mt-2">
                  <label v-for="ch in channels" :key="ch.id" class="check-item-premium">
                    <input type="checkbox" v-model="userForm.channelAccess" :value="ch.id" />
                    <span class="checkmark-mini"></span>
                    <span>{{ ch.title }}</span>
                  </label>
                </div>
              </div>
            </div>

            <div v-if="userForm.role === 'child'" class="permissions-section-premium mt-3" data-testid="child-form">
              <h4>{{ t('admin.whatThisChildCanSee') }}</h4>
              <div class="perm-col mt-2">
                <span class="perm-label">{{ t('admin.channels') }}</span>
                <span class="section-desc">{{ t('admin.onlyTheOnesTickedHerePublic') }}</span>
                <div class="checklist-container-premium mt-2">
                  <label v-for="ch in channels" :key="ch.id" class="check-item-premium">
                    <input type="checkbox" v-model="userForm.channelAccess" :value="ch.id" />
                    <span class="checkmark-mini"></span>
                    <span>{{ ch.title }}</span>
                  </label>
                </div>
              </div>
              <label class="child-check"><input v-model="childForm.music" type="checkbox" /> {{ t('admin.musicEveryArtistThatIsNot') }}</label>
              <label class="child-check"><input v-model="childForm.podcasts" type="checkbox" /> {{ t('admin.podcastsEveryShowThatIsNot') }}</label>

              <h4 style="margin-top: 20px;">{{ t('admin.screenTime') }}</h4>
              <label class="child-field"><span class="form-label">{{ t('admin.minutesADayEmptyNoLimit') }}</span>
                <input v-model="childForm.dailyMinutes" type="number" min="0" max="1440" class="form-input" data-testid="child-minutes" />
              </label>
              <div class="child-hours">
                <label class="child-field"><span class="form-label">{{ t('admin.from') }}</span><input v-model="childForm.from" type="time" class="form-input" data-testid="child-from" /></label>
                <label class="child-field"><span class="form-label">{{ t('admin.to') }}</span><input v-model="childForm.to" type="time" class="form-input" data-testid="child-to" /></label>
              </div>
              <span class="section-desc">{{ t('admin.playbackStopsOutsideTheseHoursServer') }}</span>
              <p v-if="!requireLogin" class="child-warning" data-testid="child-login-warning">{{ t('admin.visitorsCanOpenPublicChannelsWithout') }}</p>
            </div>

             <div v-if="generatedPassword" class="credentials-alert-box mt-3">
              <strong class="alert-title">{{ t('admin.accountSaved') }}</strong>
              <div class="credentials-display mt-2">
                <div>{{ t('admin.username2') }} <code>{{ oldUsername || userForm.username }}</code></div>
                <div class="mt-1">{{ t('admin.temporaryPassword') }} <code class="pass-code">{{ generatedPassword }}</code></div>
              </div>

              <div class="mt-3">
                <button type="button" @click="copyCredentials" class="btn btn-secondary-dark btn-xs">
                  <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="mr-2"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path><rect x="8" y="2" width="8" height="4" rx="1" ry="1"></rect></svg>
                  {{ t('admin.copyCredentials') }}
                </button>
              </div>
            </div>

            <div v-if="userFormMessage" class="settings-form-msg mt-3" :class="userFormSuccess ? 'settings-success-msg' : 'settings-error-msg'">
              {{ userFormMessage }}
            </div>

            <div class="form-actions user-form-actions mt-3">
              <button type="submit" class="btn btn-primary">
                {{ editingUserId ? t('admin.saveChanges') : t('admin.createUser') }}
              </button>
              <button v-if="editingUserId" type="button" @click="cancelEditUser" class="btn btn-secondary-dark">
                {{ t('admin.cancel') }}
              </button>
            </div>
          </form>
        </div>
      </div>

      <!-- Right Side: Accounts List (60% width) -->
      <div class="users-list-col">
        <div class="users-list-panel glass-panel">
          <div class="col-header-row">
            <div class="flex-align-center gap-10">
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color: var(--accent-primary);"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>
              <h3 style="margin: 0; font-size: 15px; font-weight: 700; color: white;">{{ t('admin.users') }}</h3>
            </div>
          </div>

          <div v-if="usersPending" class="users-loading-state mt-4">
            <div class="spinner"></div>
          </div>
          <div v-else-if="users.length === 0" class="users-empty-state mt-4">
            {{ t('admin.noRegisteredProfilesAddAProfile') }}
          </div>
          <div v-else class="users-list-grid mt-3">
            <div v-for="u in users" :key="u.id" class="user-card-premium">
              <div class="user-card-header">
                <div class="user-avatar-circle">
                  {{ u.username.slice(0, 2).toUpperCase() }}
                </div>
                <div class="user-headline-col">
                  <h4>{{ u.username }}</h4>
                  <UiBadge :tone="u.role === 'admin' ? 'completed' : 'neutral'">
                    {{ u.role === 'admin' ? t('admin.admin') : u.child ? t('admin.child') : t('admin.user') }}
                  </UiBadge>
                </div>
              </div>

              <div class="user-card-meta mt-2">
                <span class="user-date">{{ t('admin.registered', { created_at: formatDate(u.created_at) }) }}</span>
                <span class="user-scope" v-if="u.child" data-testid="child-summary">{{ childSummary(u) }}</span>
                <span class="user-scope" v-else-if="u.role === 'user'">
                  {{ u.channelAccess?.length ? t('admin.ultraPrivateAccessChannelS', { length: u.channelAccess.length }) : t('admin.noUltraPrivateAccess') }}
                </span>
              </div>

              <div class="user-card-action-bar border-t mt-3 pt-2">
                <button
                  v-if="u.id !== currentUser?.id"
                  @click="handleResetPassword(u.id, u.username)"
                  class="btn-action-premium-icon"
                  :title="t('admin.resetPassword')"
                  data-testid="user-reset-password"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
                  <span>{{ t('admin.resetPassword') }}</span>
                </button>
                <button
                  v-if="u.totpEnabled && u.id !== currentUser?.id"
                  @click="handleResetTotp(u.id, u.username)"
                  class="btn-action-premium-icon"
                  :title="t('admin.resetTwoFactorAuthentication')"
                  data-testid="user-reset-totp"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
                  <span>{{ t('admin.reset2fa') }}</span>
                </button>
                <button @click="loadUserForEdit(u)" class="btn-action-premium-icon" :title="t('admin.editProfile')">
                  <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                  <span>{{ t('admin.edit') }}</span>
                </button>
                <button
                  @click="handleDeleteUser(u.id, u.username)"
                  class="btn-action-premium-icon danger-icon"
                  :title="deleteBlockedReason(u) || t('admin.deleteUser2')"
                  data-testid="user-delete"
                  :disabled="!!deleteBlockedReason(u)"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                  <span>{{ t('admin.delete') }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { copyToClipboard } from '~/utils/clipboard';
import { confirmAction } from '~/composables/useConfirm';
import { ref, reactive, computed } from 'vue';
import { useAuth } from '~/composables/useAuth';
import { useAdminChannels } from '~/composables/useAdminChannels';
import { useToast } from '~/composables/useToast';
import { passwordProblem } from '~/utils/passwordRules';

const { t } = useI18n();
const toast = useToast();
const { user: currentUser } = useAuth();
const { channels } = await useAdminChannels();

const { data: usersData, pending: usersPending, refresh: refreshUsers } = await useFetch<{ users: any[] }>('/api/admin/users');
const users = computed(() => usersData.value?.users || []);
const adminCount = computed(() => users.value.filter((u: any) => u.role === 'admin').length);

// Mirrors the server rules (409 otherwise): you cannot delete yourself, and
// the last admin cannot be deleted.
const deleteBlockedReason = (u: any): string => {
  if (u.id === currentUser.value?.id) return t('admin.youCannotDeleteYourOwnAccount');
  if (u.role === 'admin' && adminCount.value <= 1) return t('admin.theLastAdminCannotBeDeleted');
  return '';
};

const generatedPassword = ref('');
const editingUserId = ref<string | null>(null);
// Your own password is changed from the account page (it needs the current one).
const editingSelf = computed(() => !!editingUserId.value && editingUserId.value === currentUser.value?.id);
const fullChannelAccess = ref(true);

const userForm = reactive({
  username: '',
  password: '',
  role: 'user' as 'user' | 'admin' | 'child',
  channelAccess: [] as string[]
});
const emptyChild = () => ({ music: false, podcasts: false, dailyMinutes: '' as number | string, from: '', to: '' });
const childForm = reactive(emptyChild());
const requireLogin = ref(true);
$fetch<{ enabled: boolean }>('/api/admin/settings/require-login').then((data) => { requireLogin.value = data?.enabled !== false; }).catch(() => {});

const toClock = (m: number | null) => (m === null ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
const toMinutes = (clock: string) => {
  const [h, m] = clock.split(':').map(Number);
  return clock ? h! * 60 + m! : null;
};
const childSummary = (u: any): string => {
  const used = Math.floor((u.usedSecondsToday || 0) / 60);
  const limit = u.child.dailyMinutes === null ? '' : ` of ${u.child.dailyMinutes}`;
  const hours = u.child.from === null ? '' : `, ${toClock(u.child.from)} to ${toClock(u.child.to)}`;
  return `${u.channelAccess?.length || 0} channel(s)${hours}. Today: ${used}${limit} min`;
};

const userFormMessage = ref('');
const userFormSuccess = ref(false);
const oldUsername = ref('');

const copyCredentials = () => {
  const text = `YouKeep Credentials:\nUsername: ${oldUsername.value || userForm.username}\nTemporary password: ${generatedPassword.value}`;
  copyToClipboard(text, t('admin.copyTheSignInDetails')).then((result) => {
    if (result === 'copied') toast.success(t('admin.signInDetailsCopied'));
  });
};

const loadUserForEdit = (user: any) => {
  generatedPassword.value = '';
  oldUsername.value = '';
  editingUserId.value = user.id;
  userForm.username = user.username;
  userForm.password = '';
  userForm.role = user.child ? 'child' : user.role;
  Object.assign(childForm, emptyChild(), user.child ? {
    music: user.child.music, podcasts: user.child.podcasts, dailyMinutes: user.child.dailyMinutes ?? '', from: toClock(user.child.from), to: toClock(user.child.to),
  } : {});
  userForm.channelAccess = [...(user.channelAccess || [])];

  // Set toggle if user channel access matches all available channels
  const allIds = channels.value.map((c: any) => c.id);
  fullChannelAccess.value = allIds.length > 0 && allIds.every((id: string) => userForm.channelAccess.includes(id));

  userFormMessage.value = '';
};

const cancelEditUser = () => {
  editingUserId.value = null;
  userForm.username = '';
  userForm.password = '';
  userForm.role = 'user';
  userForm.channelAccess = [];
  Object.assign(childForm, emptyChild());
  fullChannelAccess.value = true;
  userFormMessage.value = '';
};

const handleSaveUser = async () => {
  userFormMessage.value = '';
  if (userForm.password && !editingSelf.value) {
    const problem = passwordProblem(userForm.password);
    if (problem) {
      userFormSuccess.value = false;
      userFormMessage.value = problem;
      return;
    }
  }
  const submitChannelAccess = fullChannelAccess.value && userForm.role === 'user'
    ? channels.value.map((c: any) => c.id)
    : userForm.channelAccess;
  const role = userForm.role === 'admin' ? 'admin' : 'user';
  const child = userForm.role !== 'child' ? null : {
    music: childForm.music, podcasts: childForm.podcasts,
    dailyMinutes: childForm.dailyMinutes === '' ? null : Number(childForm.dailyMinutes),
    from: toMinutes(childForm.from), to: toMinutes(childForm.to),
  };
  let successMessage = '';

  try {
    if (editingUserId.value) {
      await $fetch(`/api/admin/users/${editingUserId.value}`, {
        method: 'PUT',
        body: {
          password: editingSelf.value ? undefined : (userForm.password || undefined),
          role,
          child,
          channelAccess: submitChannelAccess
        }
      });
      userFormSuccess.value = true;
      successMessage = t('admin.userUpdatedSuccessfully');
    } else {
      const res = await $fetch<any>('/api/admin/users', {
        method: 'POST',
        body: {
          username: userForm.username,
          password: userForm.password,
          role,
          child,
          channelAccess: submitChannelAccess
        }
      });
      userFormSuccess.value = true;
      successMessage = t('admin.userCreatedSuccessfully');
      if (res && res.password) {
        generatedPassword.value = res.password;
      }
    }
    oldUsername.value = userForm.username;
    cancelEditUser();
    userFormMessage.value = successMessage;
    refreshUsers();
  } catch (err: any) {
    userFormSuccess.value = false;
    userFormMessage.value = err.data?.statusMessage || t('admin.anErrorOccurred');
  }
};

const handleDeleteUser = async (id: string, name: string) => {
  if (!(await confirmAction({ title: t('admin.deleteUser'), message: t('admin.permanentlyDeleteTheUser', { name }), confirmLabel: t('admin.deleteUser2') }))) return;
  try {
    await $fetch(`/api/admin/users/${id}`, { method: 'DELETE' });
    refreshUsers();
    toast.success(t('admin.userDeleted'));
  } catch (err: any) {
    toast.error(err.data?.statusMessage || t('admin.deleteFailed'));
  }
};

const handleResetPassword = async (userId: string, username: string) => {
  if (!(await confirmAction({ title: t('admin.resetPassword2'), message: t('admin.resetThePasswordForANew', { username }), confirmLabel: t('admin.resetPassword') }))) return;
  try {
    const res = await $fetch<any>(`/api/admin/users/${userId}/reset-password`, {
      method: 'POST'
    });
    if (res && res.password) {
      generatedPassword.value = res.password;
      oldUsername.value = res.username;
      toast.success(t('admin.passwordReset'));
    }
  } catch (err: any) {
    toast.error(err.data?.statusMessage || t('admin.resetFailed'));
  }
};

const handleResetTotp = async (userId: string, username: string) => {
  if (!(await confirmAction({ title: t('admin.resetTwoFactor'), message: t('admin.turnTwoFactorAuthenticationOffFor', { username }), confirmLabel: t('admin.reset2fa') }))) return;
  try {
    await $fetch(`/api/admin/users/${userId}/reset-totp`, { method: 'POST' });
    toast.success(t('admin.twoFactorAuthenticationReset'));
    refreshUsers();
  } catch (err: any) {
    toast.error(err.data?.statusMessage || t('admin.resetFailed'));
  }
};

const formatDate = (ts: number) => {
  return new Date(ts).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
};
</script>

<style scoped>
.child-check {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  font-size: 14px;
}

.child-field {
  display: block;
  margin-top: 8px;
}

.child-hours {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-bottom: 6px;
}

.child-warning {
  margin: 12px 0 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: rgba(245, 158, 11, 0.12);
  font-size: 13px;
}

.user-form-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
</style>
