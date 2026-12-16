import { defineEventHandler } from 'h3';
import { listNotificationTargets, maskTargetForApi, getPublicUrl, getDiskLowThresholdBytes } from '../../../utils/notifications';

/** The destinations and the two global settings. Secrets come back masked (only "••••abcd"). */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const db = getDb();
  return {
    targets: listNotificationTargets(db).map(maskTargetForApi),
    publicUrl: getPublicUrl(db),
    diskLowThresholdGb: Math.round(getDiskLowThresholdBytes(db) / (1024 ** 3)),
  };
});