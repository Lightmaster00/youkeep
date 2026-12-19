import { defineEventHandler, createError } from 'h3';
import { readJsonObject, badRequest } from '../../../utils/validation';
import { NOTIFICATION_EVENTS, NOTIFICATION_TYPES, createNotificationTarget, maskTargetForApi } from '../../../utils/notifications';

/** Adds a destination: ntfy, Discord or a generic webhook, with its events. */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const body = await readJsonObject(event);

  const type = body.type;
  if (typeof type !== 'string' || !(NOTIFICATION_TYPES as readonly string[]).includes(type)) {
    badRequest(`type must be one of: ${NOTIFICATION_TYPES.join(', ')}.`);
  }
  const config = (body.config ?? {}) as Record<string, unknown>;
  if (typeof config !== 'object' || config === null) badRequest('config must be an object.');

  // The address every type needs, and its scheme: http(s) only.
  const urlField = type === 'ntfy' ? 'serverUrl' : type === 'discord' ? 'webhookUrl' : 'url';
  const url = typeof config[urlField] === 'string' ? (config[urlField] as string).trim() : '';
  if (!/^https?:\/\/\S+$/i.test(url)) {
    badRequest(`The ${type} address must be an http(s) URL.`);
  }

  const db = getDb();
  const target = createNotificationTarget(db, { type, name: typeof body.name === 'string' ? body.name : '', config, events: body.events });
  return { target: maskTargetForApi(target) };
});