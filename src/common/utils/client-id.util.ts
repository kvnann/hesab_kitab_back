import { ConflictException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';

export function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    (error.driverError as { code?: string } | undefined)?.code === '23505'
  );
}

/**
 * Creates a record under a client-generated id, at most once. A repeat of the same
 * id (a retried offline upload whose first response was lost) returns the record
 * that already exists instead of creating a duplicate.
 */
export async function createOnce<T>(options: {
  userId: string;
  clientId: string | undefined;
  ownerOf: (id: string) => Promise<string | null>;
  load: (id: string) => Promise<T>;
  create: () => Promise<T>;
}): Promise<T> {
  const { userId, clientId, ownerOf, load, create } = options;
  if (!clientId) return create();

  const replay = async (): Promise<T | null> => {
    const owner = await ownerOf(clientId);
    if (owner === null) return null;
    if (owner !== userId) throw new ConflictException('This id is already in use');
    return load(clientId);
  };

  const existing = await replay();
  if (existing) return existing;
  try {
    return await create();
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const raced = await replay();
    if (raced) return raced;
    throw error;
  }
}
