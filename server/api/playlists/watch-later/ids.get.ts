import { defineEventHandler } from 'h3';
import { requireUser } from '../../../utils/auth';

/** Just the ids in the caller's "Watch later", for the menus that toggle it. */
export default defineEventHandler(async (event) => {
  const user = await requireUser(event);
  const rows = getDb().prepare('SELECT video_id FROM watch_later WHERE user_id = ?').all(user.id) as { video_id: string }[];
  return { ids: rows.map((r) => r.video_id) };
});
