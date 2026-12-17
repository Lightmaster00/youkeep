import { defineEventHandler } from 'h3';
import { API_FEATURES, API_VERSION } from '../../shared/mobileApi';

/** Open to all: lets the mobile app recognise a YouKeep server and what it can do, before anyone signs in. */
export default defineEventHandler(() => ({ app: 'youkeep', apiVersion: API_VERSION, features: API_FEATURES }));
