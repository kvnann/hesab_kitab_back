import {
  EntitySubscriberInterface,
  EventSubscriber,
  TransactionStartEvent,
} from 'typeorm';
import { currentContext } from '../../common/logging/request-context';

/**
 * Tells the audit triggers (migration AuditLog1766000000000) which request is
 * writing. TypeORM opens a DB transaction for every save, and services open one
 * for every multi-row change, so each audited write sees the setting. It is
 * transaction-local (`set_config(..., true)`), so it can never leak to the next
 * request on the same pooled connection.
 */
@EventSubscriber()
export class AuditContextSubscriber implements EntitySubscriberInterface {
  async afterTransactionStart(event: TransactionStartEvent): Promise<void> {
    const context = currentContext();
    if (!context) return;
    const payload = JSON.stringify({
      requestId: context.requestId,
      userId: context.userId,
      method: context.method,
      path: context.path,
      ip: context.ip,
      appVersion: context.appVersion,
      platform: context.platform,
    });
    await event.queryRunner.query(`SELECT set_config('hesab.audit_context', $1, true)`, [
      payload,
    ]);
  }
}
