import { defineEventHandler, createError } from 'h3';
import { listNotificationTargets, buildRequestFor, deliverOnce, isSendableUrl } from '../../../../utils/notifications';

/**
 * "Send a test" for one destination: sends right away (no batch, no retry) and
 * answers with the outcome — the HTTP code or the error, secrets redacted.
 */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const id = event.context.params?.id;
  if (!id) throw createError({ statusCode: 400, statusMessage: 'Target ID is required.' });

  const target = listNotificationTargets(getDb()).find((t) => t.id === id);
  if (!target) throw createError({ statusCode: 404, statusMessage: 'Destination not found.' });

  const request = buildRequestFor(target, 'new_video', 'YouKeep test notification', [{ title: 'This is a test from YouKeep.' }], Date.now());
  if (!request || !isSendableUrl(request.url)) {
    return { ok: false, error: 'The destination address is not an http(s) URL.' };
  }
  const result = await deliverOnce(target, request);
  return result;
});