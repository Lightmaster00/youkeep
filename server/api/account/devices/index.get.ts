import { defineEventHandler } from 'h3';
import { requireSessionUser } from '../../../utils/auth';
import { getDb } from '../../../utils/db';
import { listDevices } from '../../../utils/devices';

export default defineEventHandler(async (event) => {
  const user = await requireSessionUser(event);
  return { devices: listDevices(getDb(), user.id) };
});
