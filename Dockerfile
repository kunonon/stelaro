# Development image. Distributables are built per OS, so there is no production image.
FROM node:26-trixie-slim

# Lines 1 and 2 are the build dependencies Tauri requires on Linux
# (https://v2.tauri.app/start/prerequisites/). Line 3 is the VNC server and noVNC that show the
# container's screen in the host's browser, and the fonts for drawing text. Without fonts-noto-cjk,
# Japanese text does not display. Without openbox (the window manager), the app window can be
# neither moved nor resized. tigervnc-tools provides vncpasswd, which writes the VNC password file
# created on every startup.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      build-essential ca-certificates curl file wget \
      libayatana-appindicator3-dev librsvg2-dev libssl-dev libwebkit2gtk-4.1-dev libxdo-dev \
      fonts-liberation fonts-noto-cjk novnc openbox tigervnc-standalone-server tigervnc-tools websockify \
    && rm -rf /var/lib/apt/lists/*

# When the dev container runs with a non-root uid, Xvnc cannot create the directory for the display
# socket, so create it beforehand.
RUN mkdir -m 1777 /tmp/.X11-unix

# Make noVNC connect to the screen just by opening http://localhost:6080/ (the password is passed in
# the URL that compose.yaml builds). The screen follows the size of the browser, and the app window
# opens maximized. Without maximizing it, the window extends off the screen when the browser is
# small.
RUN ln -s vnc.html /usr/share/novnc/index.html \
    && echo '{"autoconnect": true, "resize": "remote"}' > /usr/share/novnc/defaults.json \
    && sed -i 's|</applications>|<application class="*" type="normal"><maximized>yes</maximized></application></applications>|' \
      /etc/xdg/openbox/rc.xml

# Rust is taken from the official image at a pinned version. When upgrading it, change the version
# in the tag, and also update rust-toolchain.toml and the version written in docs/development.md,
# "Running on the host".
ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:$PATH
COPY --from=rust:1.100.1-slim-trixie /usr/local/rustup /usr/local/rustup
COPY --from=rust:1.100.1-slim-trixie /usr/local/cargo /usr/local/cargo
# Let cargo (lock files) and rustup (fetching the version in rust-toolchain.toml) write even when
# the dev container runs with a non-root uid. The contents of the official image are world-writable,
# but the top-level directories that COPY creates and the components added here are writable only by
# root. chmod -R would copy unchanged files into the layer too and make it large, so fix only what
# is not writable.
RUN rustup component add clippy rustfmt \
    && find "$RUSTUP_HOME" "$CARGO_HOME" ! -perm -o+w -exec chmod a+w {} +

RUN npm install -g pnpm@12.21.0

ENV PNPM_CONFIG_STORE_DIR=/pnpm-store \
    PNPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /app
