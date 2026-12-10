import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { DataSource } from 'typeorm';

export interface SchemaInspection {
  tables: string[];
  changes: string[];
  latestMigrationTimestamp: number;
}

// Each invocation runs from an extracted revision's apps/back directory.
const url = process.env.VERSEAU_MIGRATION_SCRATCH_URL;
if (!url) {
  throw new Error('A disposable PostgreSQL connection is required.');
}
process.env.DATABASE_URL = url;

const dataSource = (require(resolve('src/infra/database/migrationDatasource.ts')) as { default: DataSource }).default;
if (
  dataSource.options.type !== 'postgres' ||
  dataSource.options.schema !== 'public' ||
  dataSource.options.replication
) {
  throw new Error('The migration datasource must use a single PostgreSQL database and the public schema.');
}

const migrationFile = process.env.VERSEAU_MIGRATION_FILE;
dataSource.setOptions({
  url,
  synchronize: false,
  migrationsRun: false,
  dropSchema: false,
  installExtensions: false,
  ...(migrationFile ? { migrations: [migrationFile] } : {}),
});

export default dataSource;

async function inspectSchema(mode: string, resultPath: string): Promise<void> {
  await dataSource.initialize();
  try {
    const managedObjects = dataSource.entityMetadatas.filter(
      (metadata) => metadata.synchronize && metadata.tableType !== 'entity-child',
    );
    const external = managedObjects.filter((metadata) => metadata.schema && metadata.schema !== 'public');
    if (external.length > 0) {
      throw new Error(
        `Migration datasource would manage objects outside public: ${external.map(({ tablePath }) => tablePath).join(', ')}`,
      );
    }

    const applied = mode === 'apply' ? await dataSource.runMigrations({ transaction: 'each' }) : [];
    if (migrationFile && applied.length !== 1) {
      throw new Error('The generated migration was not applied exactly once.');
    }

    const { upQueries } = await dataSource.driver.createSchemaBuilder().log();
    const result: SchemaInspection = {
      tables: managedObjects.map(({ tablePath }) => tablePath).sort(),
      changes: upQueries.map(({ query }) => query),
      latestMigrationTimestamp: applied.at(-1)?.timestamp ?? 0,
    };
    await writeFile(resultPath, JSON.stringify(result));
  } finally {
    await dataSource.destroy();
  }
}

if (require.main === module) {
  const [mode, resultPath] = process.argv.slice(2);
  void inspectSchema(mode, resultPath).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
