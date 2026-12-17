import { defineEventHandler } from 'h3';
import { areLyricsEnabled } from '../../utils/lyrics';

/** Whether the music player offers lyrics. */
export default defineEventHandler(() => {
  try {
    return { enabled: areLyricsEnabled(getDb()) };
  } catch {
    return { enabled: false };
  }
});
