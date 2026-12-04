import { ArgumentsHost, BadRequestException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { describe, expect, it } from 'vitest';
import { AllExceptionsFilter } from './all-exceptions.filter';

function hostFor() {
  const sent: { status?: number; body?: unknown } = {};
  const response = {
    headersSent: false,
    status(code: number) {
      sent.status = code;
      return this;
    },
    json(body: unknown) {
      sent.body = body;
      return this;
    },
  };
  const request = { id: 'req-12345678', method: 'POST', path: '/api/v1/wagons' };
  const host = {
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
  } as unknown as ArgumentsHost;
  return { host, sent };
}

describe('AllExceptionsFilter', () => {
  const filter = new AllExceptionsFilter();

  it('passes HTTP errors through with the request id added', () => {
    const { host, sent } = hostFor();
    filter.catch(new BadRequestException(['name must be a string']), host);
    expect(sent.status).toBe(400);
    expect(sent.body).toMatchObject({
      statusCode: 400,
      message: ['name must be a string'],
      requestId: 'req-12345678',
    });
  });

  it('turns unique and check violations into 409s', () => {
    const { host, sent } = hostFor();
    const error = new QueryFailedError('INSERT', [], {
      code: '23505',
      constraint: 'uq_contacts_user_name',
    } as unknown as Error);
    filter.catch(error, host);
    expect(sent.status).toBe(409);
    expect(sent.body).toMatchObject({
      message: 'A contact with this name already exists',
    });
  });

  it('hides the details of unexpected errors', () => {
    const { host, sent } = hostFor();
    filter.catch(new Error('connection to 10.0.0.5 refused, password=hunter2'), host);
    expect(sent.status).toBe(500);
    expect(sent.body).toEqual({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Internal server error',
      requestId: 'req-12345678',
    });
  });
});
