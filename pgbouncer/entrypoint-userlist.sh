#!/bin/sh
# Generates the pgbouncer userlist from env vars so no credentials live in the repo.
# The secret is written in plaintext (inside the container's /tmp only): this lets PgBouncer answer BOTH
# SCRAM-SHA-256 and MD5 for clients and authenticate to PostgreSQL whichever method it requires.
# A double quote in the value is escaped by doubling it, as the userlist format requires.
set -eu

: "${PGBOUNCER_USER:?PGBOUNCER_USER is required}"
: "${PGBOUNCER_PASSWORD:?PGBOUNCER_PASSWORD is required}"

umask 077
u=$(printf '%s' "${PGBOUNCER_USER}" | sed 's/"/""/g')
p=$(printf '%s' "${PGBOUNCER_PASSWORD}" | sed 's/"/""/g')
printf '"%s" "%s"\n' "$u" "$p" > /tmp/userlist.txt

exec pgbouncer -u postgres /etc/pgbouncer/pgbouncer.ini
