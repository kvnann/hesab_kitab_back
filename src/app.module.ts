import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { isAuthRateLimited } from './common/decorators/auth-rate-limit.decorator';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { LoggingModule } from './common/logging/logging.module';
import configuration, { AppConfig } from './config/configuration';
import { envValidationSchema } from './config/env.validation';
import { DatabaseModule } from './database/database.module';
import { AuditModule } from './modules/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { ClientLogsModule } from './modules/client-logs/client-logs.module';
import { BackupModule } from './modules/backup/backup.module';
import { JwtAuthGuard } from './modules/auth/guards/jwt-auth.guard';
import { ContactsModule } from './modules/contacts/contacts.module';
import { HealthModule } from './modules/health/health.module';
import { LegalModule } from './modules/legal/legal.module';
import { TransactionsModule } from './modules/transactions/transactions.module';
import { UsersModule } from './modules/users/users.module';
import { WagonsModule } from './modules/wagons/wagons.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      validationSchema: envValidationSchema,
      validationOptions: { abortEarly: false },
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) => ({
        throttlers: [
          {
            name: 'default',
            ttl: 60_000,
            limit: config.get('throttle.limit', { infer: true }),
          },
          {
            name: 'auth',
            ttl: 60_000,
            limit: config.get('throttle.authLimit', { infer: true }),
            skipIf: (context) => !isAuthRateLimited(context),
          },
        ],
      }),
    }),
    LoggingModule,
    DatabaseModule,
    AuthModule,
    UsersModule,
    ContactsModule,
    WagonsModule,
    TransactionsModule,
    BackupModule,
    HealthModule,
    LegalModule,
    AuditModule,
    ClientLogsModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
