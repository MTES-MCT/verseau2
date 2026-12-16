/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access */
import { StartedPostgreSqlContainer } from '@testcontainers/postgresql';

export default async function () {
  const postgresContainer = (global as any).__POSTGRES_CONTAINER__ as StartedPostgreSqlContainer;
  if (postgresContainer) {
    await postgresContainer.stop();
  }

  delete process.env.JEST_POSTGRES_URI;
}
