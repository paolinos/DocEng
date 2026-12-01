.PHONY: help build build-mac build-mac-arm build-mac-x64 build-win build-linux test run typecheck clean

help:
	@echo "DocEng — available targets:"
	@echo ""
	@echo "Development:"
	@echo "  run           Run the application with the Tauri dev server (starts Vite too)"
	@echo "  test          Run the frontend (jest) and Rust (cargo test) suites"
	@echo "  typecheck     Type-check the frontend"
	@echo ""
	@echo "Build (release bundles, unsigned by default):"
	@echo "  build         Build for the current host platform"
	@echo "  build-mac     Build a macOS universal binary (x86_64 + arm64; run on macOS)"
	@echo "  build-mac-arm Build a macOS arm64 binary"
	@echo "  build-mac-x64 Build a macOS x86_64 binary"
	@echo "  build-win     Build a Windows x64 installer (run on Windows)"
	@echo "  build-linux   Build a Debian x64 package (run on Linux)"
	@echo ""
	@echo "Utilities:"
	@echo "  clean         Remove build artifacts (dist/ and src-tauri/target/)"
	@echo "  help          Show this help message"
	@echo ""
	@echo "Use 'make <target>' to run a specific target."

NPM := npm

# Default build target for the current host platform.
build:
	npx tauri build

# macOS universal build (x86_64 + aarch64).
# Must be run on macOS with both targets installed.
build-mac:
	npx tauri build --target universal-apple-darwin

build-mac-arm:
	npx tauri build --target aarch64-apple-darwin

# Windows x64 build.
# Must be run on Windows with the MSVC toolchain.
build-win:
	npx tauri build --target x86_64-pc-windows-msvc

# Debian x64 build.
# Must be run on Linux with the Debian tooling available.
build-linux:
	npx tauri build --target x86_64-unknown-linux-gnu

# Run frontend and Tauri test suites.
test:
	$(NPM) test
	cd src-tauri && cargo test

# Run the Tauri development server.
run:
	npx tauri dev

# Type-check the frontend.
typecheck:
	npx tsc --noEmit

# Clean build artifacts.
clean:
	rm -rf dist
	cd src-tauri && cargo clean
