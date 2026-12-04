import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type * as TestApp from './utils/test-app';

const AUTH_LIMIT = 3;
const DEFAULT_LIMIT = 8;

describe('Rate limits (e2e)', () => {
  let app: INestApplication<App>;
  let helpers: typeof TestApp;
  let user: TestApp.TestUser;
  const saved = {
    auth: process.env.THROTTLE_AUTH_LIMIT,
    limit: process.env.THROTTLE_LIMIT,
  };

  beforeAll(async () => {
    process.env.THROTTLE_AUTH_LIMIT = String(AUTH_LIMIT);
    process.env.THROTTLE_LIMIT = String(DEFAULT_LIMIT);
    helpers = await import('./utils/test-app');
    app = await helpers.createTestApp();
    user = await helpers.registerUser(app);
  });

  afterAll(async () => {
    await helpers.closeTestApp(app);
    process.env.THROTTLE_AUTH_LIMIT = saved.auth;
    process.env.THROTTLE_LIMIT = saved.limit;
  });

  it('does not apply the strict sign-in limit to ordinary routes', async () => {
    for (let i = 0; i < AUTH_LIMIT + 3; i += 1) {
      await helpers.authed(app, user).get('/api/v1/users/me').expect(200);
    }
  });

  it('still applies the default limit to ordinary routes', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < DEFAULT_LIMIT + 2; i += 1) {
      const response = await helpers.authed(app, user).get('/api/v1/wagons');
      statuses.push(response.status);
    }
    expect(statuses.slice(0, DEFAULT_LIMIT).every((status) => status === 200)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });

  it('limits password guessing on sign-in', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < AUTH_LIMIT + 1; i += 1) {
      const response = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: 'wrong-password' });
      statuses.push(response.status);
    }
    expect(statuses.slice(0, AUTH_LIMIT)).toEqual(Array(AUTH_LIMIT).fill(401));
    expect(statuses.at(-1)).toBe(429);
  });
});
