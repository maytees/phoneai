#!/bin/bash
# Creates the local code-signing certificate phoneai is signed with ("phoneai Local Signing"),
# unless the keychain already has it. With the same certificate on every build, macOS keeps
# Screen Recording and Input Monitoring granted across rebuilds.
#
#   scripts/signing-cert.sh [keychain]    (default: your login keychain)
set -euo pipefail

NAME="phoneai Local Signing"
KEYCHAIN="${1:-$HOME/Library/Keychains/login.keychain-db}"

if security find-identity -p codesigning "$KEYCHAIN" 2>/dev/null | grep -q "\"$NAME\""; then
  exit 0
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

cat > "$WORK/cert.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
EOF

openssl req -x509 -newkey rsa:2048 -keyout "$WORK/key.pem" -out "$WORK/cert.pem" -days 3650 -nodes -config "$WORK/cert.cnf" 2>/dev/null
# OpenSSL 3 needs -legacy for a .p12 the macOS keychain can read; LibreSSL (the macOS default) has no such flag.
openssl pkcs12 -export -legacy -inkey "$WORK/key.pem" -in "$WORK/cert.pem" -name "$NAME" -out "$WORK/id.p12" -passout pass:phoneai 2>/dev/null \
  || openssl pkcs12 -export -inkey "$WORK/key.pem" -in "$WORK/cert.pem" -name "$NAME" -out "$WORK/id.p12" -passout pass:phoneai
security import "$WORK/id.p12" -k "$KEYCHAIN" -P phoneai -T /usr/bin/codesign >/dev/null

echo "Created the \"$NAME\" code-signing certificate in your keychain."
