#!/bin/bash
# Makes the three keys every IDCP installation needs and writes them into an env file. A key that is in the file
# already is kept: the script never shows or replaces one.
#
#   scripts/make-secrets.sh [file]        default: .env in the current folder
#
#   IDFP_SECRET_KEY     master key for stored passwords and keys (keep a copy somewhere safe, apart from backups)
#   IDFP_JWT_SECRET     signs the sign-in tokens
#   IDFP_WORKER_TOKEN   the run drivers' token
FILE=${1:-.env}
touch "$FILE" && chmod 600 "$FILE"
for key in IDFP_SECRET_KEY IDFP_JWT_SECRET IDFP_WORKER_TOKEN; do
  if grep -qE "^$key=.+" "$FILE"; then echo "  $key is set already (kept)"; continue; fi
  value=$(openssl rand -base64 32 2>/dev/null || head -c 32 /dev/urandom | base64)
  if grep -qE "^$key=" "$FILE"; then
    tmp=$(mktemp)
    awk -v k="$key" -v v="$value" 'index($0, k "=") == 1 { print k "=" v; next } { print }' "$FILE" > "$tmp"
    cat "$tmp" > "$FILE"; rm -f "$tmp"
  else
    printf '%s=%s\n' "$key" "$value" >> "$FILE"
  fi
  echo "  $key made"
done
echo "The keys are in $FILE"
