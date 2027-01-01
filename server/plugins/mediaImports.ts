import { defineNitroPlugin } from 'nitropack/dist/runtime/plugin';
import { resumeImports } from '../utils/mediaImports';
import { runInBackground } from '../utils/background';

// Files added by hand that a restart interrupted.
export default defineNitroPlugin(() => {
  runInBackground('resumeImports', () => resumeImports());
});
