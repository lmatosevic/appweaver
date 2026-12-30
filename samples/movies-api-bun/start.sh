#!/bin/sh

set -e

if [ "$1" ]; then
  role="$1"
else
  role="app"
fi

if [ "$role" = "app" ]; then
  echo "Starting application..."
  # Replaces the shell, so the signal stopping the container reaches the application
  exec bun ./node_modules/.bin/weaver start

elif [ "$role" = "migrations" ]; then
  echo "Executing migrations..."
  bun weaver migrate

elif [ "$role" = "seed" ]; then
  echo "Seeding database..."
  bun weaver seed

else
  echo "Could not match the container role \"$role\""
  exit 1
fi
