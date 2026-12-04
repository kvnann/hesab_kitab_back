import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager, ObjectLiteral, Repository } from 'typeorm';
import { WagonStatus } from '../../common/enums';
import { encryptedTransformer } from '../../common/transformers/encrypted.transformer';
import { add, money } from '../../common/utils/decimal.util';
import { Contact } from '../contacts/entities/contact.entity';
import { Transaction } from '../transactions/entities/transaction.entity';
import { User } from '../users/entities/user.entity';
import { Wagon } from '../wagons/entities/wagon.entity';
import { BACKUP_FORMAT, BACKUP_VERSION, parseBackup } from './backup.format';

export interface BackupSummary {
  cash: number;
  theyOweUs: number;
  weOweThem: number;
  openWagons: number;
  closedWagons: number;
  firstOperationDate: string | null;
  lastOperationDate: string | null;
}

export interface BackupHistoryEntry {
  id: string;
  at: string;
  table: string;
  operation: string;
  rowId: string;
  changed: string[] | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  requestId: string | null;
  appVersion: string | null;
}

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  user: {
    id: string;
    username: string;
    fullName: string;
    note: string | null;
    createdAt: Date | undefined;
  };
  summary: BackupSummary;
  contacts: Contact[];
  wagons: Wagon[];
  transactions: Transaction[];
  counts: {
    contacts: number;
    wagons: number;
    transactions: number;
    historyEntries: number;
  };
  history: {
    days: number;
    since: string;
    truncated: boolean;
    entries: BackupHistoryEntry[];
  };
}

export interface RestoreResult {
  contacts: number;
  wagons: number;
  transactions: number;
}

const INSERT_CHUNK = 500;
export const HISTORY_DAYS = 31;
export const HISTORY_MAX_ENTRIES = 5000;

interface AuditRow {
  id: string;
  occurred_at: Date;
  table_name: string;
  operation: string;
  row_id: string;
  changed: string[] | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  request_id: string | null;
  app_version: string | null;
}

function readablePhone(
  snapshot: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!snapshot || typeof snapshot.phone !== 'string') return snapshot;
  let phone: string | null;
  try {
    phone = encryptedTransformer.from(snapshot.phone);
  } catch {
    phone = null;
  }
  return { ...snapshot, phone };
}

@Injectable()
export class BackupService {
  constructor(private readonly dataSource: DataSource) {}

