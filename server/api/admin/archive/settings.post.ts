import { defineEventHandler } from 'h3';
import { requireAdmin } from '../../../utils/auth';
import { describeArchive, setArchiveSettings } from '../../../utils/archiveCheck';
import { optionalBoolean, readJsonObject } from '../../../utils/validation';

/** Turns the scheduled checks on or off (a field not sent keeps its value). */
export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  const body = await readJsonObject(event);
  const changes = { files: optionalBoolean(body, 'files'), youtube: optionalBoolean(body, 'youtube') };
  setArchiveSettings(getDb(), changes);
  return describeArchive(getDb());
});
