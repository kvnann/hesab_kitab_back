import { Injectable, Logger } from '@nestjs/common';
import { ClientLogEntryDto } from './dto/client-log.dto';

const MAX_DETAIL_KEYS = 20;
const MAX_KEY_LENGTH = 40;
const MAX_VALUE_LENGTH = 300;
const KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;

type DetailValue = string | number | boolean | null;

/**
 * Keeps only flat, short, primitive details. The app is the source of this data,
 * so nothing it sends may grow a log line without bound or smuggle in objects.
 */
export function sanitizeDetails(
  details: Record<string, unknown> | undefined,
): Record<string, DetailValue> {
  const clean: Record<string, DetailValue> = {};
  if (!details) return clean;
  for (const [key, value] of Object.entries(details).slice(0, MAX_DETAIL_KEYS)) {
    if (key.length > MAX_KEY_LENGTH || !KEY_PATTERN.test(key)) continue;
    if (typeof value === 'string') clean[key] = value.slice(0, MAX_VALUE_LENGTH);
    else if (typeof value === 'number' && Number.isFinite(value)) clean[key] = value;
    else if (typeof value === 'boolean' || value === null) clean[key] = value;
  }
  return clean;
}

@Injectable()
export class ClientLogsService {
  private readonly logger = new Logger('AppClient');

  record(userId: string, entries: ClientLogEntryDto[]): void {
    for (const entry of entries) {
      const fields = {
        source: 'app',
        userId,
        event: entry.event,
        at: entry.at,
        clientRequestId: entry.requestId ?? null,
        details: sanitizeDetails(entry.details),
        ...(entry.stack ? { stack: entry.stack } : {}),
      };
      if (entry.level === 'error') this.logger.error(fields, entry.message);
      else if (entry.level === 'warn') this.logger.warn(fields, entry.message);
      else this.logger.log(fields, entry.message);
    }
  }
}
