import { INestApplication } from '@nestjs/common';
import { App } from 'supertest/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authed, closeTestApp, createTestApp, registerUser } from './utils/test-app';

describe('Backup (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  it('exports everything the user owns', async () => {
    const user = await registerUser(app);
    const contact = await authed(app, user)
      .post('/api/v1/contacts')
      .send({ name: 'Etibar', phone: '+994 50 123 45 67' })
      .expect(201);
    await authed(app, user)
      .post('/api/v1/wagons')
      .send({ name: '676', buyVolume: 205, buyPrice: 200, boughtFrom: 'Etibar' })
      .expect(201);
    await authed(app, user)
      .post('/api/v1/transactions')
      .send({
        type: 'expense',
        amount: 500,
        date: '2026-09-27',
        contactId: contact.body.id,
        description: 'Borc verildi',
      })
      .expect(201);

    const backup = await authed(app, user).get('/api/v1/backup').expect(200);

    expect(backup.body).toMatchObject({
      format: 'hesab-kitab-backup',
      version: 3,
      user: { id: user.id, username: user.username },
    });
    expect(typeof backup.body.exportedAt).toBe('string');
    expect(backup.body.contacts).toHaveLength(1);
    expect(backup.body.wagons).toHaveLength(1);
    expect(backup.body.transactions).toHaveLength(2);
    expect(backup.body.counts).toMatchObject({
      contacts: 1,
      wagons: 1,
      transactions: 2,
    });
    expect(backup.body.settings).toBeUndefined();

    expect(backup.body.contacts[0].phone).toBe('+994 50 123 45 67');
  });

  it('adds a summary and the recent change history, deleted rows included', async () => {
    const user = await registerUser(app);
    const contact = await authed(app, user)
      .post('/api/v1/contacts')
      .send({
        name: 'Tarixçə',
        phone: '+994 55 111 22 33',
        direction: 'owes_us',
        initialBalance: 300,
      })
      .expect(201);
    await authed(app, user)
      .post('/api/v1/transactions')
      .send({ type: 'income', amount: 120, date: '2026-10-01', affectsCash: true })
      .expect(201);
    const wagon = await authed(app, user)
      .post('/api/v1/wagons')
      .send({ name: 'Silinən 1', sellVolume: 2, sellPrice: 50 })
      .expect(201);
    await authed(app, user).delete(`/api/v1/wagons/${wagon.body.id}`).expect(204);

    const backup = await authed(app, user).get('/api/v1/backup').expect(200);

    expect(backup.body.summary).toMatchObject({
      cash: 120,
      theyOweUs: 300,
      weOweThem: 0,
      openWagons: 0,
      closedWagons: 0,
      lastOperationDate: '2026-10-01',
    });

    const { history } = backup.body;
    expect(history.days).toBe(31);
    expect(history.truncated).toBe(false);
    expect(backup.body.counts.historyEntries).toBe(history.entries.length);

    const deleted = history.entries.find(
      (entry: { table: string; operation: string }) =>
        entry.table === 'wagons' && entry.operation === 'DELETE',
    );
    expect(deleted.rowId).toBe(wagon.body.id);
    expect(deleted.before).toMatchObject({ name: 'Silinən 1', sell_volume: 2 });

    const contactInsert = history.entries.find(
      (entry: { rowId: string; operation: string }) =>
        entry.rowId === contact.body.id && entry.operation === 'INSERT',
    );
    expect(contactInsert.after.phone).toBe('+994 55 111 22 33');

    const ids = history.entries.map((entry: { id: string }) => Number(entry.id));
    expect(ids).toEqual([...ids].sort((a, b) => b - a));

    const raw = JSON.stringify(history);
    expect(raw).not.toContain('password_hash');
  });

  it('restores a version 3 file, ignoring the history and the app extras', async () => {
    const source = await registerUser(app);
    await authed(app, source).post('/api/v1/contacts').send({ name: 'V3' }).expect(201);
    const backup = await authed(app, source).get('/api/v1/backup').expect(200);
    expect(backup.body.history.entries.length).toBeGreaterThan(0);

    const target = await registerUser(app);
    const restored = await authed(app, target)
      .post('/api/v1/backup/restore')
      .send({
        ...backup.body,
        device: {
          savedAt: '2026-12-04T10:00:00.000Z',
          appVersion: '1.0.0',
          platform: 'ios 18',
        },
        pendingDrafts: [{ kind: 'transaction', body: { amount: 5 } }],
      })
      .expect(200);
    expect(restored.body).toEqual({ contacts: 1, wagons: 0, transactions: 0 });
  });

  it('never includes credentials', async () => {
    const user = await registerUser(app);
    const backup = await authed(app, user).get('/api/v1/backup').expect(200);

    const raw = JSON.stringify(backup.body);
    expect(raw).not.toContain('passwordHash');
    expect(raw).not.toContain('password_hash');
    expect(raw).not.toContain('$argon2');
    expect(raw).not.toContain('refreshToken');
    expect(backup.body.user.password).toBeUndefined();
  });

  it("contains only the caller's own data", async () => {
    const mine = await registerUser(app);
    const theirs = await registerUser(app);
    await authed(app, mine).post('/api/v1/contacts').send({ name: 'Mine' }).expect(201);
    await authed(app, theirs)
      .post('/api/v1/contacts')
      .send({ name: 'Theirs' })
      .expect(201);

    const backup = await authed(app, mine).get('/api/v1/backup').expect(200);
    const names = backup.body.contacts.map((c: { name: string }) => c.name);
    expect(names).toEqual(['Mine']);
  });

  it('restores an export into an empty account with the same balances and Kassa', async () => {
    const source = await registerUser(app);
    const api = authed(app, source);
    const etibar = await api
      .post('/api/v1/contacts')
      .send({ name: 'Etibar', phone: '+994 50 123 45 67', initialBalance: 50 })
      .expect(201);
    await api
      .post('/api/v1/wagons')
      .send({
        name: '676',
        buyVolume: 205,
        buyPrice: 200,
        boughtFrom: 'Etibar',
        sellVolume: 200,
        sellPrice: 210,
        soldTo: 'Namiq',
        customsExpense: 400,
      })
      .expect(201);
    await api
      .post('/api/v1/transactions')
      .send({
        type: 'expense',
        amount: 500,
        date: '2026-09-27',
        contactId: etibar.body.id,
        affectsCash: true,
        description: 'Borc verildi',
      })
      .expect(201);
    await api
      .post('/api/v1/transactions')
      .send({
        type: 'income',
        amount: 75.5,
        date: '2026-09-28',
        affectsCash: true,
        affectsBalance: false,
      })
      .expect(201);

    const backup = await api.get('/api/v1/backup').expect(200);
    const target = await registerUser(app);
    const restored = await authed(app, target)
      .post('/api/v1/backup/restore')
      .send(backup.body)
      .expect(200);
    expect(restored.body).toEqual({ contacts: 2, wagons: 1, transactions: 5 });

    const strip = (contacts: { name: string; owesUs: number; phone: string | null }[]) =>
      contacts.map(({ name, owesUs, phone }) => ({ name, owesUs, phone }));
    const [sourceContacts, targetContacts] = await Promise.all([
      api.get('/api/v1/contacts'),
      authed(app, target).get('/api/v1/contacts'),
    ]);
    expect(strip(targetContacts.body)).toEqual(strip(sourceContacts.body));

    const [sourceCash, targetCash] = await Promise.all([
      api.get('/api/v1/transactions/cash'),
      authed(app, target).get('/api/v1/transactions/cash'),
    ]);
    expect(targetCash.body).toEqual(sourceCash.body);

    const wagons = await authed(app, target).get('/api/v1/wagons').expect(200);
    expect(wagons.body).toHaveLength(1);
    expect(wagons.body[0]).toMatchObject({
      name: '676',
      buyTotal: 41000,
      sellTotal: 42000,
      difference: 600,
      boughtFrom: { name: 'Etibar' },
      soldTo: { name: 'Namiq' },
    });
    expect(wagons.body[0].id).not.toBe(backup.body.wagons[0].id);
    expect(wagons.body[0].createdAt).toBe(backup.body.wagons[0].createdAt);

    const etibarTarget = targetContacts.body.find(
      (c: { name: string }) => c.name === 'Etibar',
    );
    const history = await authed(app, target)
      .get(`/api/v1/transactions?contactId=${etibarTarget.id}`)
      .expect(200);
    expect(
      history.body.items.map((t: { description: string }) => t.description).sort(),
    ).toEqual(['Borc verildi', 'Mal alışı - 676']);

    const again = await authed(app, target).get('/api/v1/backup').expect(200);
    const recordCounts = ({ contacts, wagons, transactions }: Record<string, number>) => ({
      contacts,
      wagons,
      transactions,
    });
    expect(recordCounts(again.body.counts)).toEqual(recordCounts(backup.body.counts));
  });

  it('refuses to restore into an account that already has data', async () => {
    const user = await registerUser(app);
    await authed(app, user)
      .post('/api/v1/contacts')
      .send({ name: 'Existing' })
      .expect(201);
    const backup = await authed(app, user).get('/api/v1/backup').expect(200);

    await authed(app, user).post('/api/v1/backup/restore').send(backup.body).expect(409);
    const contacts = await authed(app, user).get('/api/v1/contacts').expect(200);
    expect(contacts.body).toHaveLength(1);
  });

  it('accepts a version 1 file with the old settings and currency fields', async () => {
    const user = await registerUser(app);
    const v1 = {
      format: 'hesab-kitab-backup',
      version: 1,
      exportedAt: '2026-11-01T10:00:00.000Z',
      user: { username: 'old', fullName: 'Old', note: null },
      settings: {
        primaryCurrency: 'dollar',
        secondaryCurrency: 'manat',
        exchangeRate: 1.7,
      },
      contacts: [
        { id: 'c1', name: 'Vüqar', phone: null, owesUs: '-120.50', description: null },
      ],
      wagons: [],
      transactions: [
        {
          id: 't1',
          type: 'income',
          amount: '120.50',
          currency: 'dollar',
          date: '2026-10-30',
          contactId: 'c1',
          wagonId: null,
          description: null,
          source: 'manual',
          wagonSide: null,
          affectsBalance: true,
          balanceAppliedAmount: '-120.50',
          affectsCash: true,
          cashAppliedAmount: '120.50',
        },
      ],
      counts: { contacts: 1, wagons: 0, transactions: 1 },
    };

    await authed(app, user).post('/api/v1/backup/restore').send(v1).expect(200);
    const contacts = await authed(app, user).get('/api/v1/contacts').expect(200);
    expect(contacts.body[0]).toMatchObject({ name: 'Vüqar', owesUs: -120.5 });
    const cash = await authed(app, user).get('/api/v1/transactions/cash').expect(200);
    expect(cash.body.net).toBe(120.5);
  });

  it('rejects files that are not complete, valid backups', async () => {
    const user = await registerUser(app);
    const base = {
      format: 'hesab-kitab-backup',
      version: 2,
      contacts: [],
      wagons: [],
      transactions: [],
    };
    const restore = (body: object) =>
      authed(app, user).post('/api/v1/backup/restore').send(body);

    await restore({ ...base, format: 'something-else' }).expect(400);
    await restore({ ...base, version: 99 }).expect(400);
    await restore({ ...base, counts: { contacts: 3 } }).expect(400);
    const dangling = await restore({
      ...base,
      transactions: [
        { id: 't', type: 'income', amount: 1, date: '2026-01-01', contactId: 'missing' },
      ],
    }).expect(400);
    expect(dangling.body.message).toContain('transactions[0].contactId');

    const contacts = await authed(app, user).get('/api/v1/contacts').expect(200);
    expect(contacts.body).toHaveLength(0);
  });

  it('accepts a backup larger than the default 100 kB body limit', async () => {
    const user = await registerUser(app);
    const transactions = Array.from({ length: 1500 }, (_, index) => ({
      id: `t${index}`,
      type: 'income',
      amount: 1,
      date: '2026-01-01',
      description: 'x'.repeat(80),
      affectsBalance: false,
      affectsCash: true,
      cashAppliedAmount: 1,
    }));
    const body = {
      format: 'hesab-kitab-backup',
      version: 2,
      contacts: [],
      wagons: [],
      transactions,
    };
    expect(JSON.stringify(body).length).toBeGreaterThan(100_000);

    await authed(app, user).post('/api/v1/backup/restore').send(body).expect(200);
    const cash = await authed(app, user).get('/api/v1/transactions/cash').expect(200);
    expect(cash.body.net).toBe(1500);
  });

  it('requires authentication', async () => {
    const { default: request } = await import('supertest');
    await request(app.getHttpServer()).get('/api/v1/backup').expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/backup/restore')
      .send({})
      .expect(401);
  });
});
