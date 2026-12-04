/**
 * Prints the change history (audit_logs) for one account. Read-only.
 *
 *   docker compose exec api node dist/scripts/audit-trail.js <username> [options]
 *
 * Options:
 *   --row <uuid>        one wagon / contact / transaction, every change it went through
 *   --request <id>      everything one API request changed (X-Request-Id from the app or log)
 *   --table <name>      users | contacts | wagons | transactions
 *   --op <op>           INSERT | UPDATE | DELETE  (DELETE + --table finds lost rows)
 *   --since <date>      ISO date or timestamp, e.g. 2026-12-01
 *   --limit <n>         default 100, newest first
 *   --json              one raw JSON row per line instead of the readable view
 */
import 'reflect-metadata';
import dataSource from '../database/data-source';

interface AuditRow {
  id: string;
  occurred_at: Date;
  tx_id: string;
  table_name: string;
  operation: string;
  row_id: string;
  actor_id: string | null;
  request_id: string | null;
  context: { method?: string; path?: string; appVersion?: string } | null;
  changed: string[] | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

const USAGE =
  'usage: audit-trail <username> [--row id] [--request id] [--table name] ' +
  '[--op INSERT|UPDATE|DELETE] [--since date] [--limit n] [--json]';

const TABLES = new Set(['users', 'contacts', 'wagons', 'transactions']);
const OPERATIONS = new Set(['INSERT', 'UPDATE', 'DELETE']);
const HIDDEN = new Set(['user_id', 'created_at', 'updated_at']);

function parseArgs(argv: string[]): { username: string; flags: Map<string, string> } {
  const [username, ...rest] = argv;
  const flags = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 1) {
    const key = rest[i];
    if (!key.startsWith('--')) throw new Error(USAGE);
    if (key === '--json') {
      flags.set('json', 'true');
      continue;
    }
    const value = rest[i + 1];
    if (value === undefined) throw new Error(USAGE);
    flags.set(key.slice(2), value);
    i += 1;
  }
  if (!username) throw new Error(USAGE);
  return { username: username.trim().toLowerCase(), flags };
}

function show(value: unknown): string {
  if (value === null || value === undefined) return '∅';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function describe(row: AuditRow): string {
  const when = row.occurred_at.toISOString().replace('T', ' ').slice(0, 19);
  const via = row.context?.path
    ? `${row.context.method ?? ''} ${row.context.path}`.trim()
    : 'outside the API (script, migration or manual SQL)';
  const head =
    `#${row.id} ${when} UTC  ${row.operation} ${row.table_name} ${row.row_id}\n` +
    `    via ${via}  request=${row.request_id ?? '-'}  tx=${row.tx_id}` +
    (row.context?.appVersion ? `  app=${row.context.appVersion}` : '');

  if (row.operation === 'UPDATE') {
    const lines = (row.changed ?? []).map(
      (column) =>
        `    ${column}: ${show(row.before?.[column])} → ${show(row.after?.[column])}`,
    );
    return [head, ...lines].join('\n');
  }
  const snapshot = row.operation === 'DELETE' ? row.before : row.after;
  const fields = Object.entries(snapshot ?? {})
    .filter(([key, value]) => !HIDDEN.has(key) && key !== 'id' && value !== null)
    .map(([key, value]) => `${key}=${show(value)}`)
    .join('  ');
  return `${head}\n    ${fields}`;
}

async function main(): Promise<void> {
  const { username, flags } = parseArgs(process.argv.slice(2));
  const where: string[] = ['a.user_id = (SELECT id FROM users WHERE username = $1)'];
  const params: unknown[] = [username];
  const add = (clause: string, value: unknown): void => {
    params.push(value);
    where.push(clause.replace('?', `$${params.length}`));
  };

  const table = flags.get('table');
  if (table && !TABLES.has(table))
    throw new Error(`--table must be one of ${[...TABLES].join(', ')}`);
  const op = flags.get('op')?.toUpperCase();
  if (op && !OPERATIONS.has(op)) throw new Error('--op must be INSERT, UPDATE or DELETE');
  const limit = parseInt(flags.get('limit') ?? '100', 10);
  if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) {
    throw new Error('--limit must be 1..10000');
  }

  if (flags.has('row')) add('a.row_id = ?::uuid', flags.get('row'));
  if (flags.has('request')) add('a.request_id = ?', flags.get('request'));
  if (table) add('a.table_name = ?', table);
  if (op) add('a.operation = ?', op);
  if (flags.has('since')) add('a.occurred_at >= ?::timestamptz', flags.get('since'));
  params.push(limit);

  await dataSource.initialize();
  try {
    const [user] = await dataSource.query<{ id: string }[]>(
      'SELECT id FROM users WHERE username = $1',
      [username],
    );
    if (!user) throw new Error(`No user named '${username}'.`);

    const rows = await dataSource.query<AuditRow[]>(
      `SELECT a.* FROM audit_logs a WHERE ${where.join(' AND ')}
       ORDER BY a.id DESC LIMIT $${params.length}`,
      params,
    );
    if (flags.has('json')) {
      for (const row of rows) process.stdout.write(`${JSON.stringify(row)}\n`);
      return;
    }
    if (rows.length === 0) {
      process.stdout.write('No matching changes.\n');
      return;
    }
    process.stdout.write(`${rows.map(describe).join('\n\n')}\n`);
  } finally {
    await dataSource.destroy();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
