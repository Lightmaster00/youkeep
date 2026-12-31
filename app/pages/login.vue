<template>
  <div class="login-container">
    <div class="login-card glass-panel">
      <div class="logo-container">
        <AppLogo size="lg" />
      </div>
      
      <h2 class="login-title">
        {{ setupRequired ? t('login.setupTitle') : t('login.title') }}
      </h2>
      <p class="login-subtitle">
        {{ setupRequired ? t('login.setupSubtitle') : t('login.subtitle') }}
      </p>

      <form @submit.prevent="handleSubmit" class="login-form">
        <div class="form-group">
          <label class="form-label" for="username">{{ t('login.username') }}</label>
          <input 
            type="text" 
            id="username" 
            v-model="username" 
            class="form-input" 
            placeholder="admin" 
            required 
            :disabled="loadingSubmit"
          />
        </div>

        <div class="form-group">
          <label class="form-label" for="password">{{ t('login.password') }}</label>
          <input 
            type="password" 
            id="password" 
            v-model="password" 
            class="form-input" 
            placeholder="••••••••" 
            required 
            :disabled="loadingSubmit"
          />
        </div>

        <!-- Two-factor step: the password was right, the code is next. -->
        <template v-if="totpChallenge">
          <div class="form-group">
            <label class="form-label" for="totp_code">{{ t('login.totpCodeLabel') }}</label>
            <input
              type="text"
              id="totp_code"
              v-model="totpCode"
              class="form-input"
              maxlength="16"
              autocomplete="one-time-code"
              placeholder="123456"
              required
              :disabled="loadingSubmit"
              data-testid="login-totp-code"
            />
          </div>
        </template>

        <div v-if="!setupRequired && !totpChallenge" class="remember-row">
          <input type="checkbox" id="remember_me" v-model="rememberMe" :disabled="loadingSubmit" />
          <label for="remember_me">{{ t('login.keepSignedIn') }}</label>
        </div>

        <div v-if="setupRequired" class="form-group">
          <label class="form-label" for="confirmPassword">{{ t('login.confirmPassword') }}</label>
          <input 
            type="password" 
            id="confirmPassword" 
            v-model="confirmPassword" 
            class="form-input" 
            placeholder="••••••••" 
            required 
            :disabled="loadingSubmit"
          />
        </div>

        <div v-if="setupRequired && setupCodeRequired" class="form-group">
          <label class="form-label" for="setup_code">{{ t('login.setupCode') }}</label>
          <input
            type="text"
            id="setup_code"
            v-model="setupCode"
            class="form-input"
            maxlength="32"
            autocomplete="off"
            required
            aria-describedby="setup_code_hint"
            :disabled="loadingSubmit"
            data-testid="setup-code"
          />
          <p id="setup_code_hint" class="setup-code-hint">{{ t('login.setupCodeHint') }}</p>
        </div>

        <div v-if="errorMessage" class="error-box">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>
          <span>{{ errorMessage }}</span>
        </div>

        <UiButton variant="primary" type="submit" class="login-btn" :loading="loadingSubmit">
          {{ setupRequired ? t('login.setupSubmit') : t('login.submit') }}
        </UiButton>
      </form>
    </div>
  </div>
</template>

<script setup lang="ts">
import { apiErrorMessage } from '~/utils/apiError';
import { ref, onMounted } from 'vue';
import { useAuth } from '~/composables/useAuth';
import { safeRedirectPath } from '~/utils/safeRedirect';

const { t } = useI18n();

useHead({ title: t('login.submit') });

// Disable default layout for the login page
definePageMeta({
  layout: false
});

const { login } = useAuth();
const route = useRoute();
// The page the user wanted before being sent here (same-origin paths only).
const afterLogin = () => safeRedirectPath(route.query.redirect) || '/';
const username = ref('');
const password = ref('');
// On (the default, a personal self-hosted app): the session lasts its full
// 7 days. Unticked: it ends after 24 h unused.
const rememberMe = ref(true);
const confirmPassword = ref('');
const errorMessage = ref('');
const loadingSubmit = ref(false);
const setupRequired = ref(false);
// The first account, created from outside the local network, takes a code from the log.
const setupCodeRequired = ref(false);
const setupCode = ref('');
// Set when the password was right but the account has two-factor on.
const totpChallenge = ref('');
const totpCode = ref('');

