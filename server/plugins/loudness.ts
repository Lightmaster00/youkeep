import { defineNitroPlugin } from 'nitropack/dist/runtime/plugin';
import { startLoudnessMeasuring } from '../utils/loudness';

// Measures how loud each file is, for the even volume of the players.
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('close', startLoudnessMeasuring());
});
