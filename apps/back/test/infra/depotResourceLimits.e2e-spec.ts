import { DepotResourceLimits1797984000000 } from '@infra/migrations/1797984000000-DepotResourceLimits';
import { DataSource } from 'typeorm';
import { getPostgresConnectionUri, startPostgresContainer, stopPostgresContainer } from '../testcontainer.config';

describe('DepotResourceLimits migration', () => {
  afterAll(stopPostgresContainer);

  it('persists resource rejections and keeps them readable after rollback', async () => {
    await startPostgresContainer({ new: true });
    const db = await new DataSource({
      type: 'postgres',
      url: getPostgresConnectionUri(),
      migrations: [DepotResourceLimits1797984000000],
    }).initialize();
    try {
      await db.query(`CREATE TYPE depot_error_enum AS ENUM ('XML_INVALID')`);
      await db.query('CREATE TABLE depot (created_at timestamptz, error depot_error_enum)');
      await db.runMigrations();
      await db.query(`INSERT INTO depot (error) VALUES ('XML_PARSE_BUDGET_EXCEEDED')`);
      await db.undoLastMigration();
      expect(await db.query('SELECT error FROM depot')).toEqual([{ error: 'XML_PARSE_BUDGET_EXCEEDED' }]);
      await expect(db.runMigrations()).resolves.toHaveLength(1);
    } finally {
      await db.destroy();
    }
  });
});
