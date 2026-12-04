import {
  ArgumentsHost,
  Catch,
  ConflictException,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { QueryFailedError } from 'typeorm';
import { rememberRequestError } from '../logging/request-errors';

interface PgError {
  code?: string;
  constraint?: string;
  detail?: string;
}

const CONSTRAINT_MESSAGES: Record<string, string> = {
  uq_users_username: 'This username is already taken',
  uq_contacts_user_name: 'A contact with this name already exists',
  chk_wagons_side_present: 'A wagon needs buying details, selling details, or both',
  chk_wagons_buy_pair: 'Buy volume and buy price must be provided together',
  chk_wagons_sell_pair: 'Sell volume and sell price must be provided together',
  chk_transactions_amount_positive: 'Amount must be greater than zero',
  chk_contacts_name_not_blank: 'Contact name must not be blank',
};

const REASON_MAX_LENGTH = 300;

function fromDatabaseError(exception: unknown): HttpException | null {
  if (!(exception instanceof QueryFailedError)) return null;
  const pgError = exception.driverError as PgError;
  if (pgError.code !== '23505' && pgError.code !== '23514') return null;
  const message =
    (pgError.constraint && CONSTRAINT_MESSAGES[pgError.constraint]) ??
    'The request conflicts with existing data';
  return new ConflictException(message);
}

function reasonOf(body: unknown): string {
  const message =
    typeof body === 'object' && body !== null
      ? (body as { message?: unknown }).message
      : body;
  const text = Array.isArray(message)
    ? message.filter((part) => typeof part === 'string').join('; ')
    : typeof message === 'string'
      ? message
      : '';
  return text.slice(0, REASON_MAX_LENGTH);
}

/**
 * The single place errors leave the API. Known HTTP errors pass through as
 * before; database constraint errors become 409s; anything else is logged with
 * its stack and answered with a bare 500, so internals never reach the client.
 * Every error body carries the request id, which the app shows in its logs and
 * which finds the matching server log line and audit rows.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    const httpError =
      exception instanceof HttpException
        ? exception
        : (fromDatabaseError(exception) ??
          new InternalServerErrorException('Internal server error'));

    const status = httpError.getStatus();
    const body = httpError.getResponse();
    const requestId = typeof request.id === 'string' ? request.id : undefined;

    if (status >= Number(HttpStatus.INTERNAL_SERVER_ERROR)) {
      const error = exception instanceof Error ? exception : new Error(String(exception));
      this.logger.error(
        { err: error, requestId, method: request.method, path: request.path },
        `Unhandled error on ${request.method} ${request.path}: ${error.message}`,
      );
    }
    rememberRequestError(request, { status, message: reasonOf(body) });

    if (response.headersSent) return;
    const payload =
      typeof body === 'object' && body !== null
        ? { ...body, requestId }
        : { statusCode: status, message: body, requestId };
    response.status(status).json(payload);
  }
}
