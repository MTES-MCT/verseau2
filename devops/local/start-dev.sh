#!/bin/sh

find_available_port() {
  node - "$@" <<'JS'
const { createServer } = require('node:net');
const [name, requestedPort, firstPort, lastPort, host] = process.argv.slice(2);

if (!/^\d+$/.test(requestedPort) || Number(requestedPort) < Number(firstPort) || Number(requestedPort) > Number(lastPort)) {
  console.error(`${name} must be a port between ${firstPort} and ${lastPort} (got ${requestedPort}).`);
  process.exit(1);
}

function checkPort(port) {
  const server = createServer((socket) => socket.destroy());
  server.once('error', (error) => {
    if (error.code !== 'EADDRINUSE') {
      throw error;
    }
    if (port === Number(lastPort)) {
      console.error(`No available port for ${name} in ${requestedPort}–${lastPort}.`);
      process.exitCode = 1;
      return;
    }
    checkPort(port + 1);
  });
  server.listen({ port, host }, () => {
    server.close(() => console.log(port));
  });
}

checkPort(Number(requestedPort));
JS
}

FRONTEND_PORT=$(find_available_port FRONTEND_PORT "${FRONTEND_PORT:-5180}" 5180 5190 0.0.0.0) || exit 1
PORT=$(find_available_port PORT "${PORT:-3010}" 3010 3020) || exit 1
export FRONTEND_PORT PORT
export DATABASE_URL="${DATABASE_URL:-postgresql://postgres:postgres@host.docker.internal:5432/verseau2}"
export S3_ENDPOINT="${S3_ENDPOINT:-http://s3mock.verseau2-local.orb.local}"
export SFTP_PROVIDER="${SFTP_PROVIDER:-mock}"
export OIDC_REDIRECT_URI="${OIDC_REDIRECT_URI:-http://localhost:$FRONTEND_PORT/callback}"
export CORS_ORIGIN="${CORS_ORIGIN:-http://localhost:$FRONTEND_PORT}"
export VITE_API_BASE_URL="${VITE_API_BASE_URL:-http://localhost:$PORT/api}"

printf 'Frontend: http://localhost:%s\nAPI: http://localhost:%s/api\n' "$FRONTEND_PORT" "$PORT"

exec pnpm exec concurrently "pnpm dev:back" \
  'pnpm --filter front dev --host 0.0.0.0 --port "$FRONTEND_PORT" --strictPort'
