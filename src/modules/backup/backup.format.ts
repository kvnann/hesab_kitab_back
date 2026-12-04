import { BadRequestException } from '@nestjs/common';
import {
  TransactionSource,
  TransactionType,
  WagonLocation,
  WagonSide,
  WagonStatus,
} from '../../common/enums';
import { money } from '../../common/utils/decimal.util';

export const BACKUP_FORMAT = 'hesab-kitab-backup';
export const BACKUP_VERSION = 3;
const SUPPORTED_VERSIONS = [1, 2, 3];

export interface BackupContact {
  id: string;
  name: string;
  phone: string | null;
  owesUs: number;
  description: string | null;
  createdAt: Date | undefined;
  updatedAt: Date | undefined;
}

export interface BackupWagon {
  id: string;
  name: string;
  status: WagonStatus;
  archivedAt: Date | null;
  location: WagonLocation;
  locationDates: Partial<Record<WagonLocation, string>>;
  buyVolume: number | null;
  buyPrice: number | null;
  boughtFromContactId: string | null;
  buyAppliedAmount: number | null;
  sellVolume: number | null;
  sellPrice: number | null;
  soldToContactId: string | null;
  sellAppliedAmount: number | null;
  buyThroughCash: boolean;
  sellThroughCash: boolean;
  customsExpense: number | null;
  customsThroughCash: boolean;
  description: string | null;
  createdAt: Date | undefined;
  updatedAt: Date | undefined;
}

export interface BackupTransaction {
  id: string;
  type: TransactionType;
  amount: number;
  date: string;
  contactId: string | null;
  wagonId: string | null;
  description: string | null;
  source: TransactionSource;
  wagonSide: WagonSide | null;
  affectsBalance: boolean;
  balanceAppliedAmount: number | null;
  affectsCash: boolean;
  cashAppliedAmount: number | null;
  createdAt: Date | undefined;
  updatedAt: Date | undefined;
}

export interface ParsedBackup {
  contacts: BackupContact[];
  wagons: BackupWagon[];
  transactions: BackupTransaction[];
}

type Row = Record<string, unknown>;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

class Reader {
  constructor(
    private readonly row: Row,
    private readonly where: string,
  ) {}

  fail(field: string, problem: string): never {
    throw new BadRequestException(`Backup file: ${this.where}.${field} ${problem}`);
  }

  id(field: string): string {
    const value = this.row[field];
    if (typeof value !== 'string' || value.length === 0) this.fail(field, 'is missing');
    return value;
  }

  ref(field: string, known: Set<string>): string | null {
    const value = this.row[field];
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string' || !known.has(value)) {
      this.fail(field, 'points to a record that is not in the file');
    }
    return value;
  }

  text(field: string, maxLength: number): string {
    const value = this.row[field];
    if (typeof value !== 'string' || value.trim().length === 0)
      this.fail(field, 'is missing');
    if (value.trim().length > maxLength) this.fail(field, `is longer than ${maxLength}`);
    return value.trim();
  }

  optionalText(field: string): string | null {
    const value = this.row[field];
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string') this.fail(field, 'must be text');
    return value;
  }

  number(field: string): number {
    const value = this.optionalNumber(field);
    if (value === null) this.fail(field, 'is missing');
    return value;
  }

  optionalNumber(field: string): number | null {
    const value = this.row[field];
    if (value === null || value === undefined) return null;
    const parsed = typeof value === 'string' ? Number(value) : value;
    if (typeof parsed !== 'number' || !Number.isFinite(parsed)) {
      this.fail(field, 'must be a number');
    }
    return parsed;
  }

  optionalMoney(field: string): number | null {
    const value = this.optionalNumber(field);
    return value === null ? null : money(value);
  }

  boolean(field: string, fallback: boolean): boolean {
    const value = this.row[field];
    if (value === null || value === undefined) return fallback;
    if (typeof value !== 'boolean') this.fail(field, 'must be true or false');
    return value;
  }

  oneOf<T extends string>(field: string, values: readonly T[], fallback?: T): T {
    const value = this.row[field];
    if ((value === null || value === undefined) && fallback !== undefined)
      return fallback;
    if (typeof value !== 'string' || !values.includes(value as T)) {
      this.fail(field, `must be one of ${values.join(', ')}`);
    }
    return value as T;
  }

  optionalOneOf<T extends string>(field: string, values: readonly T[]): T | null {
    const value = this.row[field];
    if (value === null || value === undefined) return null;
    return this.oneOf(field, values);
  }

  dateOnly(field: string): string {
    const value = this.row[field];
    if (typeof value !== 'string' || !DATE_ONLY.test(value)) {
      this.fail(field, 'must be a YYYY-MM-DD date');
    }
    return value;
  }

  timestamp(field: string): Date | undefined {
    const value = this.row[field];
    if (value === null || value === undefined) return undefined;
    const date = typeof value === 'string' ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) this.fail(field, 'must be a timestamp');
    return date;
  }

  optionalTimestamp(field: string): Date | null {
    return this.timestamp(field) ?? null;
  }

  locationDates(field: string): Partial<Record<WagonLocation, string>> {
    const value = this.row[field];
    if (value === null || value === undefined) return {};
    if (typeof value !== 'object' || Array.isArray(value))
      this.fail(field, 'must be an object');
    const result: Partial<Record<WagonLocation, string>> = {};
    for (const [key, date] of Object.entries(value as Row)) {
      if (!Object.values(WagonLocation).includes(key as WagonLocation)) {
        this.fail(field, `has an unknown location '${key}'`);
      }
      if (typeof date !== 'string' || !DATE_ONLY.test(date)) {
        this.fail(`${field}.${key}`, 'must be a YYYY-MM-DD date');
      }
      result[key as WagonLocation] = date;
    }
    return result;
  }
}

