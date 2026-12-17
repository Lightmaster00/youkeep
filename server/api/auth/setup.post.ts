import { defineEventHandler, createError } from 'h3';
import crypto from 'crypto';
import { getDb } from '../../utils/db';
import { hashPassword, createSession } from '../../utils/auth';
import { clientScope } from '../../utils/clientAddress';
import { isSetupCode } from '../../utils/setupCode';
import { setLoginRequired } from '../../utils/requireLogin';
import { readJsonObject, validateUsername, validatePassword } from '../../utils/validation';

export default defineEventHandler(async (event) => {
  const db = getDb();

  const body = await readJsonObject(event);
  if (body.username === undefined || body.password === undefined || body.username === '' || body.password === '') {
    throw createError({
      statusCode: 400,
      statusMessage: 'Username and password are required.'
    });
  }
  // Before the password is hashed: once set up, this route costs nothing.
  const alreadySetup = () => createError({ statusCode: 400, statusMessage: 'The admin profile has already been set up.' });
  if (db.prepare('SELECT 1 FROM users LIMIT 1').get()) throw alreadySetup();
  if (clientScope(event) === 'public' && !isSetupCode(body.setupCode)) {
    throw createError({
      statusCode: 403,
      statusMessage: 'You are setting up YouKeep from outside its local network: enter the setup code shown in the server log.',
      data: { setupCodeRequired: true },
    });
  }
  const username = validateUsername(body.username);
  const password = validatePassword(body.password);

  const passwordHash = await hashPassword(password);
  const adminId = crypto.randomUUID();

  // Check-then-insert must happen inside a single synchronous transaction —
  // better-sqlite3 statements never yield to the event loop, so no concurrent
  // request can slip between the count check and the insert this way.
  const setupTransaction = db.transaction(() => {
    const userCount = (db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number }).count;
    if (userCount > 0) {
      throw new Error('ALREADY_SETUP');
    }

    db.prepare(`
      INSERT INTO users (id, username, password_hash, role, created_at)
      VALUES (?, ?, ?, 'admin', ?)
    `).run(adminId, username, passwordHash, Date.now());
    // New installs show nothing to visitors until the admin decides otherwise.
    setLoginRequired(db, true);
  });

  try {
    setupTransaction();
  } catch (err: any) {
    if (err.message === 'ALREADY_SETUP') {
      throw alreadySetup();
    }
    throw err;
  }

  // Log in automatically after setup
  await createSession(adminId, event);

  return {
    success: true,
    user: {
      id: adminId,
      username,
      role: 'admin',
      mustChangePassword: false
    }
  };
});
