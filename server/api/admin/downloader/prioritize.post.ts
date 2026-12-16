import { defineEventHandler } from 'h3';
import { readJsonObject, requiredString } from '../../../utils/validation';
import { runInBackground } from '../../../utils/background';

export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const videoId = requiredString(await readJsonObject(event), 'videoId', { max: 200 });

  const db = getDb();

  // Find the highest priority value currently in the videos table
  const maxPriorityResult = db.prepare('SELECT MAX(priority) as maxPriority FROM videos').get() as { maxPriority: number | null };
  const nextPriority = (maxPriorityResult?.maxPriority || 0) + 1;

  // Set the target video priority to nextPriority so it gets processed next and mark manually queued
  db.prepare('UPDATE videos SET priority = ?, is_manually_queued = 1, added_by_hand = 1 WHERE id = ?').run(nextPriority, videoId);

  // Trigger worker
  runInBackground('startQueueWorker', () => startQueueWorker());

  return { success: true, priority: nextPriority };
});
