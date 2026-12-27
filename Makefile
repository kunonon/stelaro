.PHONY: up down shell logs url install build check host

# On a Linux host, run the dev container with the host's uid and gid so that files written to the
# working tree belong to the user. macOS does not pass them because Docker Desktop remaps ownership
# (it works as root). Running docker compose up directly does not pass them, so on Linux start with
# make up.
ifeq ($(shell uname),Linux)
export HOST_UID := $(shell id -u)
export HOST_GID := $(shell id -g)
endif

# Start the app in development mode. The development Kubernetes cluster (k3s) starts with it. Open
# the screen at the URL printed after make up (novnc-url.local in the working tree). The first Rust
# build takes about 10 minutes. Watch the progress with make logs.
up:
	docker compose up -d --build

down:
	docker compose down

shell:
	docker compose exec dev bash

logs:
	docker compose logs -f dev

# After make up, print the password-protected URL of the screen.
url:
	@cat novnc-url.local

# Start the app in development mode on the host (such as macOS). It is for a person to check it on
# that OS's screen. It does not install anything and runs the debug build as is. The host needs
# Node, pnpm and Rust. It sees the same source as make up, so if both run at the same time, both
# screens follow changes. node_modules and src-tauri/target do not mix, because the container side
# keeps them in volumes.
host:
	pnpm install --frozen-lockfile
	pnpm tauri dev

# The following run inside the container started with make up (so as not to compete with another
# container for ports and volumes).
install:
	docker compose exec dev pnpm install

# Release build. The resulting executable is placed at src-tauri/target/release/stelaro in the
# container. Before starting, old build artifacts are removed automatically
# (scripts/prune-target.mjs; make up, make host and make check remove them too).
build:
	docker compose exec dev pnpm tauri build --no-bundle

# Lint (including the layer dependency rules), type check, tests, and the Rust format check, lint
# and tests. The Rust tests that connect to the development cluster are not included (run them with
# cargo test -- --ignored).
check:
	docker compose exec dev sh -c "pnpm lint && pnpm compile && pnpm test && cd src-tauri && cargo fmt --check && cargo clippy --locked --all-targets -- -D warnings && cargo test --locked"
	docker compose exec dev node scripts/prune-target.mjs
