import { defineNitroPlugin } from 'nitropack/dist/runtime/plugin';
import { startArchiveChecks } from '../utils/archiveCheck';

// Files still there and readable, videos still on YouTube.
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('close', startArchiveChecks());
});
