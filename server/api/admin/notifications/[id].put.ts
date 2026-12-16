import { defineEventHandler, createError } from 'h3';
import { readJsonObject } from '../../../utils/validation';
import { NOTIFICATION_TYPES, updateNotificationTarget, maskTargetForApi, listNotificationTargets } from '../../../utils/notifications';

/** Edits a destination (a masked secret field keeps the stored value). */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const id = event.context.params?.id;
  if (!id) throw createError({ statusCode: 400, statusMessage: 'Target ID is required.' });

  const db = getDb();
  const body = await readJsonObject(event);
  const existing = listNotificationTargets(db).find((t) => t.id === id);
  if (!existing) throw createError({ statusCode: 404, statusMessage: 'Destination not found.' });

  // A type change is refused: the config fields belong to the type.
  if (body.type !== undefined && body.type !== existing.type) {
    if (!(NOTIFICATION_TYPES as readonly string[]).includes(String(body.type))) {
      throw createError({ statusCode: 400, statusMessage: `type must be one of: ${NOTIFICATION_TYPES.join(', ')}.` });
    }
    throw createError({ statusCode: 400, statusMessage: 'The type cannot be changed; delete the destination and add it again.' });
  }

  const config = (body.config ?? {}) as Record<string, unknown>;
  if (typeof config !== 'object' || config === null) {
    throw createError({ statusCode: 400, statusMessage: 'config must be an object.' });
  }
  // The address keeps its http(s)-only rule when it is sent again.
  const urlField = existing.type === 'ntfy' ? 'serverUrl' : existing.type === 'discord' ? 'webhookUrl' : 'url';
  if (typeof config[urlField] === 'string' && !/^https?:\/\/\S+$/i.test((config[urlField] as string).trim())) {
    throw createError({ statusCode: 400, statusMessage: `The ${existing.type} address must be an http(s) URL.` });
  }

  updateNotificationTarget(db, id, { name: body.name, config, events: body.events, enabled: body.enabled });
  const updated = listNotificationTargets(db).find((t) => t.id === id)!;
  return { target: maskTargetForApi(updated) };
});