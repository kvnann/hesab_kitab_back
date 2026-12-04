import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  TestUser,
  authed,
  closeTestApp,
  createTestApp,
  registerUser,
} from './utils/test-app';

interface AuditRow {
  id: string;
  table_name: string;
  operation: 'INSERT' | 'UPDATE' | 'DELETE';
  row_id: string;
  user_id: string | null;
  actor_id: string | null;
  request_id: string | null;
  context: Record<string, unknown> | null;
  changed: string[] | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

const run = randomUUID().slice(0, 8);
const rid = (name: string): string => `${name}-${run}`;

describe('Audit trail and request logging (e2e)', () => {
  let app: INestApplication<App>;
  let user: TestUser;
  let db: DataSource;

  const auditFor = (where: string, params: unknown[]): Promise<AuditRow[]> =>
    db.query<AuditRow[]>(`SELECT * FROM audit_logs WHERE ${where} ORDER BY id`, params);

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(DataSource);
    user = await registerUser(app);
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  it('echoes a well-formed X-Request-Id and replaces a malformed one', async () => {
    const echoed = await authed(app, user)
      .get('/api/v1/users/me')
      .set('X-Request-Id', 'app-req-0001')
      .expect(200);
    expect(echoed.headers['x-request-id']).toBe('app-req-0001');

    const replaced = await authed(app, user)
      .get('/api/v1/users/me')
      .set('X-Request-Id', 'bad id\twith spaces')
      .expect(200);
    expect(replaced.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('puts the request id in error bodies', async () => {
    const response = await authed(app, user)
      .post('/api/v1/wagons')
      .set('X-Request-Id', rid('app-req-error-1'))
      .send({ name: 'X', unknownField: 1 })
      .expect(400);
    expect(response.body.requestId).toBe(rid('app-req-error-1'));
    expect(response.body.message).toBeDefined();
  });

  it('records every row a wagon create touches, tied to the request and user', async () => {
    const response = await authed(app, user)
      .post('/api/v1/wagons')
      .set('X-Request-Id', rid('app-req-wagon-create'))
      .set('X-App-Version', '1.4.0')
      .set('X-Platform', 'ios')
      .send({ name: 'Audit 1', buyVolume: 10, buyPrice: 100, boughtFrom: 'Audit Satıcı' })
      .expect(201);

    const rows = await auditFor('request_id = $1', [rid('app-req-wagon-create')]);
    const kinds = rows.map((row) => `${row.table_name}:${row.operation}`);
    expect(kinds).toContain('wagons:INSERT');
    expect(kinds).toContain('contacts:INSERT');
    expect(kinds).toContain('transactions:INSERT');

    for (const row of rows) {
      expect(row.actor_id).toBe(user.id);
      expect(row.user_id).toBe(user.id);
      expect(row.context).toMatchObject({
        method: 'POST',
        path: '/api/v1/wagons',
        appVersion: '1.4.0',
        platform: 'ios',
      });
    }

    const wagonInsert = rows.find((row) => row.table_name === 'wagons');
    expect(wagonInsert?.row_id).toBe(response.body.id);
    expect(wagonInsert?.after).toMatchObject({ name: 'Audit 1', buy_volume: 10 });

    const balanceChange = rows.find(
      (row) => row.table_name === 'contacts' && row.operation === 'UPDATE',
    );
    expect(balanceChange?.changed).toEqual(['owes_us']);
    expect(balanceChange?.before).toMatchObject({ owes_us: 0 });
    expect(balanceChange?.after).toMatchObject({ owes_us: -1000 });
  });

  it('keeps a full snapshot of a deleted wagon so it can be put back', async () => {
    const created = await authed(app, user)
      .post('/api/v1/wagons')
      .send({ name: 'Audit silinən', sellVolume: 5, sellPrice: 50 })
      .expect(201);
    await authed(app, user)
      .delete(`/api/v1/wagons/${created.body.id}`)
      .set('X-Request-Id', rid('app-req-wagon-delete'))
      .expect(204);

    const [deleted] = await auditFor(
      "request_id = $1 AND table_name = 'wagons' AND operation = 'DELETE'",
      [rid('app-req-wagon-delete')],
    );
    expect(deleted.row_id).toBe(created.body.id);
    expect(deleted.before).toMatchObject({ name: 'Audit silinən', sell_volume: 5 });
    expect(deleted.after).toBeNull();

    const [restored] = await db.query<{ name: string }[]>(
      'SELECT (jsonb_populate_record(NULL::wagons, $1::jsonb)).name AS name',
      [JSON.stringify(deleted.before)],
    );
    expect(restored.name).toBe('Audit silinən');
  });

  it('records a wagon edit with only the changed columns listed', async () => {
    const created = await authed(app, user)
      .post('/api/v1/wagons')
      .send({ name: 'Audit edit', buyVolume: 1, buyPrice: 10 })
      .expect(201);
    await authed(app, user)
      .patch(`/api/v1/wagons/${created.body.id}`)
      .set('X-Request-Id', rid('app-req-wagon-edit'))
      .send({ description: 'yeni qeyd' })
      .expect(200);

    const [edit] = await auditFor("request_id = $1 AND table_name = 'wagons'", [
      rid('app-req-wagon-edit'),
    ]);
    expect(edit.operation).toBe('UPDATE');
    expect(edit.changed).toEqual(['description']);
    expect(edit.before?.description).toBeNull();
    expect(edit.after?.description).toBe('yeni qeyd');
  });

  it('never stores password hashes or plaintext phones', async () => {
    const own = await registerUser(app);
    await authed(app, own)
      .patch('/api/v1/users/me/password')
      .set('X-Request-Id', rid('app-req-password'))
      .send({ currentPassword: own.password, newPassword: 'Another-password-789' })
      .expect(204);
    const [change] = await auditFor("request_id = $1 AND table_name = 'users'", [
      rid('app-req-password'),
    ]);
    expect(change.changed).toContain('password_hash');
    expect(change.before?.password_hash).toBe('[redacted]');
    expect(change.after?.password_hash).toBe('[redacted]');

    const [leaks] = await db.query<{ count: number }[]>(
      `SELECT COUNT(*)::int AS count FROM audit_logs
       WHERE user_id = $1 AND (before::text LIKE '%argon2%' OR after::text LIKE '%argon2%')`,
      [own.id],
    );
    expect(leaks.count).toBe(0);

    const phone = '+994 55 765 43 21';
    const contact = await authed(app, own)
      .post('/api/v1/contacts')
      .send({ name: 'Audit telefon', phone })
      .expect(201);
    const [insert] = await auditFor("row_id = $1 AND operation = 'INSERT'", [
      contact.body.id,
    ]);
    expect(insert.after?.phone).toBeTruthy();
    expect(JSON.stringify(insert.after)).not.toContain(phone);
  });

  it('refuses to rewrite or truncate the history', async () => {
    const [row] = await auditFor('user_id = $1', [user.id]);
    await expect(
      db.query(`UPDATE audit_logs SET request_id = 'forged' WHERE id = $1`, [row.id]),
    ).rejects.toThrow(/append-only/);
    await expect(db.query('TRUNCATE audit_logs')).rejects.toThrow(/append-only/);
  });

  it('records writes made outside a request without a request id', async () => {
    const [contact] = await db.query<{ id: string }[]>(
      `INSERT INTO contacts (user_id, name, owes_us) VALUES ($1, 'Audit SQL', 0) RETURNING id`,
      [user.id],
    );
    const [row] = await auditFor('row_id = $1', [contact.id]);
    expect(row.operation).toBe('INSERT');
    expect(row.request_id).toBeNull();
    expect(row.actor_id).toBeNull();
    expect(row.user_id).toBe(user.id);
  });

  it('deletes the history together with the account', async () => {
    const leaving = await registerUser(app);
    await authed(app, leaving)
      .post('/api/v1/wagons')
      .send({ name: 'Audit gedən', buyVolume: 2, buyPrice: 20, boughtFrom: 'Kimsə' })
      .expect(201);
    expect((await auditFor('user_id = $1', [leaving.id])).length).toBeGreaterThan(0);

    await authed(app, leaving).delete('/api/v1/users/me').expect(204);
    expect(await auditFor('user_id = $1', [leaving.id])).toEqual([]);
  });

  describe('client logs', () => {
    const entry = {
      level: 'error',
      event: 'draft_upload_failed',
      message: 'Upload failed',
      at: new Date().toISOString(),
      requestId: 'app-req-0001',
      details: { status: 500, kind: 'wagon', nested: { no: true } },
    };

    it('accepts a batch from a signed-in user', async () => {
      await authed(app, user)
        .post('/api/v1/client-logs')
        .send({ entries: [entry, { ...entry, level: 'warn', event: 'js_error' }] })
        .expect(204);
    });

    it('rejects anonymous reports', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/client-logs')
        .send({ entries: [entry] })
        .expect(401);
    });

    it('rejects malformed or oversized batches', async () => {
      await authed(app, user)
        .post('/api/v1/client-logs')
        .send({ entries: [{ ...entry, level: 'fatal' }] })
        .expect(400);
      await authed(app, user)
        .post('/api/v1/client-logs')
        .send({ entries: [{ ...entry, event: 'Bad Event\nInjected' }] })
        .expect(400);
      await authed(app, user)
        .post('/api/v1/client-logs')
        .send({ entries: Array.from({ length: 51 }, () => entry) })
        .expect(400);
    });
  });
});
