import { ClassSerializerInterceptor, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory, Reflector } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import {
  GLOBAL_PREFIX,
  GLOBAL_PREFIX_EXCLUDE,
  JSON_BODY_LIMIT,
} from './common/http/global-prefix';
import { AppConfig } from './config/configuration';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  const logger = app.get(Logger);
  app.useLogger(logger);
  app.flushLogs();
  const config = app.get(ConfigService<AppConfig, true>);

  process.on('unhandledRejection', (reason) => {
    logger.error(
      { err: reason, event: 'unhandled_rejection' },
      'Unhandled promise rejection',
      'Process',
    );
  });
  process.on('uncaughtException', (error) => {
    logger.fatal(
      { err: error, event: 'uncaught_exception' },
      'Uncaught exception, exiting',
      'Process',
    );
    process.exit(1);
  });

  app.set('trust proxy', config.get('trustProxy', { infer: true }));

  app.setGlobalPrefix(GLOBAL_PREFIX, { exclude: GLOBAL_PREFIX_EXCLUDE });
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT });
  app.use(helmet());

  const corsOrigins = config.get('corsOrigins', { infer: true });
  app.enableCors({
    origin: corsOrigins.includes('*') ? true : corsOrigins,
    credentials: true,
    exposedHeaders: ['X-Request-Id'],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
    }),
  );
  app.useGlobalInterceptors(new ClassSerializerInterceptor(app.get(Reflector)));

  if (config.get('swaggerEnabled', { infer: true })) {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('hesab_kitab API')
        .setDescription(
          'Backend for the hesab_kitab mobile application: contacts with debt ' +
            'balances, wagon deals and dated transactions.',
        )
        .setVersion('1.0')
        .addBearerAuth()
        .build(),
    );
    SwaggerModule.setup('docs', app, document);
  }

  app.enableShutdownHooks();

  const port = config.get('port', { infer: true });
  await app.listen(port, '0.0.0.0');
  logger.log(
    {
      event: 'started',
      port,
      env: config.get('nodeEnv', { infer: true }),
      logLevel: config.get('log.level', { infer: true }),
      auditRetentionDays: config.get('auditRetentionDays', { infer: true }),
      trustProxy: config.get('trustProxy', { infer: true }),
    },
    'API listening',
    'Bootstrap',
  );
}

void bootstrap();