const checkSetupStatus = async () => {
  try {
    const res = await $fetch<{ setupRequired: boolean; setupCodeRequired?: boolean }>('/api/auth/setup-status');
    setupRequired.value = res.setupRequired;
    setupCodeRequired.value = !!res.setupCodeRequired;
  } catch (e) {}
};

onMounted(() => {
  checkSetupStatus();
});

const handleSubmit = async () => {
  if (setupRequired.value) {
    await handleSetup();
  } else {
    await handleLogin();
  }
};

const handleSetup = async () => {
  if (password.value !== confirmPassword.value) {
    errorMessage.value = t('login.passwordsMismatch');
    return;
  }
  
  errorMessage.value = '';
  loadingSubmit.value = true;

  try {
    const res = await $fetch<{ success: boolean }>('/api/auth/setup', {
      method: 'POST',
      body: {
        username: username.value,
        password: password.value,
        ...(setupCodeRequired.value ? { setupCode: setupCode.value.trim() } : {})
      }
    });

    if (res.success) {
      const { fetchUser } = useAuth();
      await fetchUser();
      navigateTo(afterLogin());
    }
  } catch (err: any) {
    errorMessage.value = apiErrorMessage(err, t, 'login.setupFailed');
  } finally {
    loadingSubmit.value = false;
  }
};

// What is on depends on the account (child accounts): asked again after signing in.
const modulesLoaded = useState<boolean>('modules_loaded');

const handleLogin = async () => {
  errorMessage.value = '';
  loadingSubmit.value = true;

  // The code step posts straight to the TOTP endpoint with its challenge.
  if (totpChallenge.value) {
    try {
      await $fetch('/api/auth/login/totp', {
        method: 'POST',
        body: { challenge: totpChallenge.value, code: totpCode.value.trim(), remember: rememberMe.value },
      });
      const { fetchUser } = useAuth();
      await fetchUser();
      modulesLoaded.value = false;
      navigateTo(afterLogin());
    } catch (err: any) {
      errorMessage.value = apiErrorMessage(err, t, 'login.incorrect');
      // Expired (or the address changed): back to the password.
      if (err?.data?.data?.restartLogin) totpChallenge.value = '';
      totpCode.value = '';
    } finally {
      loadingSubmit.value = false;
    }
    return;
  }

  const res = await login(username.value, password.value, rememberMe.value) as any;
  loadingSubmit.value = false;

  if (res.success) {
    navigateTo(afterLogin());
  } else if (res.totpRequired) {
    totpChallenge.value = res.challenge || '';
    totpCode.value = '';
  } else {
    errorMessage.value = res.message || t('login.incorrect');
  }
};
</script>

<style scoped>
.login-container {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: var(--bg-base);
  background-image: radial-gradient(circle at center, rgba(255, 255, 255, 0.044) 0%, transparent 70%);
  padding: 16px;
}

.login-card {
  width: 420px;
  max-width: 100%;
  padding: 40px;
  border-radius: var(--border-radius-md);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
}

.logo-container {
  display: flex;
  justify-content: center;
  align-items: center;
  margin-bottom: 24px;
}

.login-title {
  font-size: 20px;
  text-align: center;
  margin-bottom: 8px;
}

.login-subtitle {
  font-size: 13px;
  color: var(--text-secondary);
  text-align: center;
  margin-bottom: 32px;
  line-height: 1.5;
}

.remember-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: -4px 0 16px;
  font-size: 14px;
  color: var(--text-secondary);
}

.remember-row input {
  width: 16px;
  height: 16px;
  accent-color: var(--accent-primary);
}

.setup-code-hint {
  margin: 8px 0 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.login-form {
  display: flex;
  flex-direction: column;
  gap: 20px;
}



.error-box {
  display: flex;
  align-items: center;
  gap: 8px;
  background: rgba(239, 68, 68, 0.1);
  border: 1px solid rgba(239, 68, 68, 0.2);
  color: #f87171;
  padding: 12px 16px;
  border-radius: var(--border-radius-md);
  font-size: 13px;
}

.login-btn {
  margin-top: 8px;
  height: 44px;
  border-radius: var(--border-radius-md);
}

</style>
