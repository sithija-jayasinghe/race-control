import { eq } from 'drizzle-orm';
import * as schema from '../../src/db/schema.ts';
import type { TestApp } from './app.ts';

/** Turns the `.env` starter rule of every team into one that stops the edit, for tests about blocking. */
export async function stopEnvFiles(t: TestApp) {
  await t.db.update(schema.rules).set({ name: 'Never touch .env files', action: 'block' }).where(eq(schema.rules.pattern, '**/.env*'));
}
