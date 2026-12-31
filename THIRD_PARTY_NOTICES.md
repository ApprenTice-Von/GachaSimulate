# Third-party notices

GachaSimulate includes or uses third-party components that remain under their own licenses:

- `fonts/IBMPlexSansSC/`: SIL Open Font License 1.1 (`@ibm/plex-sans-sc@1.1.0`, unmodified hinted WOFF2 webfonts). The copyright notice and license text are in [`third_party/licenses/IBMPlexSansSC-OFL-1.1.txt`](third_party/licenses/IBMPlexSansSC-OFL-1.1.txt). Original license file is retained in the font directory.
- `fonts/JetBrainsMono/`: SIL Open Font License 1.1. The copyright notice and license text are in [`third_party/licenses/JetBrainsMono-OFL-1.1.txt`](third_party/licenses/JetBrainsMono-OFL-1.1.txt), with the [upstream authors](third_party/licenses/JetBrainsMono-AUTHORS.txt). Original license and author files are retained in the font directory.
- Production npm dependencies: their package notices and license texts are collected at build time in `THIRD_PARTY_LICENSES.txt` and installed under `licenses/`.
- Rust runtime dependencies (Tauri desktop executable and `gachasimulate-worker`): their crate notices and license texts are collected at build time in `THIRD_PARTY_RUST_LICENSES.txt` via `pnpm run prepare:tauri-licenses` and installed under `licenses/`. Reviewed verbatim upstream texts for crates whose crates.io tarballs omit a standalone license file are stored in [`third_party/licenses/webview2-rs-MIT.txt`](third_party/licenses/webview2-rs-MIT.txt), [`third_party/licenses/rust-brotli-BSD-3-Clause.txt`](third_party/licenses/rust-brotli-BSD-3-Clause.txt), and [`third_party/licenses/stylo-MPL-2.0.txt`](third_party/licenses/stylo-MPL-2.0.txt).

FFmpeg and its dependencies are covered by the existing dedicated FFmpeg distribution materials and are not part of the application npm or Rust license inventories.
