import { BadRequestException, Injectable } from '@nestjs/common';
import { EntityManager, In } from 'typeorm';
import { add } from '../../common/utils/decimal.util';
import { Contact } from './entities/contact.entity';

@Injectable()
export class ContactLedgerService {
  async lockContact(
    manager: EntityManager,
    userId: string,
    contactId: string,
  ): Promise<Contact | null> {
    return manager
      .getRepository(Contact)
      .createQueryBuilder('contact')
      .setLock('pessimistic_write')
      .where('contact.id = :contactId', { contactId })
      .andWhere('contact.user_id = :userId', { userId })
      .getOne();
  }

  /**
   * Locks several contacts at once, always in id order, so two transactions that
   * touch the same pair of contacts cannot deadlock by locking them in opposite
   * orders. Call it before any per-contact lock in the same DB transaction.
   */
  async lockContacts(
    manager: EntityManager,
    userId: string,
    contactIds: (string | null | undefined)[],
  ): Promise<void> {
    const ids = [...new Set(contactIds.filter((id): id is string => Boolean(id)))].sort();
    if (ids.length === 0) return;
    await manager
      .getRepository(Contact)
      .createQueryBuilder('contact')
      .setLock('pessimistic_write')
      .where({ id: In(ids), userId })
      .orderBy('contact.id', 'ASC')
      .getMany();
  }

  async findOrCreateByName(
    manager: EntityManager,
    userId: string,
    name: string,
  ): Promise<Contact> {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new BadRequestException('Contact name must not be blank');
    }
    const repo = manager.getRepository(Contact);
    const existing = await repo
      .createQueryBuilder('contact')
      .setLock('pessimistic_write')
      .where('contact.user_id = :userId', { userId })
      .andWhere('lower(contact.name) = lower(:name)', { name: trimmed })
      .getOne();
    if (existing) return existing;

    return repo.save(repo.create({ userId, name: trimmed, owesUs: 0 }));
  }

  async applyDelta(
    manager: EntityManager,
    contact: Contact,
    delta: number,
  ): Promise<void> {
    if (delta === 0) return;
    contact.owesUs = add(contact.owesUs, delta);
    await manager.getRepository(Contact).save(contact);
  }
}
