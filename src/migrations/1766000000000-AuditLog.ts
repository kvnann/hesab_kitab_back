import { MigrationInterface, QueryRunner } from 'typeorm';

const AUDITED_TABLES: { table: string; secretColumns: string[] }[] = [
  { table: 'users', secretColumns: ['password_hash'] },
  { table: 'contacts', secretColumns: [] },
  { table: 'wagons', secretColumns: [] },
  { table: 'transactions', secretColumns: [] },
];

/**
 * Change history for every user-owned row. Database triggers write it, so it
 * covers every write path: ORM saves, query-builder deletes, cascades, scripts
 * and manual SQL on the server alike, and it commits or rolls back together
 * with the change it describes.
 *
 * - `before` / `after` are the full row (secret columns replaced with
 *   "[redacted]"; contact phones are already encrypted at rest, so they stay
 *   ciphertext here). A deleted row can be put back from `before`.
 * - `changed` lists the columns an UPDATE touched (not `updated_at`); an UPDATE
 *   that changed nothing else is not recorded.
 * - `request_id`, `actor_id` and `context` come from `hesab.audit_context`,
 *   which the API sets at the start of every DB transaction it opens for a
 *   request (`AuditContextSubscriber`). Rows without them were written outside
 *   a request: a migration, a script or a manual change on the server.
 * - `tx_id` groups the rows written by one DB transaction.
 *
 * The table is append-only: UPDATE and TRUNCATE are refused. DELETE stays
 * possible for the retention job and for account deletion.
 */
export class AuditLog1766000000000 implements MigrationInterface {
  name = 'AuditLog1766000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "audit_logs" (
        "id" bigserial PRIMARY KEY,
        "occurred_at" timestamptz NOT NULL DEFAULT now(),
        "tx_id" bigint NOT NULL DEFAULT txid_current(),
        "table_name" text NOT NULL,
        "operation" text NOT NULL,
        "row_id" uuid NOT NULL,
        "user_id" uuid,
        "actor_id" uuid,
        "request_id" text,
        "context" jsonb,
        "changed" text[],
        "before" jsonb,
        "after" jsonb,
        CONSTRAINT "chk_audit_logs_operation" CHECK ("operation" IN ('INSERT', 'UPDATE', 'DELETE'))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_audit_logs_user_time" ON "audit_logs" ("user_id", "occurred_at" DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_audit_logs_row" ON "audit_logs" ("row_id", "id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_audit_logs_request" ON "audit_logs" ("request_id") WHERE "request_id" IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_audit_logs_time" ON "audit_logs" ("occurred_at")`,
    );

    await queryRunner.query(`
      CREATE FUNCTION "audit_row_change"() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
        old_row jsonb;
        new_row jsonb;
        changed_columns text[];
        secret text;
        raw_context text := current_setting('hesab.audit_context', true);
        ctx jsonb;
        actor text;
        owner text;
      BEGIN
        IF TG_OP <> 'INSERT' THEN old_row := to_jsonb(OLD); END IF;
        IF TG_OP <> 'DELETE' THEN new_row := to_jsonb(NEW); END IF;

        IF TG_OP = 'UPDATE' THEN
          SELECT array_agg(n.key ORDER BY n.key) INTO changed_columns
          FROM jsonb_each(new_row) AS n
          WHERE n.key <> 'updated_at' AND n.value IS DISTINCT FROM old_row -> n.key;
          IF changed_columns IS NULL THEN RETURN NULL; END IF;
        END IF;

        IF TG_NARGS > 0 THEN
          FOREACH secret IN ARRAY TG_ARGV LOOP
            IF old_row ? secret THEN old_row := jsonb_set(old_row, ARRAY[secret], '"[redacted]"'); END IF;
            IF new_row ? secret THEN new_row := jsonb_set(new_row, ARRAY[secret], '"[redacted]"'); END IF;
          END LOOP;
        END IF;

        IF raw_context IS NOT NULL AND raw_context <> '' THEN
          BEGIN
            ctx := raw_context::jsonb;
          EXCEPTION WHEN others THEN
            ctx := jsonb_build_object('invalidContext', true);
          END;
        END IF;

        actor := ctx ->> 'userId';
        IF actor IS NOT NULL AND actor !~ '^[0-9a-fA-F-]{36}$' THEN actor := NULL; END IF;

        IF TG_TABLE_NAME = 'users' THEN
          owner := COALESCE(new_row, old_row) ->> 'id';
        ELSE
          owner := COALESCE(new_row, old_row) ->> 'user_id';
        END IF;

        INSERT INTO "audit_logs"
          ("table_name", "operation", "row_id", "user_id", "actor_id", "request_id", "context", "changed", "before", "after")
        VALUES (
          TG_TABLE_NAME,
          TG_OP,
          (COALESCE(new_row, old_row) ->> 'id')::uuid,
          owner::uuid,
          actor::uuid,
          left(ctx ->> 'requestId', 64),
          ctx - 'requestId' - 'userId',
          changed_columns,
          old_row,
          new_row
        );
        RETURN NULL;
      END;
      $$
    `);

    for (const { table, secretColumns } of AUDITED_TABLES) {
      const args = secretColumns.map((column) => `'${column}'`).join(', ');
      await queryRunner.query(`
        CREATE TRIGGER "audit_${table}"
        AFTER INSERT OR UPDATE OR DELETE ON "${table}"
        FOR EACH ROW EXECUTE FUNCTION "audit_row_change"(${args})
      `);
    }

    await queryRunner.query(`
      CREATE FUNCTION "audit_logs_append_only"() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'audit_logs is append-only: % is not allowed', TG_OP;
      END;
      $$
    `);
    await queryRunner.query(`
      CREATE TRIGGER "audit_logs_no_update"
      BEFORE UPDATE ON "audit_logs"
      FOR EACH ROW EXECUTE FUNCTION "audit_logs_append_only"()
    `);
    await queryRunner.query(`
      CREATE TRIGGER "audit_logs_no_truncate"
      BEFORE TRUNCATE ON "audit_logs"
      FOR EACH STATEMENT EXECUTE FUNCTION "audit_logs_append_only"()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const { table } of AUDITED_TABLES) {
      await queryRunner.query(`DROP TRIGGER IF EXISTS "audit_${table}" ON "${table}"`);
    }
    await queryRunner.query(`DROP TABLE IF EXISTS "audit_logs"`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS "audit_logs_append_only"()`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS "audit_row_change"()`);
  }
}
