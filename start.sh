#!/bin/sh
set -e

# Run migrations
echo "Runnning database migrations..."
npx drizzle-kit push

# Start the application
echo "Starting application..."
exec npx fastify start -a 0.0.0.0 -l info -P dist/app.js
