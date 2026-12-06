.PHONY: run build tidy docker up down lint test test-db test-ldap frontend-dev frontend-build frontend-test

run:
	go run ./cmd/server

build:
	CGO_ENABLED=0 go build -ldflags="-s -w" -o bin/korechat ./cmd/server

tidy:
	go mod tidy

test:
	go test -race -count=1 ./...

# test-db runs the whole suite including the Postgres tests. It starts a
# throwaway Postgres in Docker (port 54329) and removes it afterwards.
test-db:
	-@docker rm -f korechat-test-pg >/dev/null 2>&1
	docker run -d --name korechat-test-pg -e POSTGRES_USER=korechat -e POSTGRES_PASSWORD=test \
	  -p 54329:5432 postgres:16-alpine >/dev/null
	@until docker exec korechat-test-pg pg_isready -U korechat >/dev/null 2>&1; do sleep 1; done
	@sleep 2
	TEST_DATABASE_URL='postgres://korechat:test@127.0.0.1:54329/postgres?sslmode=disable' \
	  go test -race -count=1 ./... ; status=$$?; docker rm -f korechat-test-pg >/dev/null; exit $$status

# Frontend (Vite). frontend-dev serves on :5173 and proxies the API to :8080.
frontend-dev:
	cd frontend && npm install && npm run dev

frontend-build:
	cd frontend && npm ci && npm run build

# Lints, builds, and loads the bundle in a headless browser with the API mocked.
frontend-test:
	cd frontend && npm ci && npx playwright install chromium && npm run lint && npm test

lint:
	golangci-lint run ./...

docker:
	docker compose build

up:
	docker compose up -d --build

down:
	docker compose down

logs:
	docker compose logs -f

# test-ldap runs the LDAP tests against a throwaway OpenLDAP in Docker (it
# listens on 127.0.0.1 only, ports 3389 and 6636) and stops it afterwards.
# The handler test also needs the Postgres from test-db, so set
# TEST_DATABASE_URL as test-db does, or those tests are skipped.
test-ldap:
	@sh internal/ldapauth/testdata/run-ldap.sh >/dev/null
	TEST_LDAP_URL=ldap://127.0.0.1:3389 TEST_LDAPS_URL=ldaps://localhost:6636 \
	  TEST_LDAP_CA=$(CURDIR)/internal/ldapauth/testdata/.work/certs/ca.crt \
	  go test -count=1 ./internal/ldapauth ./internal/handlers -run 'Real|SignInThrough|Directory'; \
	  status=$$?; docker rm -f kc-testldap >/dev/null 2>&1; exit $$status

