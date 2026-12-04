import { Logger as NestLogger } from '@nestjs/common';
import type { Logger, QueryRunner } from 'typeorm';

const QUERY_PREVIEW_LENGTH = 500;

function preview(query: string): string {
  return query.replace(/\s+/g, ' ').trim().slice(0, QUERY_PREVIEW_LENGTH);
}

/**
 * Routes TypeORM's own messages into the app log. Query parameters are never
 * logged: they hold the user's business data (names, amounts, notes).
 */
export class TypeOrmLogger implements Logger {
  private readonly logger = new NestLogger('Database');

  logQuery(): void {}

  logQueryError(
    error: string | Error,
    query: string,
    _parameters?: unknown[],
    _runner?: QueryRunner,
  ): void {
    const code =
      typeof error === 'object' ? (error as { code?: string }).code : undefined;
    const message = typeof error === 'string' ? error : error.message;
    this.logger.warn({ event: 'query_failed', code, query: preview(query) }, message);
  }

  logQuerySlow(time: number, query: string): void {
    this.logger.warn(
      { event: 'query_slow', ms: time, query: preview(query) },
      `Slow query (${time}ms)`,
    );
  }

  logSchemaBuild(message: string): void {
    this.logger.log({ event: 'migration' }, message);
  }

  logMigration(message: string): void {
    this.logger.log({ event: 'migration' }, message);
  }

  log(level: 'log' | 'info' | 'warn', message: unknown): void {
    if (level === 'warn') this.logger.warn(String(message));
    else this.logger.log(String(message));
  }
}
