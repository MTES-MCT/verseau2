import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, Wait } from 'testcontainers';

export function startPostgres() {
  return new PostgreSqlContainer('postgres:16-alpine')
    .withTmpFs({ '/var/lib/postgresql/data': 'rw,size=1g' })
    .withSharedMemorySize(256 * 1024 * 1024)
    .withCommand(['postgres', '-c', 'fsync=off', '-c', 'full_page_writes=off'])
    .start();
}

export function startS3Mock() {
  return new GenericContainer('adobe/s3mock:4.7.0')
    .withExposedPorts(9090)
    .withWaitStrategy(Wait.forHttp('/favicon.ico', 9090))
    .start();
}

export function startMinio() {
  return new GenericContainer('bitnamilegacy/minio:2025.7.23-debian-12-r5')
    .withEnvironment({ MINIO_ROOT_USER: 'test-access', MINIO_ROOT_PASSWORD: 'test-secret' })
    .withEntrypoint(['/opt/bitnami/minio/bin/minio'])
    .withCommand(['server', '/tmp/data'])
    .withExposedPorts(9000)
    .withWaitStrategy(Wait.forHttp('/minio/health/ready', 9000))
    .start();
}
