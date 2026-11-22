import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createPool, migrate } from '../src/db.js';
import { createApp } from '../src/app.js';
import { bootstrapUsers } from '../src/auth.js';
import type { Config } from '../src/config.js';

const pool = createPool(process.env.TEST_DATABASE_URL!);
const config: Config = {
  NODE_ENV: 'test',
  PORT: 3000,
  APP_ORIGIN: 'http://localhost:5173',
  DATABASE_URL: process.env.TEST_DATABASE_URL!,
  SESSION_SECRET: 'lifecycle-test-secret-with-at-least-32-characters',
  GITHUB_TOKEN: '',
  OWNER_USERNAME: 'lifecycle-owner',
  OWNER_PASSWORD: 'lifecycle-owner-password',
  DEMO_USERNAME: 'lifecycle-demo',
  DEMO_PASSWORD: 'lifecycle-demo-password',
  DEMO_ENABLED: 'true',
};
const usernames = [
  config.OWNER_USERNAME,
  config.DEMO_USERNAME,
  'lifecycle-next-owner',
  'lifecycle-next-demo',
];
let app: ReturnType<typeof createApp>;

function useConfig(next: Config) {
  app.locals.sessionStore.close();
  app = createApp(next, pool);
}

async function login(username: string, password: string, expected = 200) {
  const agent = request.agent(app);
  const initial = (await agent.get('/api/auth/session').expect(200)).body;
  const result = await agent
    .post('/api/auth/login')
    .set('x-csrf-token', initial.csrfToken)
    .send({ username, password })
    .expect(expected);
  return {
    agent,
    cookie: result.headers['set-cookie']?.[0]?.split(';')[0] ?? '',
    session: (await agent.get('/api/auth/session').expect(200)).body,
  };
}

beforeAll(async () => migrate(config.DATABASE_URL));
beforeEach(async () => {
  await pool.query('DELETE FROM sessions');
  await pool.query('DELETE FROM users WHERE username=ANY($1::text[])', [usernames]);
  await bootstrapUsers(pool, config);
  app = createApp(config, pool);
});
afterEach(() => app.locals.sessionStore.close());
afterAll(async () => {
  await pool.query('DELETE FROM sessions');
  await pool.query('DELETE FROM users WHERE username=ANY($1::text[])', [usernames]);
  await pool.end();
});

describe('demo configuration across restarts', () => {
  it('updates the published demo password, revokes old sessions, and preserves owner access', async () => {
    const owner = await login(config.OWNER_USERNAME, config.OWNER_PASSWORD);
    const demo = await login(config.DEMO_USERNAME, config.DEMO_PASSWORD);
    const ownerBefore = (
      await pool.query('SELECT * FROM users WHERE username=$1', [config.OWNER_USERNAME])
    ).rows[0];
    const next = {
      ...config,
      DEMO_PASSWORD: 'updated-demo-password',
      OWNER_PASSWORD: 'ignored-owner-password',
    };
    await Promise.all([bootstrapUsers(pool, next), bootstrapUsers(pool, next)]);
    useConfig(next);
    await request(app).get('/api/releases').set('Cookie', demo.cookie).expect(401);
    const ownerSession = await request(app)
      .get('/api/auth/session')
      .set('Cookie', owner.cookie)
      .expect(200);
    expect(ownerSession.body.workspace.id).toBe(owner.session.workspace.id);
    expect(
      (await pool.query('SELECT * FROM users WHERE username=$1', [config.OWNER_USERNAME])).rows[0],
    ).toEqual(ownerBefore);
    expect(
      (await pool.query('SELECT id FROM workspaces WHERE id=$1', [demo.session.workspace.id]))
        .rowCount,
    ).toBe(1);
    await login(config.DEMO_USERNAME, config.DEMO_PASSWORD, 401);
    const current = await login(next.DEMO_USERNAME, next.DEMO_PASSWORD);
    expect(current.session.demo.password).toBe(next.DEMO_PASSWORD);
    await bootstrapUsers(pool, next);
    await current.agent.get('/api/releases').expect(200);
    await login(config.OWNER_USERNAME, config.OWNER_PASSWORD);
  });

  it('denies demo requests when disabled and keeps old sessions revoked after re-enabling', async () => {
    const owner = await login(config.OWNER_USERNAME, config.OWNER_PASSWORD);
    const active = await login(config.DEMO_USERNAME, config.DEMO_PASSWORD);
    const idle = await login(config.DEMO_USERNAME, config.DEMO_PASSWORD);
    const disabled = { ...config, DEMO_ENABLED: 'false' as const };
    // Request authorization must enforce the configuration even before bootstrap cleanup.
    useConfig(disabled);
    const session = await request(app)
      .get('/api/auth/session')
      .set('Cookie', active.cookie)
      .expect(200);
    expect(session.body.authenticated).toBe(false);
    expect(session.body.demo).toMatchObject({ enabled: false, password: '' });
    await request(app).get('/api/releases').set('Cookie', active.cookie).expect(401);
    await request(app)
      .post('/api/demo/reset')
      .set('Cookie', active.cookie)
      .set('x-csrf-token', active.session.csrfToken)
      .send({})
      .expect(401);
    await request(app).get('/api/releases').set('Cookie', owner.cookie).expect(200);
    await login(config.DEMO_USERNAME, config.DEMO_PASSWORD, 401);
    await bootstrapUsers(pool, disabled);
    await bootstrapUsers(pool, config);
    useConfig(config);
    await request(app).get('/api/releases').set('Cookie', idle.cookie).expect(401);
    await request(app).get('/api/releases').set('Cookie', owner.cookie).expect(200);
    await login(config.DEMO_USERNAME, config.DEMO_PASSWORD);
  });

  it('retires the old demo username and sessions when the published login changes', async () => {
    const demo = await login(config.DEMO_USERNAME, config.DEMO_PASSWORD);
    const next = { ...config, DEMO_USERNAME: 'lifecycle-next-demo' };
    useConfig(next);
    await request(app).get('/api/releases').set('Cookie', demo.cookie).expect(401);
    await login(config.DEMO_USERNAME, config.DEMO_PASSWORD, 401);
    await bootstrapUsers(pool, next);
    const current = await login(next.DEMO_USERNAME, next.DEMO_PASSWORD);
    expect(current.session.demo.username).toBe(next.DEMO_USERNAME);
    expect(current.session.workspace.kind).toBe('demo');
    await login(config.DEMO_USERNAME, config.DEMO_PASSWORD, 401);
    expect(
      (await pool.query('SELECT id FROM workspaces WHERE id=$1', [demo.session.workspace.id]))
        .rowCount,
    ).toBe(1);
  });

  it.each(['owner', 'demo'])(
    'rolls back bootstrap when a configured %s username belongs to the other role',
    async (role) => {
      const before = (await pool.query('SELECT * FROM users ORDER BY username')).rows;
      const next =
        role === 'owner'
          ? {
              ...config,
              OWNER_USERNAME: config.DEMO_USERNAME,
              DEMO_USERNAME: 'lifecycle-next-demo',
            }
          : {
              ...config,
              OWNER_USERNAME: 'lifecycle-next-owner',
              DEMO_USERNAME: config.OWNER_USERNAME,
            };
      await expect(bootstrapUsers(pool, next)).rejects.toMatchObject({ code: 'USERNAME_CONFLICT' });
      expect((await pool.query('SELECT * FROM users ORDER BY username')).rows).toEqual(before);
      await login(config.OWNER_USERNAME, config.OWNER_PASSWORD);
      await login(config.DEMO_USERNAME, config.DEMO_PASSWORD);
    },
  );
});
