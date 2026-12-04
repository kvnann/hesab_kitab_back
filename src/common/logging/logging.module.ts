import {
  Global,
  Injectable,
  MiddlewareConsumer,
  Module,
  NestMiddleware,
  NestModule,
  RequestMethod,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NextFunction, Request, Response } from 'express';
import { LoggerModule } from 'nestjs-pino';
import { AppConfig } from '../../config/configuration';
import { GLOBAL_PREFIX_EXCLUDE } from '../http/global-prefix';
import { buildLoggerParams } from './logger.options';
import {
  clientLabel,
  contextOf,
  pathOf,
  requestIdFor,
  runWithContext,
} from './request-context';

@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    if (contextOf(req)) {
      next();
      return;
    }
    const requestId = typeof req.id === 'string' ? req.id : requestIdFor(req);
    req.id = requestId;
    res.setHeader('X-Request-Id', requestId);
    runWithContext(
      req,
      {
        requestId,
        method: req.method,
        path: pathOf(req.originalUrl),
        ip: req.ip ?? null,
        userId: null,
        appVersion: clientLabel(req, 'x-app-version'),
        platform: clientLabel(req, 'x-platform'),
      },
      next,
    );
  }
}

@Global()
@Module({
  imports: [
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) =>
        buildLoggerParams({
          nodeEnv: config.get('nodeEnv', { infer: true }),
          log: config.get('log', { infer: true }),
        }),
    }),
  ],
})
export class LoggingModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(RequestContextMiddleware)
      .forRoutes(
        { path: '{*splat}', method: RequestMethod.ALL },
        ...GLOBAL_PREFIX_EXCLUDE.map((path) => ({ path, method: RequestMethod.ALL })),
      );
  }
}
