import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import {
  TransactionSource,
  TransactionType,
  WagonLocation,
  WagonSide,
  WagonStatus,
} from '../../common/enums';
import { createOnce } from '../../common/utils/client-id.util';
import { todayIso } from '../../common/utils/date.util';
import { buyTotal, sellTotal } from '../../common/utils/decimal.util';
import { ContactLedgerService } from '../contacts/contact-ledger.service';
import { Transaction } from '../transactions/entities/transaction.entity';
import { CreateWagonDto, ListWagonsDto, UpdateWagonDto } from './dto/wagon.dto';
import { Wagon } from './entities/wagon.entity';

@Injectable()
export class WagonsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly ledger: ContactLedgerService,
    @InjectRepository(Wagon)
    private readonly wagonsRepository: Repository<Wagon>,
  ) {}

  async create(userId: string, dto: CreateWagonDto): Promise<Wagon> {
    this.assertSidePairs(dto.buyVolume ?? null, dto.buyPrice ?? null, dto.sellVolume ?? null, dto.sellPrice ?? null);

    return createOnce({
      userId,
      clientId: dto.id,
      ownerOf: async (id) => {
        const row = await this.wagonsRepository.findOne({
          where: { id },
          select: { id: true, userId: true },
        });
        return row?.userId ?? null;
      },
      load: (id) => this.findOne(userId, id),
      create: () => this.insert(userId, dto),
    });
  }

  private async insert(userId: string, dto: CreateWagonDto): Promise<Wagon> {
    const wagonId = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(Wagon);
      const wagon = repo.create({
        ...(dto.id ? { id: dto.id } : {}),
        userId,
        name: dto.name.trim(),
        status: dto.status,
        buyVolume: dto.buyVolume ?? null,
        buyPrice: dto.buyPrice ?? null,
        sellVolume: dto.sellVolume ?? null,
        sellPrice: dto.sellPrice ?? null,
        buyThroughCash: dto.buyThroughCash ?? false,
        sellThroughCash: dto.sellThroughCash ?? false,
        customsThroughCash: dto.customsThroughCash ?? true,
        location: dto.location ?? undefined,
        locationDates: { [dto.location ?? WagonLocation.RUSSIA]: todayIso() },
        archivedAt: dto.status === WagonStatus.CLOSED ? new Date() : null,
        description: dto.description ?? null,
      });

      if (this.hasBuySide(wagon) && dto.boughtFrom) {
        const contact = await this.ledger.findOrCreateByName(
          manager,
          userId,
          dto.boughtFrom,
        );
        wagon.boughtFromContactId = contact.id;
        if (dto.applyBuyToBalance !== false) {
          const delta = -buyTotal(wagon.buyVolume as number, wagon.buyPrice as number);
          await this.ledger.applyDelta(manager, contact, delta);
          wagon.buyAppliedAmount = delta;
        }
      }

      if (this.hasSellSide(wagon) && dto.soldTo) {
        const contact = await this.ledger.findOrCreateByName(manager, userId, dto.soldTo);
        wagon.soldToContactId = contact.id;
        if (dto.applySellToBalance !== false) {
          const delta = sellTotal(wagon.sellVolume as number, wagon.sellPrice as number);
          await this.ledger.applyDelta(manager, contact, delta);
          wagon.sellAppliedAmount = delta;
        }
      }

      wagon.customsExpense = dto.customsExpense ?? null;
      const saved = await repo.save(wagon);
      await this.syncSideTransaction(manager, userId, saved, 'buy');
      await this.syncSideTransaction(manager, userId, saved, 'sell');
      await this.syncSideTransaction(manager, userId, saved, 'customs');
      return saved.id;
    });

    return this.findOne(userId, wagonId);
  }

  async findAll(userId: string, filter: ListWagonsDto): Promise<Wagon[]> {
    const qb = this.wagonsRepository
      .createQueryBuilder('wagon')
      .leftJoinAndSelect('wagon.boughtFrom', 'boughtFrom')
      .leftJoinAndSelect('wagon.soldTo', 'soldTo')
      .where('wagon.user_id = :userId', { userId });

    if (filter.status) qb.andWhere('wagon.status = :status', { status: filter.status });

    if (filter.status === WagonStatus.CLOSED) {
      qb.orderBy('wagon.archived_at', 'DESC', 'NULLS LAST').addOrderBy(
        'wagon.created_at',
        'DESC',
      );
    } else {
      qb.orderBy('wagon.created_at', 'ASC');
    }

    return qb.getMany();
  }

  async findOne(userId: string, id: string): Promise<Wagon> {
    const wagon = await this.wagonsRepository.findOne({
      where: { id, userId },
      relations: { boughtFrom: true, soldTo: true },
    });
    if (!wagon) throw new NotFoundException('Wagon not found');
    return wagon;
  }

  async update(userId: string, id: string, dto: UpdateWagonDto): Promise<Wagon> {
    await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(Wagon);
      const wagon = await repo
        .createQueryBuilder('wagon')
        .setLock('pessimistic_write')
        .where('wagon.id = :id AND wagon.user_id = :userId', { id, userId })
        .getOne();
      if (!wagon) throw new NotFoundException('Wagon not found');

      if (!this.touchesBalance(dto)) {
        const renamed = dto.name !== undefined && dto.name.trim() !== wagon.name;
        if (dto.name !== undefined) wagon.name = dto.name.trim();
        if (dto.status !== undefined) this.applyStatus(wagon, dto.status);
        if (dto.location !== undefined) this.applyLocation(wagon, dto.location);
        if (dto.description !== undefined) wagon.description = dto.description;
        if (dto.buyThroughCash !== undefined) wagon.buyThroughCash = dto.buyThroughCash;
        if (dto.sellThroughCash !== undefined) {
          wagon.sellThroughCash = dto.sellThroughCash;
        }
        if (dto.customsThroughCash !== undefined) {
          wagon.customsThroughCash = dto.customsThroughCash;
        }
        await repo.save(wagon);
        if (
          renamed ||
          dto.buyThroughCash !== undefined ||
          dto.sellThroughCash !== undefined ||
          dto.customsThroughCash !== undefined
        ) {
          await this.syncSideTransaction(manager, userId, wagon, 'buy');
          await this.syncSideTransaction(manager, userId, wagon, 'sell');
          await this.syncSideTransaction(manager, userId, wagon, 'customs');
        }
        return;
      }

      await this.ledger.lockContacts(manager, userId, [
        wagon.boughtFromContactId,
        wagon.soldToContactId,
      ]);
      const hadBuySide = this.hasBuySide(wagon);
      const hadSellSide = this.hasSellSide(wagon);
      const hadBuyContact = wagon.boughtFromContactId !== null;
      const hadSellContact = wagon.soldToContactId !== null;

      await this.reverseSide(manager, userId, wagon, 'buy');
      await this.reverseSide(manager, userId, wagon, 'sell');

      if (dto.name !== undefined) wagon.name = dto.name.trim();
      if (dto.status !== undefined) this.applyStatus(wagon, dto.status);
      if (dto.location !== undefined) this.applyLocation(wagon, dto.location);
      if (dto.description !== undefined) wagon.description = dto.description;
      if (dto.buyThroughCash !== undefined) wagon.buyThroughCash = dto.buyThroughCash;
      if (dto.sellThroughCash !== undefined) wagon.sellThroughCash = dto.sellThroughCash;

      const wasBuyApplied = wagon.buyAppliedAmount !== null;
      const wasSellApplied = wagon.sellAppliedAmount !== null;
      wagon.buyAppliedAmount = null;
      wagon.sellAppliedAmount = null;

      if (dto.buyVolume === null || dto.buyPrice === null) {
        wagon.buyVolume = null;
        wagon.buyPrice = null;
        wagon.boughtFromContactId = null;
      } else {
        if (dto.buyVolume !== undefined) wagon.buyVolume = dto.buyVolume;
        if (dto.buyPrice !== undefined) wagon.buyPrice = dto.buyPrice;
      }
      if (dto.boughtFrom === null) {
        wagon.boughtFromContactId = null;
      } else if (dto.boughtFrom !== undefined) {
        const contact = await this.ledger.findOrCreateByName(
          manager,
          userId,
          dto.boughtFrom,
        );
        wagon.boughtFromContactId = contact.id;
      }

      if (dto.sellVolume === null || dto.sellPrice === null) {
        wagon.sellVolume = null;
        wagon.sellPrice = null;
        wagon.soldToContactId = null;
      } else {
        if (dto.sellVolume !== undefined) wagon.sellVolume = dto.sellVolume;
        if (dto.sellPrice !== undefined) wagon.sellPrice = dto.sellPrice;
      }
      if (dto.soldTo === null) {
        wagon.soldToContactId = null;
      } else if (dto.soldTo !== undefined) {
        const contact = await this.ledger.findOrCreateByName(manager, userId, dto.soldTo);
        wagon.soldToContactId = contact.id;
      }

      this.assertSidePairs(
        wagon.buyVolume,
        wagon.buyPrice,
        wagon.sellVolume,
        wagon.sellPrice,
      );

      if (dto.customsExpense !== undefined) {
        wagon.customsExpense = dto.customsExpense;
      }
      if (!wagon.customsExpense) wagon.customsExpense = null;
      if (dto.customsThroughCash !== undefined) {
        wagon.customsThroughCash = dto.customsThroughCash;
      }

      const applyBuy =
        dto.applyBuyToBalance ?? (hadBuySide && hadBuyContact ? wasBuyApplied : true);
      if (this.hasBuySide(wagon) && wagon.boughtFromContactId && applyBuy) {
        const contact = await this.ledger.lockContact(
          manager,
          userId,
          wagon.boughtFromContactId,
        );
        if (contact) {
          const delta = -buyTotal(wagon.buyVolume as number, wagon.buyPrice as number);
          await this.ledger.applyDelta(manager, contact, delta);
          wagon.buyAppliedAmount = delta;
        }
      }

      const applySell =
        dto.applySellToBalance ?? (hadSellSide && hadSellContact ? wasSellApplied : true);
      if (this.hasSellSide(wagon) && wagon.soldToContactId && applySell) {
        const contact = await this.ledger.lockContact(
          manager,
          userId,
          wagon.soldToContactId,
        );
        if (contact) {
          const delta = sellTotal(wagon.sellVolume as number, wagon.sellPrice as number);
          await this.ledger.applyDelta(manager, contact, delta);
          wagon.sellAppliedAmount = delta;
        }
      }

      await repo.save(wagon);
      await this.syncSideTransaction(manager, userId, wagon, 'buy');
      await this.syncSideTransaction(manager, userId, wagon, 'sell');
      await this.syncSideTransaction(manager, userId, wagon, 'customs');
    });

    return this.findOne(userId, id);
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(Wagon);
      const wagon = await repo
        .createQueryBuilder('wagon')
        .setLock('pessimistic_write')
        .where('wagon.id = :id AND wagon.user_id = :userId', { id, userId })
        .getOne();
      if (!wagon) throw new NotFoundException('Wagon not found');
      await this.ledger.lockContacts(manager, userId, [
        wagon.boughtFromContactId,
        wagon.soldToContactId,
      ]);

      await this.reverseSide(manager, userId, wagon, 'buy');
      await this.reverseSide(manager, userId, wagon, 'sell');
      await manager.getRepository(Transaction).delete({
        userId,
        wagonId: wagon.id,
        source: TransactionSource.WAGON,
      });
      await repo.delete({ id: wagon.id });
    });
  }

  /**
   * Brings one side's ledger row in line with the wagon. An existing row is updated
   * in place, so it keeps its id and the date it was first recorded; only a side
   * that appears for the first time gets today's date.
   */
  private async syncSideTransaction(
    manager: EntityManager,
    userId: string,
    wagon: Wagon,
    side: WagonLedgerSide,
  ): Promise<void> {
    const repo = manager.getRepository(Transaction);
    const spec = LEDGER_SIDES[side];
    const amount = spec.amount(wagon);

    const [current, ...duplicates] = await repo.find({
      where: {
        userId,
        wagonId: wagon.id,
        source: TransactionSource.WAGON,
        wagonSide: spec.side,
      },
      order: { createdAt: 'ASC' },
    });
    if (duplicates.length > 0) {
      await repo.delete(duplicates.map((row) => row.id));
    }

    if (!spec.shouldExist(wagon) || !amount) {
      if (current) await repo.delete(current.id);
      return;
    }

    const throughCash = spec.throughCash(wagon);
    const row =
      current ??
      repo.create({
        userId,
        wagonId: wagon.id,
        source: TransactionSource.WAGON,
        wagonSide: spec.side,
        date: todayIso(),
        affectsBalance: false,
        balanceAppliedAmount: null,
      });
    row.type = spec.type;
    row.amount = amount;
    row.contactId = spec.contactId(wagon);
    row.description = `${spec.prefix} - ${wagon.name}`;
    row.affectsCash = throughCash;
    row.cashAppliedAmount = throughCash ? spec.cashSign * amount : null;
    await repo.save(row);
  }

  private applyLocation(wagon: Wagon, location: WagonLocation): void {
    if (location === wagon.location) return;
    wagon.location = location;
    wagon.locationDates = {
      ...wagon.locationDates,
      [location]: todayIso(),
    };
  }

  private applyStatus(wagon: Wagon, status: WagonStatus): void {
    if (status === wagon.status) return;
    wagon.status = status;
    wagon.archivedAt = status === WagonStatus.CLOSED ? new Date() : null;
  }

  private async reverseSide(
    manager: EntityManager,
    userId: string,
    wagon: Wagon,
    side: 'buy' | 'sell',
  ): Promise<void> {
    const applied = side === 'buy' ? wagon.buyAppliedAmount : wagon.sellAppliedAmount;
    const contactId =
      side === 'buy' ? wagon.boughtFromContactId : wagon.soldToContactId;
    if (applied === null || applied === 0 || !contactId) return;

    const contact = await this.ledger.lockContact(manager, userId, contactId);
    if (contact) {
      await this.ledger.applyDelta(manager, contact, -applied);
    }
  }

  private touchesBalance(dto: UpdateWagonDto): boolean {
    return (
      dto.buyVolume !== undefined ||
      dto.buyPrice !== undefined ||
      dto.boughtFrom !== undefined ||
      dto.applyBuyToBalance !== undefined ||
      dto.sellVolume !== undefined ||
      dto.sellPrice !== undefined ||
      dto.soldTo !== undefined ||
      dto.applySellToBalance !== undefined ||
      dto.customsExpense !== undefined ||
      dto.customsThroughCash !== undefined
    );
  }

  private hasBuySide(wagon: Wagon): boolean {
    return wagon.buyVolume !== null && wagon.buyPrice !== null;
  }

  private hasSellSide(wagon: Wagon): boolean {
    return wagon.sellVolume !== null && wagon.sellPrice !== null;
  }

  private assertSidePairs(
    buyVolume: number | null,
    buyPrice: number | null,
    sellVolume: number | null,
    sellPrice: number | null,
  ): void {
    const buyVolumeSet = buyVolume !== null && buyVolume !== undefined;
    const buyPriceSet = buyPrice !== null && buyPrice !== undefined;
    const sellVolumeSet = sellVolume !== null && sellVolume !== undefined;
    const sellPriceSet = sellPrice !== null && sellPrice !== undefined;

    if (buyVolumeSet !== buyPriceSet) {
      throw new BadRequestException('Buy volume and buy price must be provided together');
    }
    if (sellVolumeSet !== sellPriceSet) {
      throw new BadRequestException(
        'Sell volume and sell price must be provided together',
      );
    }
    if (!buyVolumeSet && !sellVolumeSet) {
      throw new BadRequestException(
        'A wagon needs buying details, selling details, or both',
      );
    }
  }
}

