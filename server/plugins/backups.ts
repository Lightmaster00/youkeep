import { defineNitroPlugin } from 'nitropack/dist/runtime/plugin';
import { startBackupScheduler } from '../utils/dbBackup';

// The nightly copy of the database.
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('close', startBackupScheduler());
});