  async export(userId: string): Promise<BackupFile> {
    const user = await this.dataSource.getRepository(User).findOneBy({ id: userId });
    if (!user) throw new NotFoundException('User not found');

    const [contacts, wagons, transactions] = await Promise.all([
      this.dataSource.getRepository(Contact).find({
        where: { userId },
        order: { name: 'ASC' },
      }),
      this.dataSource.getRepository(Wagon).find({
        where: { userId },
        order: { createdAt: 'ASC' },
      }),
      this.dataSource.getRepository(Transaction).find({
        where: { userId },
        order: { date: 'ASC', createdAt: 'ASC' },
      }),
    ]);

    const history = await this.recentHistory(userId);

    return {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      user: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        note: user.note,
        createdAt: user.createdAt,
      },
      summary: summarize(contacts, wagons, transactions),
      contacts,
      wagons,
      transactions,
      counts: {
        contacts: contacts.length,
        wagons: wagons.length,
        transactions: transactions.length,
        historyEntries: history.entries.length,
      },
      history,
    };
  }

  /**
   * The account's own change history (audit_logs) for the last HISTORY_DAYS,
   * newest first: what was created, edited or deleted, with the row before and
   * after. A daily backup file therefore also holds rows deleted since the
   * previous one. Phones are decrypted, as they are in `contacts`.
   */
  private async recentHistory(userId: string): Promise<BackupFile['history']> {
    const since = new Date(Date.now() - HISTORY_DAYS * 24 * 60 * 60 * 1000);
    const rows = await this.dataSource.query<AuditRow[]>(
      `SELECT "id", "occurred_at", "table_name", "operation", "row_id", "changed",
              "before", "after", "request_id", "context" ->> 'appVersion' AS "app_version"
       FROM "audit_logs"
       WHERE "user_id" = $1
         AND "table_name" IN ('contacts', 'wagons', 'transactions')
         AND "occurred_at" >= $2
       ORDER BY "id" DESC
       LIMIT $3`,
      [userId, since, HISTORY_MAX_ENTRIES + 1],
    );
    const truncated = rows.length > HISTORY_MAX_ENTRIES;
    return {
      days: HISTORY_DAYS,
      since: since.toISOString(),
      truncated,
      entries: rows.slice(0, HISTORY_MAX_ENTRIES).map((row) => ({
        id: String(row.id),
        at: new Date(row.occurred_at).toISOString(),
        table: row.table_name,
        operation: row.operation,
        rowId: row.row_id,
        changed: row.changed,
        before: row.table_name === 'contacts' ? readablePhone(row.before) : row.before,
        after: row.table_name === 'contacts' ? readablePhone(row.after) : row.after,
        requestId: row.request_id,
        appVersion: row.app_version,
      })),
    };
  }

  /**
   * Loads an exported backup into the caller's account. Only an empty account can
   * be restored into, so this never overwrites or merges with existing data.
   *
   * Records get new ids (the originals may still exist in another account), and
   * every stored applied amount is copied as is, so balances and Kassa come back
   * exactly as they were exported, with nothing recomputed.
   */
  async restore(userId: string, body: unknown): Promise<RestoreResult> {
    const backup = parseBackup(body);

    return this.dataSource.transaction(async (manager) => {
      const user = await manager
        .getRepository(User)
        .createQueryBuilder('user')
        .setLock('pessimistic_write')
        .where('user.id = :userId', { userId })
        .getOne();
      if (!user) throw new NotFoundException('User not found');
      await this.assertEmpty(manager, userId);

      const contactIds = new Map(backup.contacts.map((c) => [c.id, randomUUID()]));
      const wagonIds = new Map(backup.wagons.map((w) => [w.id, randomUUID()]));
      const newId = (map: Map<string, string>, id: string | null): string | null =>
        id === null ? null : (map.get(id) ?? null);

      await insertChunked(
        manager.getRepository(Contact),
        backup.contacts.map(({ id, ...contact }) => ({
          ...contact,
          id: contactIds.get(id),
          userId,
        })),
      );
      await insertChunked(
        manager.getRepository(Wagon),
        backup.wagons.map(({ id, boughtFromContactId, soldToContactId, ...wagon }) => ({
          ...wagon,
          id: wagonIds.get(id),
          userId,
          boughtFromContactId: newId(contactIds, boughtFromContactId),
          soldToContactId: newId(contactIds, soldToContactId),
        })),
      );
      await insertChunked(
        manager.getRepository(Transaction),
        backup.transactions.map(({ id: _id, contactId, wagonId, ...transaction }) => ({
          ...transaction,
          userId,
          contactId: newId(contactIds, contactId),
          wagonId: newId(wagonIds, wagonId),
        })),
      );

      return {
        contacts: backup.contacts.length,
        wagons: backup.wagons.length,
        transactions: backup.transactions.length,
      };
    });
  }

  private async assertEmpty(manager: EntityManager, userId: string): Promise<void> {
    const hasContacts = await manager.getRepository(Contact).existsBy({ userId });
    const hasWagons = await manager.getRepository(Wagon).existsBy({ userId });
    const hasTransactions = await manager.getRepository(Transaction).existsBy({ userId });
    if (hasContacts || hasWagons || hasTransactions) {
      throw new ConflictException(
        'A backup can only be restored into an empty account. ' +
          'This account already has contacts, wagons or operations.',
      );
    }
  }
}

async function insertChunked<T extends ObjectLiteral>(
  repository: Repository<T>,
  records: Partial<T>[],
): Promise<void> {
  for (let start = 0; start < records.length; start += INSERT_CHUNK) {
    const chunk = records.slice(start, start + INSERT_CHUNK);
    await repository.save(chunk.map((record) => repository.create(record as T)));
  }
}

function summarize(
  contacts: Contact[],
  wagons: Wagon[],
  transactions: Transaction[],
): BackupSummary {
  let cash = 0;
  for (const transaction of transactions) {
    if (transaction.cashAppliedAmount !== null)
      cash = add(cash, transaction.cashAppliedAmount);
  }
  let theyOweUs = 0;
  let weOweThem = 0;
  for (const contact of contacts) {
    if (contact.owesUs > 0) theyOweUs = add(theyOweUs, contact.owesUs);
    if (contact.owesUs < 0) weOweThem = add(weOweThem, -contact.owesUs);
  }
  const dates = transactions.map((transaction) => transaction.date).sort();
  return {
    cash: money(cash),
    theyOweUs: money(theyOweUs),
    weOweThem: money(weOweThem),
    openWagons: wagons.filter((wagon) => wagon.status === WagonStatus.OPEN).length,
    closedWagons: wagons.filter((wagon) => wagon.status === WagonStatus.CLOSED).length,
    firstOperationDate: dates[0] ?? null,
    lastOperationDate: dates[dates.length - 1] ?? null,
  };
}
