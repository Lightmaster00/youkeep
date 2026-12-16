import { defineEventHandler } from 'h3';

export default defineEventHandler(async (event) => {
  const user = await getUserFromSession(event);
  if (!user) return { user };
  const db = getDb();
  const row = db.prepare('SELECT ui_language, content_language, totp_enabled FROM users WHERE id = ?').get(user.id) as
    { ui_language: string | null; content_language: string | null; totp_enabled?: number } | undefined;
  // totpSetupRequired drives the redirect to the setup page when an admin forces two-factor.
  const forceTotp = db.prepare("SELECT value FROM settings WHERE key = 'force_totp'").get() as { value?: string } | undefined;
  return {
    user: {
      ...user,
      uiLanguage: row?.ui_language ?? null,
      contentLanguage: row?.content_language ?? 'original',
      totpEnabled: row?.totp_enabled === 1,
      totpSetupRequired: forceTotp?.value === '1' && row?.totp_enabled !== 1,
    },
  };
});