type WagonLedgerSide = 'buy' | 'sell' | 'customs';

interface LedgerSideSpec {
  side: WagonSide;
  prefix: string;
  contactId: (wagon: Wagon) => string | null;
  amount: (wagon: Wagon) => number | null;
  type: TransactionType;
  shouldExist: (wagon: Wagon) => boolean;
  throughCash: (wagon: Wagon) => boolean;
  cashSign: -1 | 1;
}

/**
 * A buy/sell side has a ledger row while it bills a contact, or while it moved
 * cash: cash that left the drawer stays recorded even if the contact is deleted.
 */
function sideHasRow(
  contactId: string | null,
  applied: number | null,
  amount: number | null,
  throughCash: boolean,
): boolean {
  if (!amount) return false;
  if (throughCash) return true;
  return Boolean(contactId) && applied !== null && applied !== 0;
}

const LEDGER_SIDES: Record<WagonLedgerSide, LedgerSideSpec> = {
  buy: {
    side: WagonSide.BUY,
    prefix: 'Mal alışı',
    contactId: (wagon) => wagon.boughtFromContactId,
    amount: (wagon) => wagon.buyTotal,
    type: TransactionType.INCOME,
    shouldExist: (wagon) =>
      sideHasRow(
        wagon.boughtFromContactId,
        wagon.buyAppliedAmount,
        wagon.buyTotal,
        wagon.buyThroughCash,
      ),
    throughCash: (wagon) => wagon.buyThroughCash,
    cashSign: -1,
  },
  sell: {
    side: WagonSide.SELL,
    prefix: 'Mal satışı',
    contactId: (wagon) => wagon.soldToContactId,
    amount: (wagon) => wagon.sellTotal,
    type: TransactionType.EXPENSE,
    shouldExist: (wagon) =>
      sideHasRow(
        wagon.soldToContactId,
        wagon.sellAppliedAmount,
        wagon.sellTotal,
        wagon.sellThroughCash,
      ),
    throughCash: (wagon) => wagon.sellThroughCash,
    cashSign: 1,
  },
  customs: {
    side: WagonSide.CUSTOMS,
    prefix: 'Gömrük xərci',
    contactId: () => null,
    amount: (wagon) => wagon.customsExpense,
    type: TransactionType.EXPENSE,
    shouldExist: (wagon) =>
      Boolean(wagon.customsExpense) && wagon.customsThroughCash,
    throughCash: (wagon) => wagon.customsThroughCash,
    cashSign: -1,
  },
};
