#!/bin/sh
# Starts a throwaway OpenLDAP on 127.0.0.1 for the integration test, with a
# test certificate for 127.0.0.1 made on the spot (kept in testdata/.work,
# which git ignores, and made again when it is about to expire). Prints the
# settings the test reads. Stop it with: docker rm -f kc-testldap
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=${1:-$here/.work}
mkdir -p "$work/certs"
cd "$work/certs"
if [ ! -f server.crt ] || ! openssl x509 -checkend 86400 -noout -in server.crt >/dev/null 2>&1; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=kc-test-ca" -keyout ca.key -out ca.crt 2>/dev/null
  openssl req -newkey rsa:2048 -nodes -subj "/CN=localhost" -keyout server.key -out server.csr 2>/dev/null
  printf "subjectAltName=DNS:localhost,IP:127.0.0.1\n" > san.cnf
  openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 2 -extfile san.cnf -out server.crt 2>/dev/null
  chmod 644 *.crt *.key
fi
# The image makes its own Diffie-Hellman parameters when none are given, which
# can take minutes. A standard named group is valid and instant.
[ -f dhparam.pem ] || openssl genpkey -genparam -algorithm DH -pkeyopt group:ffdhe2048 -out dhparam.pem 2>/dev/null
chmod 644 dhparam.pem
cp "$here/people.ldif" "$work/people.ldif"
docker rm -f kc-testldap >/dev/null 2>&1 || true
docker run -d --name kc-testldap \
  -p 127.0.0.1:3389:389 -p 127.0.0.1:6636:636 \
  -e LDAP_ORGANISATION=Example -e LDAP_DOMAIN=example.org -e LDAP_ADMIN_PASSWORD=admin-pass \
  -e LDAP_TLS_CRT_FILENAME=server.crt -e LDAP_TLS_KEY_FILENAME=server.key -e LDAP_TLS_CA_CRT_FILENAME=ca.crt \
  -e LDAP_TLS_VERIFY_CLIENT=never \
  -v "$work/certs:/container/service/slapd/assets/certs" \
  -v "$work/people.ldif:/container/service/slapd/assets/config/bootstrap/ldif/custom/people.ldif" \
  osixia/openldap:1.5.0 --copy-service >/dev/null
for i in $(seq 1 120); do
  # The server first starts briefly without TLS to load the data, then starts
  # for good. Wait for the final one: it answers over TLS.
  if docker exec -e LDAPTLS_REQCERT=never kc-testldap ldapsearch -x -H ldaps://localhost:636 -b dc=example,dc=org -D cn=admin,dc=example,dc=org -w admin-pass "(uid=alice)" dn 2>/dev/null | grep -q "^dn: uid=alice"; then
    echo "export TEST_LDAP_URL=ldap://127.0.0.1:3389"
    echo "export TEST_LDAPS_URL=ldaps://localhost:6636"
    echo "export TEST_LDAP_CA=$work/certs/ca.crt"
    exit 0
  fi
  sleep 1
done
echo "the directory did not come up" >&2
docker logs kc-testldap 2>&1 | tail -20 >&2
exit 1
