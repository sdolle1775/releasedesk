import argon2 from 'argon2';
import type { Pool } from 'pg';
import type { Config } from './config.js';
import { transaction } from './db.js';
import { WorkspaceService } from './service.js';
import { ensure } from './errors.js';

export const passwordOptions = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};
export async function bootstrapUsers(pool: Pool, config: Config) {
  if (config.OWNER_PASSWORD && config.OWNER_PASSWORD.length < 12)
    throw new Error('OWNER_PASSWORD must have at least 12 characters');
  await transaction(pool, async (db) => {
    for (const [username, password, role] of [
      [config.OWNER_USERNAME, config.OWNER_PASSWORD, 'owner'],
      [config.DEMO_USERNAME, config.DEMO_PASSWORD, 'demo'],
    ]) {
      if (!password || (role === 'demo' && config.DEMO_ENABLED === 'false')) continue;
      const hash = await argon2.hash(password, passwordOptions);
      // Lock and return an existing account without replacing its role or password.
      const user = (
        await db.query(
          `INSERT INTO users(username,password_hash,role) VALUES($1,$2,$3)
           ON CONFLICT(username) DO UPDATE SET username=EXCLUDED.username
           RETURNING id,role,password_hash`,
          [username, hash, role],
        )
      ).rows[0];
      ensure(
        user.role === role,
        409,
        'USERNAME_CONFLICT',
        `The configured ${role} username belongs to a different account role. Choose another username.`,
      );
      if (role === 'demo' && !(await argon2.verify(user.password_hash, password))) {
        await db.query('UPDATE users SET password_hash=$1 WHERE id=$2', [hash, user.id]);
        await db.query("DELETE FROM sessions WHERE sess->'auth'->>'userId'=$1", [user.id]);
      }
    }
    const owner = (
      await db.query("SELECT id FROM users WHERE username=$1 AND role='owner'", [
        config.OWNER_USERNAME,
      ])
    ).rows[0];
    if (owner)
      await db.query(
        "INSERT INTO workspaces(user_id,kind) VALUES($1,'owner') ON CONFLICT DO NOTHING",
        [owner.id],
      );
    await db.query(
      `DELETE FROM sessions s USING users u
       WHERE s.sess->'auth'->>'userId'=u.id::text AND u.role='demo'
       AND ($1='false' OR u.username<>$2)`,
      [config.DEMO_ENABLED, config.DEMO_USERNAME],
    );
  });
}
export async function createSandbox(
  service: WorkspaceService,
  userId: string,
  oldWorkspaceId?: string,
) {
  return transaction(service.pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('demo-sandbox-capacity',0))");
    await db.query("DELETE FROM workspaces WHERE kind='demo' AND expires_at<=now()");
    await db.query("DELETE FROM demo_sync_events WHERE occurred_at<now()-interval '24 hours'");
    await db.query("DELETE FROM github_cache WHERE cached_at<now()-interval '7 days'");
    if (oldWorkspaceId)
      await db.query("DELETE FROM workspaces WHERE id=$1 AND user_id=$2 AND kind='demo'", [
        oldWorkspaceId,
        userId,
      ]);
    const active = Number(
      (await db.query("SELECT count(*) FROM workspaces WHERE kind='demo'")).rows[0].count,
    );
    ensure(
      active < 100,
      503,
      'DEMO_CAPACITY',
      'All demo desks are occupied. Please try again later.',
    );
    const workspace = (
      await db.query(
        "INSERT INTO workspaces(user_id,kind,expires_at) VALUES($1,'demo',now()+interval '24 hours') RETURNING id",
        [userId],
      )
    ).rows[0];
    await service.seedWorkspace(db, workspace.id);
    return workspace.id as string;
  });
}
