import { defineEventHandler } from 'h3';
import { deleteNotificationTarget } from '../../../utils/notifications';

/** Removes a destination. */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const id = event.context.params?.id;
  if (!id) throw createError({ statusCode: 400, statusMessage: 'Target ID is required.' });
  deleteNotificationTarget(getDb(), id);
  return { success: true };
});