#!/bin/sh
set -eu

# Cada instancia parte de los datos iniciales y pierde los cambios al apagarse.
# Por eso PostgreSQL puede omitir fsync: no hay nada que recuperar.
cp -r /demo/pgdata /tmp/pgdata
chmod 700 /tmp/pgdata
pg_ctl -w -D /tmp/pgdata -l /tmp/postgres.log \
    -o "-k /tmp -c listen_addresses='' -c fsync=off -c shared_buffers=64MB" start > /dev/null

node apps/api/scripts/demo-seed.mjs
exec node apps/api/dist/server.js
