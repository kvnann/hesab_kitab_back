import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { AppConfig } from '../../config/configuration';

const FIRST_RUN_DELAY_MS = 60_000;
const RUN_EVERY_MS = 24 * 60 * 60 * 1000;
const BATCH_SIZE = 5_000;

/** Drops change history older than AUDIT_RETENTION_DAYS (0 keeps it forever). */
@Injectable()
export class AuditRetentionService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(AuditRetentionService.name);
  private timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  onApplicationBootstrap(): void {
    if (this.retentionDays() === 0) return;
    if (this.config.get('nodeEnv', { infer: true }) === 'test') return;
    const first = setTimeout(() => void this.prune(), FIRST_RUN_DELAY_MS);
    const every = setInterval(() => void this.prune(), RUN_EVERY_MS);
    first.unref();
    every.unref();
    this.timers = [first, every];
  }

  onApplicationShutdown(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
  }

  async prune(): Promise<number> {
    const days = this.retentionDays();
    if (days === 0) return 0;
    let total = 0;
    try {
      for (;;) {
        const rows: unknown[] = await this.dataSource.query(
          `DELETE FROM "audit_logs" WHERE "id" IN (
             SELECT "id" FROM "audit_logs"
             WHERE "occurred_at" < now() - make_interval(days => $1)
             LIMIT $2
           ) RETURNING "id"`,
          [days, BATCH_SIZE],
        );
        total += rows.length;
        if (rows.length < BATCH_SIZE) break;
      }
      if (total > 0) {
        this.logger.log(
          { event: 'audit_pruned', rows: total, days },
          'Old change history pruned',
        );
      }
    } catch (error) {
      this.logger.error(
        { err: error, event: 'audit_prune_failed' },
        'Pruning change history failed',
      );
    }
    return total;
  }

  private retentionDays(): number {
    return this.config.get('auditRetentionDays', { infer: true });
  }
}