function rows(file: Row, key: string): Row[] {
  const value = file[key];
  if (!Array.isArray(value)) {
    throw new BadRequestException(`Backup file: '${key}' must be a list`);
  }
  value.forEach((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new BadRequestException(`Backup file: ${key}[${index}] is not a record`);
    }
  });
  return value as Row[];
}

function uniqueIds(items: { id: string }[], key: string): Set<string> {
  const ids = new Set<string>();
  for (const item of items) {
    if (ids.has(item.id)) {
      throw new BadRequestException(`Backup file: ${key} has the id ${item.id} twice`);
    }
    ids.add(item.id);
  }
  return ids;
}

/**
 * Validates an exported backup (version 1, 2 or 3) and returns its records in a
 * shape ready to insert. Fields from version 1 that no longer exist (settings,
 * per-row currency) are ignored, and so are the version 3 extras (`summary`,
 * `history`) and anything the app adds when saving the file (`device`,
 * `pendingDrafts`). Throws a 400 naming the first bad field.
 */
export function parseBackup(body: unknown): ParsedBackup {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestException('Backup file: not a hesab_kitab backup');
  }
  const file = body as Row;
  if (file.format !== BACKUP_FORMAT) {
    throw new BadRequestException('Backup file: not a hesab_kitab backup');
  }
  if (typeof file.version !== 'number' || !SUPPORTED_VERSIONS.includes(file.version)) {
    throw new BadRequestException(
      `Backup file: version ${String(file.version)} is not supported`,
    );
  }

  const contacts = rows(file, 'contacts').map((row, index): BackupContact => {
    const read = new Reader(row, `contacts[${index}]`);
    return {
      id: read.id('id'),
      name: read.text('name', 100),
      phone: read.optionalText('phone'),
      owesUs: money(read.number('owesUs')),
      description: read.optionalText('description'),
      createdAt: read.timestamp('createdAt'),
      updatedAt: read.timestamp('updatedAt'),
    };
  });
  const contactIds = uniqueIds(contacts, 'contacts');

  const wagons = rows(file, 'wagons').map((row, index): BackupWagon => {
    const read = new Reader(row, `wagons[${index}]`);
    return {
      id: read.id('id'),
      name: read.text('name', 100),
      status: read.oneOf('status', Object.values(WagonStatus), WagonStatus.OPEN),
      archivedAt: read.optionalTimestamp('archivedAt'),
      location: read.oneOf(
        'location',
        Object.values(WagonLocation),
        WagonLocation.RUSSIA,
      ),
      locationDates: read.locationDates('locationDates'),
      buyVolume: read.optionalNumber('buyVolume'),
      buyPrice: read.optionalNumber('buyPrice'),
      boughtFromContactId: read.ref('boughtFromContactId', contactIds),
      buyAppliedAmount: read.optionalMoney('buyAppliedAmount'),
      sellVolume: read.optionalNumber('sellVolume'),
      sellPrice: read.optionalNumber('sellPrice'),
      soldToContactId: read.ref('soldToContactId', contactIds),
      sellAppliedAmount: read.optionalMoney('sellAppliedAmount'),
      buyThroughCash: read.boolean('buyThroughCash', false),
      sellThroughCash: read.boolean('sellThroughCash', false),
      customsExpense: read.optionalMoney('customsExpense'),
      customsThroughCash: read.boolean('customsThroughCash', true),
      description: read.optionalText('description'),
      createdAt: read.timestamp('createdAt'),
      updatedAt: read.timestamp('updatedAt'),
    };
  });
  const wagonIds = uniqueIds(wagons, 'wagons');

  const transactions = rows(file, 'transactions').map((row, index): BackupTransaction => {
    const read = new Reader(row, `transactions[${index}]`);
    const amount = money(read.number('amount'));
    if (amount <= 0) read.fail('amount', 'must be greater than zero');
    return {
      id: read.id('id'),
      type: read.oneOf('type', Object.values(TransactionType)),
      amount,
      date: read.dateOnly('date'),
      contactId: read.ref('contactId', contactIds),
      wagonId: read.ref('wagonId', wagonIds),
      description: read.optionalText('description'),
      source: read.oneOf(
        'source',
        Object.values(TransactionSource),
        TransactionSource.MANUAL,
      ),
      wagonSide: read.optionalOneOf('wagonSide', Object.values(WagonSide)),
      affectsBalance: read.boolean('affectsBalance', true),
      balanceAppliedAmount: read.optionalMoney('balanceAppliedAmount'),
      affectsCash: read.boolean('affectsCash', false),
      cashAppliedAmount: read.optionalMoney('cashAppliedAmount'),
      createdAt: read.timestamp('createdAt'),
      updatedAt: read.timestamp('updatedAt'),
    };
  });
  uniqueIds(transactions, 'transactions');

  const counts = file.counts as Row | undefined;
  if (counts && typeof counts === 'object') {
    const expected = { contacts, wagons, transactions };
    for (const [key, list] of Object.entries(expected)) {
      if (typeof counts[key] === 'number' && counts[key] !== list.length) {
        throw new BadRequestException(
          `Backup file: expected ${String(counts[key])} ${key} but found ${list.length}; ` +
            'the file may be incomplete',
        );
      }
    }
  }

  return { contacts, wagons, transactions };
}
