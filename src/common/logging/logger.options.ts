import type { IncomingMessage, ServerResponse } from 'http';
import type { Params } from 'nestjs-pino';
import type { Level } from 'pino';
import type { AppConfig } from '../../config/configuration';
import { contextOf, pathOf, requestIdFor } from './request-context';
import { requestErrorOf } from './request-errors';

/**
 * Paths pino replaces with "[redacted]" wherever they appear. The request and
 * response serializers below never include bodies or auth headers in the first
 * place; this list is the second line of defence for anything logged by hand.
 */
export const REDACT_PATHS = [
  'password',
  'currentPassword',
  'newPassword',
  'passwordHash',
  'refreshToken',
  'accessToken',
  'token',
  'authorization',
  'phone',
  'encryptionKey',
  '*.password',
  '*.currentPassword',
  '*.newPassword',
  '*.passwordHash',
  '*.refreshToken',
  '*.accessToken',
  '*.token',
  '*.authorization',
  '*.cookie',
  '*.phone',
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
];

const QUIET_PATHS = new Set(['/health']);

interface RequestWithId extends IncomingMessage {
  originalUrl?: string;
  ip?: string;
}

function levelFor(res: ServerResponse, error?: Error): Level {
  if (error || res.statusCode >= 500) return 'error';
  if (res.statusCode === 401 || res.statusCode === 404) return 'info';
  if (res.statusCode >= 400) return 'warn';
  return 'info';
}

function prettyAvailable(): boolean {
  try {
    require.resolve('pino-pretty');
    return true;
  } catch {
    return false;
  }
}

export function buildLoggerParams(
  config: Pick<AppConfig, 'nodeEnv'> & { log: AppConfig['log'] },
): Params {
  const pretty = config.log.pretty && prettyAvailable();
  return {
    pinoHttp: {
      level: config.log.level,
      base: { service: 'hesab-api', env: config.nodeEnv },
      redact: { paths: REDACT_PATHS, censor: '[redacted]' },
      messageKey: 'message',
      formatters: { level: (label) => ({ level: label }) },
      customAttributeKeys: { reqId: 'requestId' },
      genReqId: (req, res) => {
        const existing: unknown = req.id;
        const id = typeof existing === 'string' ? existing : requestIdFor(req);
        res.setHeader('X-Request-Id', id);
        return id;
      },
      autoLogging: {
        ignore: (req) =>
          QUIET_PATHS.has(pathOf((req as RequestWithId).originalUrl ?? req.url)),
      },
      quietReqLogger: true,
      customLogLevel: (_req, res, error) => levelFor(res, error),
      customSuccessMessage: (req, res, responseTime) =>
        `${req.method} ${pathOf((req as RequestWithId).originalUrl ?? req.url)} ${res.statusCode} ${Math.round(responseTime)}ms`,
      customErrorMessage: (req, res) =>
        `${req.method} ${pathOf((req as RequestWithId).originalUrl ?? req.url)} ${res.statusCode} failed`,
      customProps: (req, res) => {
        if (!res.headersSent) return {};
        const context = contextOf(req);
        const error = requestErrorOf(req);
        return {
          ...(context?.userId ? { userId: context.userId } : {}),
          ...(context?.appVersion ? { appVersion: context.appVersion } : {}),
          ...(context?.platform ? { platform: context.platform } : {}),
          ...(error ? { reason: error.message } : {}),
        };
      },
      serializers: {
        req: (req: { id: string; method: string; url: string; raw?: RequestWithId }) => ({
          id: req.id,
          method: req.method,
          path: pathOf(req.raw?.originalUrl ?? req.url),
          ip: req.raw?.ip ?? null,
          userAgent: req.raw?.headers['user-agent']?.slice(0, 160) ?? null,
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      ...(pretty
        ? {
            transport: {
              target: 'pino-pretty',
              options: { singleLine: true, translateTime: 'SYS:HH:MM:ss.l' },
            },
          }
        : {}),
    },
  };
}
