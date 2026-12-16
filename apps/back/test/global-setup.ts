/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access */
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

/**
 * Echoue vite avec le diagnostic Docker si le daemon est injoignable ou ne repond pas,
 * au lieu de laisser les tests tourner en boucle jusqu'au timeout Jest.
 */
async function assertDockerAvailable(): Promise<void> {
  try {
    await execAsync('docker info --format "{{.ServerVersion}}"', { timeout: 15_000 });
  } catch (error) {
    throw new Error(
      'Docker est indisponible : les tests e2e ne peuvent pas demarrer leur conteneur Postgres. ' +
        `Verifiez que le daemon et la commande docker sont accessibles (docker info). Detail : ${String(error)}`,
      { cause: error },
    );
  }
}

export default async function () {
  await assertDockerAvailable();

  const postgresContainer = await new PostgreSqlContainer('postgres:16-alpine')
    .withTmpFs({ '/var/lib/postgresql/data': 'rw,size=1g' })
    .withSharedMemorySize(256 * 1024 * 1024)
    .withCommand(['postgres', '-c', 'fsync=off', '-c', 'full_page_writes=off'])
    .start();

  (global as any).__POSTGRES_CONTAINER__ = postgresContainer;

  // Both E2E projects share this setup. Only this Jest run's workers inherit the URI.
  process.env.JEST_POSTGRES_URI = postgresContainer.getConnectionUri();
}
