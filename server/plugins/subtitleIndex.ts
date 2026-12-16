import { defineNitroPlugin } from 'nitropack/dist/runtime/plugin';
import { startSubtitleIndexing } from '../utils/subtitleIndex';

// Reads the subtitles of the videos already in the archive.
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('close', startSubtitleIndexing());
});
