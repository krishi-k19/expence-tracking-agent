#!/bin/sh
set -e

if [ -d "src" ]; then
  npx prisma generate
fi
npx prisma migrate deploy
node prisma/seed.mjs

exec "$@"
