import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager, ObjectLiteral, Repository } from 'typeorm';
import { Contact } from '../contacts/entities/contact.entity';
import { Transaction } from '../transactions/entities/transaction.entity';
import { User } from '../users/entities/user.entity';
import { Wagon } from '../wagons/entities/wagon.entity';
import { BACKUP_FORMAT, BACKUP_VERSION, parseBackup } from './backup.format';

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  user: { username: string; fullName: string; note: string | null };
  contacts: Contact[];
  wagons: Wagon[];
  transactions: Transaction[];
  counts: { contacts: number; wagons: number; transactions: number };
}

export interface RestoreResult {
  contacts: number;
  wagons: number;
  transactions: number;
}

const INSERT_CHUNK = 500;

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

    return {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      user: { username: user.username, fullName: user.fullName, note: user.note },
      contacts,
      wagons,
      transactions,
      counts: {
        contacts: contacts.length,
        wagons: wagons.length,
        transactions: transactions.length,
      },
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
