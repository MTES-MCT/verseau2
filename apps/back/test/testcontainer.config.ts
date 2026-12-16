/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { ulid } from 'ulid';
import { Client } from 'pg';
import { Logger } from '@nestjs/common';

let postgresContainer: StartedPostgreSqlContainer | null = null;

interface PostgreSqlContainerConfig {
  new: boolean;
}
export async function startPostgresContainer(
  config: PostgreSqlContainerConfig = { new: false },
): Promise<StartedPostgreSqlContainer> {
  if (postgresContainer && !(config && config.new)) {
    return postgresContainer;
  }

  const baseUri = process.env.JEST_POSTGRES_URI;
  if (baseUri) {
    // Create a unique database for this worker/test suite
    const dbName = `test_${ulid().toLowerCase().substring(18, 25)}`;
    const logger = new Logger('PostgreSqlContainer');
    logger.log(`Creating new database "${dbName}" for test worker`);
    const client = new Client({ connectionString: baseUri });
    await client.connect();
    try {
      await client.query(`CREATE DATABASE "${dbName}"`);
    } finally {
      await client.end();
    }

    const url = new URL(baseUri);
    url.pathname = `/${dbName}`;
    const newUri = url.toString();

    postgresContainer = {
      getConnectionUri: () => newUri,
      stop: async () => {},
    } as unknown as StartedPostgreSqlContainer;
    return postgresContainer;
  }

  const { PostgreSqlContainer } = await import('@testcontainers/postgresql');
  postgresContainer = await new PostgreSqlContainer('postgres:16-alpine')
    .withSharedMemorySize(256 * 1024 * 1024)
    .withCommand(['postgres', '-c', 'fsync=off', '-c', 'full_page_writes=off'])
    .start();

  return postgresContainer;
}

export async function stopPostgresContainer(): Promise<void> {
  if (postgresContainer) {
    await postgresContainer.stop();
    postgresContainer = null;
  }
}

export function getPostgresConnectionUri(): string {
  if (!postgresContainer) {
    throw new Error('Postgres container not started');
  }
  return postgresContainer.getConnectionUri();
}
