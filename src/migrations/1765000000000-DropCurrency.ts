import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Money is USD only. Drops the per-row currency columns and the settings table,
 * which held nothing but the old currency configuration.
 *
 * Refuses to run if any data was recorded in another currency: dropping the
 * column would silently turn those amounts into dollars.
 */
export class DropCurrency1765000000000 implements MigrationInterface {
  name = 'DropCurrency1765000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const [counts] = (await queryRunner.query(`
      SELECT
        (SELECT COUNT(*) FROM "transactions" WHERE "currency" <> 'dollar')::int AS "transactions",
        (SELECT COUNT(*) FROM "wagons" WHERE "currency" <> 'dollar')::int AS "wagons",
        (SELECT COUNT(*) FROM "settings" WHERE "primary_currency" <> 'dollar')::int AS "settings"
    `)) as { transactions: number; wagons: number; settings: number }[];
    if (counts.transactions > 0 || counts.wagons > 0 || counts.settings > 0) {
      throw new Error(
        'DropCurrency: found non-dollar data ' +
          `(transactions: ${counts.transactions}, wagons: ${counts.wagons}, ` +
          `settings with a non-dollar primary currency: ${counts.settings}). ` +
          'Convert or remove it before running this migration.',
      );
    }

    await queryRunner.query(`ALTER TABLE "transactions" DROP COLUMN "currency"`);
    await queryRunner.query(`ALTER TABLE "wagons" DROP COLUMN "currency"`);
    await queryRunner.query(`DROP TABLE "settings"`);
    await queryRunner.query(`DROP TYPE "secondary_currency_enum"`);
    await queryRunner.query(`DROP TYPE "currency_enum"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TYPE "currency_enum" AS ENUM ('dollar', 'manat')`);
    await queryRunner.query(
      `CREATE TYPE "secondary_currency_enum" AS ENUM ('dollar', 'manat', 'euro')`,
    );
    await queryRunner.query(
      `ALTER TABLE "transactions" ADD "currency" "currency_enum" NOT NULL DEFAULT 'dollar'`,
    );
    await queryRunner.query(
      `ALTER TABLE "wagons" ADD "currency" "currency_enum" NOT NULL DEFAULT 'dollar'`,
    );
    await queryRunner.query(`
      CREATE TABLE "settings" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "primary_currency" "currency_enum" NOT NULL DEFAULT 'dollar',
        "secondary_currency" "secondary_currency_enum" NOT NULL DEFAULT 'manat',
        "exchange_rate" numeric(12,4) NOT NULL DEFAULT 1.7,
        "last_changed_date" timestamptz NOT NULL DEFAULT now(),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "uq_settings_user_id" UNIQUE ("user_id"),
        CONSTRAINT "chk_settings_rate_positive" CHECK ("exchange_rate" > 0)
      )
    `);
    await queryRunner.query(`INSERT INTO "settings" ("user_id") SELECT "id" FROM "users"`);
  }
}
