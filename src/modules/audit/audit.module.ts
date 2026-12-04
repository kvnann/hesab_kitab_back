import { Module } from '@nestjs/common';
import { AuditRetentionService } from './audit-retention.service';

@Module({
  providers: [AuditRetentionService],
  exports: [AuditRetentionService],
})
export class AuditModule {}
