import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { OwingDirection } from '../../common/enums';
import { money } from '../../common/utils/decimal.util';
import { Transaction } from '../transactions/entities/transaction.entity';
import { Wagon } from '../wagons/entities/wagon.entity';
import { CreateContactDto, UpdateContactDto } from './dto/contact.dto';
import { Contact } from './entities/contact.entity';

export interface ContactsSummary {
  receivable: number;
  payable: number;
  net: number;
  count: number;
}

export interface ContactTotals {
  gave: number;
  received: number;
}

@Injectable()
export class ContactsService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Contact)
    private readonly contactsRepository: Repository<Contact>,
  ) {}

  async create(userId: string, dto: CreateContactDto): Promise<Contact> {
    const direction = dto.direction ?? OwingDirection.OWES_US;
    const balance = money(dto.initialBalance ?? 0);
    const owesUs = direction === OwingDirection.OWES_US ? balance : -balance;

    return this.contactsRepository.save(
      this.contactsRepository.create({
        userId,
        name: this.requireName(dto.name),
        phone: dto.phone ?? null,
        owesUs,
        description: dto.description ?? null,
      }),
    );
  }

  async findAll(userId: string): Promise<Contact[]> {
    return this.contactsRepository
      .createQueryBuilder('contact')
      .where('contact.user_id = :userId', { userId })
      .orderBy('lower(contact.name)', 'ASC')
      .getMany();
  }

  async summary(userId: string): Promise<ContactsSummary> {
    const raw = await this.contactsRepository
      .createQueryBuilder('contact')
      .select(
        'COALESCE(SUM(contact.owes_us) FILTER (WHERE contact.owes_us > 0), 0)',
        'receivable',
      )
      .addSelect(
        'COALESCE(SUM(contact.owes_us) FILTER (WHERE contact.owes_us < 0), 0)',
        'payable',
      )
      .addSelect('COUNT(*)', 'count')
      .where('contact.user_id = :userId', { userId })
      .getRawOne<{ receivable: string; payable: string; count: string }>();

    const receivable = money(raw?.receivable ?? 0);
    const payable = money(raw?.payable ?? 0);
    return {
      receivable,
      payable,
      net: money(receivable + payable),
      count: parseInt(raw?.count ?? '0', 10),
    };
  }

  async findOne(userId: string, id: string): Promise<Contact> {
    const contact = await this.contactsRepository.findOneBy({ id, userId });
    if (!contact) throw new NotFoundException('Contact not found');
    return contact;
  }

  /**
   * Lifetime "we gave" / "we received" totals for one contact, summed over every
   * ledger row server-side so the app can page the transaction list without the
   * totals depending on which pages happen to be loaded. The signed amount mirrors
   * the app's ledger sign: wagon buy rows are negative, sell/customs positive, and
   * manual rows use the stored applied balance delta.
   */
  async totals(userId: string, id: string): Promise<ContactTotals> {
    await this.findOne(userId, id);
    const signed = `CASE
      WHEN t.source = 'wagon' THEN CASE
        WHEN t.wagon_side = 'buy' THEN -t.amount
        WHEN t.wagon_side IN ('sell', 'customs') THEN t.amount
        WHEN t.type = 'income' THEN -t.amount
        ELSE t.amount
      END
      ELSE COALESCE(t.balance_applied_amount, 0)
    END`;
    const raw = await this.dataSource
      .createQueryBuilder()
      .from(Transaction, 't')
      .select(`COALESCE(SUM(${signed}) FILTER (WHERE ${signed} > 0), 0)`, 'gave')
      .addSelect(`COALESCE(-SUM(${signed}) FILTER (WHERE ${signed} < 0), 0)`, 'received')
      .where('t.user_id = :userId', { userId })
      .andWhere('t.contact_id = :id', { id })
      .getRawOne<{ gave: string; received: string }>();

    return { gave: money(raw?.gave ?? 0), received: money(raw?.received ?? 0) };
  }

  async update(userId: string, id: string, dto: UpdateContactDto): Promise<Contact> {
    const contact = await this.findOne(userId, id);
    if (dto.name !== undefined) contact.name = this.requireName(dto.name);
    if (dto.phone !== undefined) contact.phone = dto.phone;
    if (dto.description !== undefined) contact.description = dto.description;
    return this.contactsRepository.save(contact);
  }

  private requireName(name: string): string {
    const trimmed = name.trim();
    if (!trimmed) throw new BadRequestException('Contact name must not be blank');
    return trimmed;
  }

  /**
   * Deletes a settled contact. Debt-only rows go with it, but rows that moved cash
   * stay in Kassa: the money really changed hands. They are unlinked and keep the
   * contact's name in their note so they still say who it was.
   */
  async remove(userId: string, id: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const contact = await manager
        .getRepository(Contact)
        .createQueryBuilder('contact')
        .setLock('pessimistic_write')
        .where('contact.id = :id AND contact.user_id = :userId', { id, userId })
        .getOne();
      if (!contact) throw new NotFoundException('Contact not found');
      if (Number(contact.owesUs) !== 0) {
        throw new BadRequestException(
          'Only a contact with a zero balance can be deleted. Reset the balance first.',
        );
      }

      await manager.query(
        `UPDATE "transactions"
            SET "contact_id" = NULL,
                "balance_applied_amount" = NULL,
                "description" = CASE
                  WHEN "source" = 'wagon' THEN "description"
                  WHEN COALESCE(btrim("description"), '') = '' THEN $3
                  ELSE $3 || ' · ' || "description"
                END
          WHERE "user_id" = $1 AND "contact_id" = $2 AND "cash_applied_amount" IS NOT NULL`,
        [userId, id, contact.name],
      );
      await manager.getRepository(Transaction).delete({ userId, contactId: id });

      const wagons = manager.getRepository(Wagon);
      await wagons.update({ userId, boughtFromContactId: id }, { buyAppliedAmount: null });
      await wagons.update({ userId, soldToContactId: id }, { sellAppliedAmount: null });

      await manager.getRepository(Contact).delete({ id, userId });
    });
  }
}
