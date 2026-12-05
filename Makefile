.PHONY: run build tidy docker up down lint test test-db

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
