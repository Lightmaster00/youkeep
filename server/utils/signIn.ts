import type { H3Event } from 'h3';
import { createSession } from './auth';
import { readChildRules } from './childAccounts';
import { getDb } from './db';
import { assertReadyForDevice, connectDevice, type DeviceInfo } from './devices';
import { rememberDevice } from './deviceCookie';
import { isKnownLoginIp, recordSecurityEvent } from './securityLog';
import { isTotpSetupRequired } from './totp';
import { getClientIp } from './trustProxy';

/** A `users` row. */
export interface AccountRow {
  id: string;
  username: string;
  role: 'admin' | 'user';
  password_hash: string;
  must_change_password: number;
  child_rules: string | null;
  totp_enabled: number;
}

export function describeAccount(user: AccountRow) {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    mustChangePassword: user.must_change_password === 1,
    totpEnabled: user.totp_enabled === 1,
    child: readChildRules(user.child_rules),
    totpSetupRequired: isTotpSetupRequired(getDb(), user.id),
  };
}

/**
 * The last step of every sign-in, once the account is proved: a session cookie
 * for a browser, a token for a phone.
 */
export async function finishSignIn(event: H3Event, user: AccountRow, opts: { remember: boolean; device?: DeviceInfo; codeProved?: boolean }) {
  const db = getDb();
  const account = describeAccount(user);
  let token: string | undefined;
  if (opts.device) {
    assertReadyForDevice(account);
    const connected = connectDevice(db, user.id, opts.device);
    token = connected.token;
    recordSecurityEvent(event, 'device_connected', { userId: user.id, username: user.username, deviceName: opts.device.name, platform: opts.device.platform });
  } else {
    const sessionId = await createSession(user.id, event, { remember: opts.remember });
    rememberDevice(event, user);
    // The session records that a code was just proved: creating a credential
    // from it needs one less than ten minutes old while two-factor is on.
    if (opts.codeProved) db.prepare('UPDATE sessions SET totp_verified_at = ? WHERE id = ?').run(Date.now(), sessionId);
  }
  if (!isKnownLoginIp(user.id, getClientIp(event))) {
    recordSecurityEvent(event, 'login_new_ip', { userId: user.id, username: user.username });
  }
  return { success: true, user: account, ...(token ? { token } : {}) };
}
