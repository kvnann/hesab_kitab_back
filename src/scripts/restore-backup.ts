/**
 * Loads a JSON backup exported by the app into an existing, empty account.
 * Uses the same code path as POST /backup/restore.
 *
 *   docker compose exec -T api node dist/scripts/restore-backup.js <username> < backup.json
 *   pnpm restore:backup <username> < backup.json            (local, after pnpm build)
 */
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from '../app.module';
import { BackupService } from '../modules/backup/backup.service';
import { User } from '../modules/users/entities/user.entity';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<void> {
  const username = process.argv[2]?.trim().toLowerCase();
  if (!username || process.stdin.isTTY) {
    console.error('usage: restore-backup <username> < backup.json');
    process.exit(1);
  }

  const body: unknown = JSON.parse(await readStdin());
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  try {
    const user = await app.get(DataSource).getRepository(User).findOneBy({ username });
    if (!user) throw new Error(`No user named '${username}'. Sign up first, then restore.`);
    const result = await app.get(BackupService).restore(user.id, body);
    console.log(
      `Restored into '${username}': ${result.contacts} contacts, ` +
        `${result.wagons} wagons, ${result.transactions} operations.`,
    );
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  const response = (error as { response?: { message?: unknown } }).response;
  const message =
    typeof response?.message === 'string'
      ? response.message
      : error instanceof Error
        ? error.message
        : 'Restore failed';
  console.error(message);
  process.exit(1);
});
