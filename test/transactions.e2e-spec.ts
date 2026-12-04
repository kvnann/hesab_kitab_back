import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'crypto';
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

async function createContact(
  app: INestApplication<App>,
  user: TestUser,
  name: string,
  initialBalance = 0,
): Promise<{ id: string; owesUs: number }> {
  const response = await authed(app, user)
    .post('/api/v1/contacts')
    .send({ name, initialBalance })
    .expect(201);
  return response.body;
}

async function getBalance(
  app: INestApplication<App>,
  user: TestUser,
  contactId: string,
): Promise<number> {
  const response = await authed(app, user)
    .get(`/api/v1/contacts/${contactId}`)
    .expect(200);
  return response.body.owesUs;
}

describe('Transactions (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  it('creates a transaction by contactName, auto-creating the contact', async () => {
    const user = await registerUser(app);
    const tx = await authed(app, user)
      .post('/api/v1/transactions')
      .send({ type: 'expense', amount: 300, date: '2026-07-27', contactName: 'Yeni Adam' })
      .expect(201);
    expect(tx.body.contact.name).toBe('Yeni Adam');
    expect(await getBalance(app, user, tx.body.contact.id)).toBe(300);

    await authed(app, user)
      .post('/api/v1/transactions')
      .send({ type: 'expense', amount: 200, date: '2026-07-28', contactName: 'yeni adam' })
      .expect(201);
    const contacts = await authed(app, user).get('/api/v1/contacts').expect(200);
    expect(contacts.body).toHaveLength(1);
    expect(contacts.body[0].owesUs).toBe(500);
  });

  it('income from a contact settles their debt', async () => {
    const user = await registerUser(app);
    const contact = await createContact(app, user, 'Kənan', 4000);

    const response = await authed(app, user)
      .post('/api/v1/transactions')
      .send({
        type: 'income',
        amount: 2000,
        date: '2026-07-27',
        contactId: contact.id,
        description: 'Vaqon 676 üzrə ödəniş',
      })
      .expect(201);
    expect(response.body.contact.name).toBe('Kənan');

    expect(await getBalance(app, user, contact.id)).toBe(2000);
  });

  it('expense paid to a contact reduces our debt (owes_us increases)', async () => {
    const user = await registerUser(app);
    const contact = await createContact(app, user, 'Vəli');

    await authed(app, user)
      .post('/api/v1/transactions')
      .send({ type: 'expense', amount: 2000, date: '2026-07-27', contactId: contact.id })
      .expect(201);

    expect(await getBalance(app, user, contact.id)).toBe(2000);
  });

  it("affectsBalance=false ('Digər') income/expense never touches balances", async () => {
    const user = await registerUser(app);
    const contact = await createContact(app, user, 'Digər Contact', 1000);

    const tx = await authed(app, user)
      .post('/api/v1/transactions')
      .send({
        type: 'income',
        amount: 500,
        date: '2026-07-27',
        contactId: contact.id,
        affectsBalance: false,
      })
      .expect(201);
    expect(tx.body.affectsBalance).toBe(false);
    expect(await getBalance(app, user, contact.id)).toBe(1000);

    await authed(app, user)
      .patch(`/api/v1/transactions/${tx.body.id}`)
      .send({ amount: 900 })
      .expect(200);
    expect(await getBalance(app, user, contact.id)).toBe(1000);

    await authed(app, user)
      .patch(`/api/v1/transactions/${tx.body.id}`)
      .send({ affectsBalance: true })
      .expect(200);
    expect(await getBalance(app, user, contact.id)).toBe(100);

    const summary = await authed(app, user)
      .get('/api/v1/transactions/summary?year=2026&month=7')
      .expect(200);
    expect(summary.body.income).toBe(0);
  });

  it("'other' transactions never touch balances", async () => {
    const user = await registerUser(app);
    const contact = await createContact(app, user, 'Qabil', 1000);

    await authed(app, user)
      .post('/api/v1/transactions')
      .send({ type: 'other', amount: 500, date: '2026-07-27', contactId: contact.id })
      .expect(201);

    expect(await getBalance(app, user, contact.id)).toBe(1000);
  });

  it("still accepts currency: 'dollar' from older app builds, and nothing else", async () => {
    const user = await registerUser(app);
    const contact = await createContact(app, user, 'Legacy Client');

    await authed(app, user)
      .post('/api/v1/transactions')
      .send({
        type: 'income',
        amount: 100,
        currency: 'dollar',
        date: '2026-07-27',
        contactId: contact.id,
      })
      .expect(201);
    await authed(app, user)
      .post('/api/v1/transactions')
      .send({
        type: 'income',
        amount: 100,
        currency: 'manat',
        date: '2026-07-27',
        contactId: contact.id,
      })
      .expect(400);

    expect(await getBalance(app, user, contact.id)).toBe(-100);
  });

  it('recalculates balances on update (amount, type and contact changes)', async () => {
    const user = await registerUser(app);
    const contact = await createContact(app, user, 'C1', 1000);

    const tx = await authed(app, user)
      .post('/api/v1/transactions')
      .send({ type: 'income', amount: 300, date: '2026-07-01', contactId: contact.id })
      .expect(201);
    expect(await getBalance(app, user, contact.id)).toBe(700);

    await authed(app, user)
      .patch(`/api/v1/transactions/${tx.body.id}`)
      .send({ amount: 500 })
      .expect(200);
    expect(await getBalance(app, user, contact.id)).toBe(500);

    await authed(app, user)
      .patch(`/api/v1/transactions/${tx.body.id}`)
      .send({ type: 'other' })
      .expect(200);
    expect(await getBalance(app, user, contact.id)).toBe(1000);

    const second = await createContact(app, user, 'C2');
    await authed(app, user)
      .patch(`/api/v1/transactions/${tx.body.id}`)
      .send({ type: 'expense', contactId: second.id })
      .expect(200);
    expect(await getBalance(app, user, contact.id)).toBe(1000);
    expect(await getBalance(app, user, second.id)).toBe(500);
  });

  it('reverses the balance effect on delete', async () => {
    const user = await registerUser(app);
    const contact = await createContact(app, user, 'Del Contact');

    const tx = await authed(app, user)
      .post('/api/v1/transactions')
      .send({ type: 'expense', amount: 750, date: '2026-07-02', contactId: contact.id })
      .expect(201);
    expect(await getBalance(app, user, contact.id)).toBe(750);

    await authed(app, user).delete(`/api/v1/transactions/${tx.body.id}`).expect(204);
    expect(await getBalance(app, user, contact.id)).toBe(0);
  });

  it('links transactions to owned wagons only', async () => {
    const user = await registerUser(app);
    const other = await registerUser(app);
    const wagon = await authed(app, user)
      .post('/api/v1/wagons')
      .send({ name: 'Vaqon 676', buyVolume: 1, buyPrice: 1 })
      .expect(201);

    const tx = await authed(app, user)
      .post('/api/v1/transactions')
      .send({ type: 'other', amount: 10, date: '2026-07-03', wagonId: wagon.body.id })
      .expect(201);
    expect(tx.body.wagon.name).toBe('Vaqon 676');

    await authed(app, other)
      .post('/api/v1/transactions')
      .send({ type: 'other', amount: 10, date: '2026-07-03', wagonId: wagon.body.id })
      .expect(404);

    const contact = await createContact(app, user, 'NotYours');
    await authed(app, other)
      .post('/api/v1/transactions')
      .send({ type: 'income', amount: 10, date: '2026-07-03', contactId: contact.id })
      .expect(404);
  });

  it('filters by date range and paginates', async () => {
    const user = await registerUser(app);
    for (const [date, amount] of [
      ['2026-07-24', 450],
      ['2026-07-25', 100],
      ['2026-07-26', 2000],
      ['2026-07-27', 3000],
    ] as const) {
      await authed(app, user)
        .post('/api/v1/transactions')
        .send({ type: 'expense', amount, date })
        .expect(201);
    }

    const ranged = await authed(app, user)
      .get('/api/v1/transactions?from=2026-07-25&to=2026-07-26')
      .expect(200);
    expect(ranged.body.total).toBe(2);
    expect(ranged.body.items.map((t: { date: string }) => t.date).sort()).toEqual([
      '2026-07-25',
      '2026-07-26',
    ]);

    const paged = await authed(app, user)
      .get('/api/v1/transactions?page=2&limit=3')
      .expect(200);
    expect(paged.body.total).toBe(4);
    expect(paged.body.items).toHaveLength(1);
    expect(paged.body.totalPages).toBe(2);

    const exact = await authed(app, user)
      .get('/api/v1/transactions?date=2026-07-27')
      .expect(200);
    expect(exact.body.total).toBe(1);
    expect(exact.body.items[0].amount).toBe(3000);
  });

  it('summarises the month from cash movements only', async () => {
    const user = await registerUser(app);
    const contact = await createContact(app, user, 'Debtor');
    const entries = [
      { type: 'income', amount: 8000, date: '2026-07-27', affectsCash: true },
      { type: 'expense', amount: 10000, date: '2026-07-27', affectsCash: true },
      { type: 'income', amount: 2000, date: '2026-07-26', affectsCash: true },
      { type: 'expense', amount: 450, date: '2026-07-24', affectsCash: true },
      { type: 'income', amount: 1000, date: '2026-07-24', affectsCash: true },
      { type: 'income', amount: 99999, date: '2026-08-01', affectsCash: true },
      { type: 'expense', amount: 5000, date: '2026-07-24', contactId: contact.id },
    ];
    for (const entry of entries) {
      await authed(app, user).post('/api/v1/transactions').send(entry).expect(201);
    }

    const summary = await authed(app, user)
      .get('/api/v1/transactions/summary?year=2026&month=7')
      .expect(200);

    expect(summary.body.income).toBe(8000 + 2000 + 1000);
    expect(summary.body.expense).toBe(10450);
    expect(summary.body.net).toBe(550);
    expect(summary.body.days).toHaveLength(3);

    const day27 = summary.body.days.find((d: { date: string }) => d.date === '2026-07-27');
    expect(day27).toMatchObject({ income: 8000, expense: 10000, net: -2000, count: 2 });

    const day24 = summary.body.days.find((d: { date: string }) => d.date === '2026-07-24');
    expect(day24).toMatchObject({ income: 1000, expense: 450, net: 550, count: 2 });
  });

  it("deletes a settled contact's debt rows but keeps the cash it moved", async () => {
    const user = await registerUser(app);
    const contact = await createContact(app, user, 'Ephemeral');
    const other = await createContact(app, user, 'Survivor');

    const debt = await authed(app, user)
      .post('/api/v1/transactions')
      .send({ type: 'expense', amount: 100, date: '2026-07-10', contactId: contact.id })
      .expect(201);
    const paid = await authed(app, user)
      .post('/api/v1/transactions')
      .send({
        type: 'income',
        amount: 100,
        date: '2026-07-11',
        contactId: contact.id,
        affectsCash: true,
      })
      .expect(201);
    const paidWithNote = await authed(app, user)
      .post('/api/v1/transactions')
      .send({
        type: 'income',
        amount: 30,
        date: '2026-07-12',
        contactId: contact.id,
        affectsCash: true,
        description: 'qalıq',
      })
      .expect(201);
    await authed(app, user)
      .post('/api/v1/transactions')
      .send({ type: 'expense', amount: 30, date: '2026-07-12', contactId: contact.id })
      .expect(201);
    const unrelated = await authed(app, user)
      .post('/api/v1/transactions')
      .send({ type: 'income', amount: 70, date: '2026-07-10', contactId: other.id })
      .expect(201);
    expect(await getBalance(app, user, contact.id)).toBe(0);
    const cashBefore = await authed(app, user).get('/api/v1/transactions/cash').expect(200);
    expect(cashBefore.body.net).toBe(130);

    await authed(app, user).delete(`/api/v1/contacts/${contact.id}`).expect(204);

    await authed(app, user).get(`/api/v1/transactions/${debt.body.id}`).expect(404);
    await authed(app, user).get(`/api/v1/transactions/${unrelated.body.id}`).expect(200);
    const kept = await authed(app, user)
      .get(`/api/v1/transactions/${paid.body.id}`)
      .expect(200);
    expect(kept.body).toMatchObject({
      contactId: null,
      description: 'Ephemeral',
      affectsCash: true,
      cashAppliedAmount: 100,
      balanceAppliedAmount: null,
    });
    const keptWithNote = await authed(app, user)
      .get(`/api/v1/transactions/${paidWithNote.body.id}`)
      .expect(200);
    expect(keptWithNote.body.description).toBe('Ephemeral · qalıq');

    const cashAfter = await authed(app, user).get('/api/v1/transactions/cash').expect(200);
    expect(cashAfter.body.net).toBe(130);
    const summary = await authed(app, user)
      .get('/api/v1/transactions/summary?year=2026&month=7')
      .expect(200);
    expect(summary.body.income).toBe(130);
  });

  it('refuses to delete a contact whose balance is not zero', async () => {
    const user = await registerUser(app);
    const contact = await createContact(app, user, 'Still Owes', 250);

    await authed(app, user).delete(`/api/v1/contacts/${contact.id}`).expect(400);
    expect(await getBalance(app, user, contact.id)).toBe(250);
  });

  it('creates a transaction once per client id, even when the upload is retried', async () => {
    const user = await registerUser(app);
    const contact = await createContact(app, user, 'Retry');
    const id = randomUUID();
    const body = {
      id,
      type: 'expense',
      amount: 40,
      date: '2026-07-10',
      contactId: contact.id,
      affectsCash: true,
    };

    const first = await authed(app, user).post('/api/v1/transactions').send(body).expect(201);
    const second = await authed(app, user).post('/api/v1/transactions').send(body).expect(201);
    expect(first.body.id).toBe(id);
    expect(second.body.id).toBe(id);
    expect(await getBalance(app, user, contact.id)).toBe(40);
    const cash = await authed(app, user).get('/api/v1/transactions/cash').expect(200);
    expect(cash.body.net).toBe(-40);

    const stranger = await registerUser(app);
    await authed(app, stranger)
      .post('/api/v1/transactions')
      .send({ ...body, contactId: undefined })
      .expect(409);
  });

  it('resolves contactName on update, creating the contact when new', async () => {
    const user = await registerUser(app);
    const original = await createContact(app, user, 'Original');
    const tx = await authed(app, user)
      .post('/api/v1/transactions')
      .send({ type: 'income', amount: 500, date: '2026-07-11', contactId: original.id })
      .expect(201);

    const before = await authed(app, user)
      .get(`/api/v1/contacts/${original.id}`)
      .expect(200);
    expect(before.body.owesUs).toBe(-500);

    const moved = await authed(app, user)
      .patch(`/api/v1/transactions/${tx.body.id}`)
      .send({ contactName: 'Brand New' })
      .expect(200);
    expect(moved.body.contact.name).toBe('Brand New');

    const after = await authed(app, user)
      .get(`/api/v1/contacts/${original.id}`)
      .expect(200);
    expect(after.body.owesUs).toBe(0);

    const created = await authed(app, user)
      .get(`/api/v1/contacts/${moved.body.contact.id}`)
      .expect(200);
    expect(created.body.owesUs).toBe(-500);
  });

  it('deleting a transaction reverses the balance it applied', async () => {
    const user = await registerUser(app);
    const contact = await createContact(app, user, 'Reversible');
    const tx = await authed(app, user)
      .post('/api/v1/transactions')
      .send({ type: 'expense', amount: 320, date: '2026-07-12', contactId: contact.id })
      .expect(201);

    const owed = await authed(app, user).get(`/api/v1/contacts/${contact.id}`).expect(200);
    expect(owed.body.owesUs).toBe(320);

    await authed(app, user).delete(`/api/v1/transactions/${tx.body.id}`).expect(204);

    const settled = await authed(app, user)
      .get(`/api/v1/contacts/${contact.id}`)
      .expect(200);
    expect(settled.body.owesUs).toBe(0);
    expect(settled.body.name).toBe('Reversible');
  });

  it('leaves the till untouched by debt operations', async () => {
    const fresh = await registerUser(app);
    const contact = await createContact(app, fresh, 'Kassa');

    await authed(app, fresh)
      .post('/api/v1/transactions')
      .send({ type: 'income', amount: 5000, date: '2025-11-03', contactId: contact.id })
      .expect(201);
    await authed(app, fresh)
      .post('/api/v1/transactions')
      .send({ type: 'expense', amount: 1200, date: '2026-01-19', contactId: contact.id })
      .expect(201);

    const cash = await authed(app, fresh).get('/api/v1/transactions/cash').expect(200);
    expect(cash.body).toMatchObject({ income: 0, expense: 0, net: 0 });
  });

  it('moves the till only for operations marked as till operations', async () => {
    const fresh = await registerUser(app);
    const contact = await createContact(app, fresh, 'Kassa');

    const taken = await authed(app, fresh)
      .post('/api/v1/transactions')
      .send({
        type: 'income',
        amount: 5000,
        date: '2026-09-28',
        contactId: contact.id,
        affectsCash: true,
      })
      .expect(201);
    expect(taken.body.affectsCash).toBe(true);
    expect(taken.body.cashAppliedAmount).toBe(5000);

    await authed(app, fresh)
      .post('/api/v1/transactions')
      .send({
        type: 'expense',
        amount: 1200,
        date: '2026-09-28',
        contactId: contact.id,
        affectsCash: true,
      })
      .expect(201);

    const cash = await authed(app, fresh).get('/api/v1/transactions/cash').expect(200);
    expect(cash.body).toMatchObject({ income: 5000, expense: 1200, net: 3800 });

    const dropped = await authed(app, fresh)
      .patch(`/api/v1/transactions/${taken.body.id}/cash`)
      .send({ affectsCash: false })
      .expect(200);
    expect(dropped.body.affectsCash).toBe(false);
    expect(dropped.body.cashAppliedAmount).toBeNull();
    expect(dropped.body.amount).toBe(5000);

    const after = await authed(app, fresh).get('/api/v1/transactions/cash').expect(200);
    expect(after.body.net).toBe(-1200);

    await authed(app, fresh)
      .patch(`/api/v1/transactions/${taken.body.id}/cash`)
      .send({ affectsCash: true })
      .expect(200);
    expect(
      (await authed(app, fresh).get('/api/v1/transactions/cash')).body.net,
    ).toBe(3800);
  });

  it('records a till-only entry with no contact and no debt', async () => {
    const fresh = await registerUser(app);
    const entry = await authed(app, fresh)
      .post('/api/v1/transactions')
      .send({
        type: 'expense',
        amount: 75,
        date: '2026-09-28',
        description: 'Yanacaq',
        affectsBalance: false,
        affectsCash: true,
      })
      .expect(201);
    expect(entry.body.contact).toBeNull();
    expect(entry.body.balanceAppliedAmount).toBeNull();
    expect(entry.body.cashAppliedAmount).toBe(-75);

    expect((await authed(app, fresh).get('/api/v1/transactions/cash')).body.net).toBe(-75);
    const summary = await authed(app, fresh).get('/api/v1/contacts/summary').expect(200);
    expect(summary.body.count).toBe(0);
  });

  it('takes the till effect away with the transaction', async () => {
    const fresh = await registerUser(app);
    const entry = await authed(app, fresh)
      .post('/api/v1/transactions')
      .send({
        type: 'income',
        amount: 900,
        date: '2026-09-28',
        affectsBalance: false,
        affectsCash: true,
      })
      .expect(201);
    expect((await authed(app, fresh).get('/api/v1/transactions/cash')).body.net).toBe(900);

    await authed(app, fresh).delete(`/api/v1/transactions/${entry.body.id}`).expect(204);
    expect((await authed(app, fresh).get('/api/v1/transactions/cash')).body.net).toBe(0);
  });

  it('lists till operations separately', async () => {
    const fresh = await registerUser(app);
    const contact = await createContact(app, fresh, 'Kassa');
    await authed(app, fresh)
      .post('/api/v1/transactions')
      .send({ type: 'income', amount: 10, date: '2026-09-28', contactId: contact.id })
      .expect(201);
    await authed(app, fresh)
      .post('/api/v1/transactions')
      .send({
        type: 'income',
        amount: 20,
        date: '2026-09-28',
        contactId: contact.id,
        affectsCash: true,
      })
      .expect(201);

    const inTill = await authed(app, fresh)
      .get('/api/v1/transactions?affectsCash=true')
      .expect(200);
    expect(inTill.body.items).toHaveLength(1);
    expect(inTill.body.items[0].amount).toBe(20);
  });

  it('starts the till at zero for a new user', async () => {
    const fresh = await registerUser(app);
    const cash = await authed(app, fresh).get('/api/v1/transactions/cash').expect(200);
    expect(cash.body).toMatchObject({ income: 0, expense: 0, net: 0 });
  });

  it('has the b-tree index on (user_id, date)', async () => {
    const dataSource = app.get(DataSource);
    const rows = await dataSource.query<{ indexdef: string }[]>(
      `SELECT indexdef FROM pg_indexes
       WHERE tablename = 'transactions' AND indexname = 'idx_transactions_user_date'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].indexdef).toContain('USING btree (user_id, date)');
  });

  it('searches by name, description, amount and date with folded letters', async () => {
    const user = await registerUser(app);
    const create = (body: Record<string, unknown>) =>
      authed(app, user).post('/api/v1/transactions').send(body).expect(201);
    await create({ type: 'expense', amount: 1500.5, date: '2026-11-03', contactName: 'Əli Şükürov' });
    await create({
      type: 'income',
      amount: 720,
      date: '2026-12-01',
      contactName: 'Rəhman',
      description: 'Çay pulu',
    });
    await create({ type: 'expense', amount: 99, date: '2026-12-15', contactName: 'Zaur' });

    const search = async (q: string) => {
      const response = await authed(app, user)
        .get('/api/v1/transactions')
        .query({ search: q })
        .expect(200);
      return (response.body.items as { amount: number }[]).map((tx) => tx.amount).sort();
    };

    expect(await search('eli sukur')).toEqual([1500.5]);
    expect(await search('ÇAY')).toEqual([720]);
    expect(await search('1500,50')).toEqual([1500.5]);
    expect(await search('01.12.2026')).toEqual([720]);
    expect(await search('2026-12|zzz')).toEqual([720, 99]);
    expect(await search('rehman cay')).toEqual([720]);
    expect(await search('rehman zaur')).toEqual([]);
    expect(await search('100%')).toEqual([]);
  });
});
