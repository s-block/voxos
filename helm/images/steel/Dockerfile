ARG NODE_IMAGE=node:24-trixie-slim@sha256:8ec5d7557396cfe32d21c3f9c13072355ceab22b584578ca4bb28af31120cffe
FROM ${NODE_IMAGE} AS source
ADD --checksum=sha256:055bdf79036e05ab39dd304d42c58adae72cec9a5c8e83458f1e7d0b257978fe https://codeload.github.com/steel-dev/steel-browser/tar.gz/e5902fc50f767702894902916ecf5489de7de457 /tmp/source.tar.gz
RUN mkdir /source && tar -xzf /tmp/source.tar.gz -C /source --strip-components=1
COPY package.json package-lock.json /source/
COPY api-package.json /source/api/package.json
COPY ui-package.json /source/ui/package.json
COPY repl-package.json /source/repl/package.json
COPY patch-source.mjs /tmp/patch-source.mjs
RUN node /tmp/patch-source.mjs
COPY duckdb-storage.test.ts /source/api/src/services/cdp/instrumentation/storage/duckdb-storage.test.ts

FROM source AS redistribution-source
COPY . /source/voxos-build/
RUN mkdir /sources \
    && tar --exclude='*/__tests__' --exclude='*/tests' --exclude='*/test' \
      --exclude='*/node_modules' --exclude='./api/selenium' --exclude='./images' \
      --exclude='.git' -czf /sources/steel-source.tar.gz -C /source .
# An unmodified copy of https://mupdf.com/downloads/archive/mupdf-1.28.1-source.tar.gz,
# so builds do not depend on Artifex's single download host.
ADD --checksum=sha256:dc94c60b2537e2ac9a2d379dd3801545f84a3a302d15c9da358362a1270707c3 https://github.com/s-block/voxos/releases/download/mupdf-1.28.1-source/mupdf-1.28.1-source.tar.gz /sources/mupdf-1.28.1-source.tar.gz
COPY SOURCE.md AGPL-3.0.txt /sources/
RUN chmod 0644 /sources/*


FROM ${NODE_IMAGE} AS base

WORKDIR /app

ENV NODE_ENV="production" \
    PUPPETEER_CACHE_DIR=/app/.cache \
    DISPLAY=:10 \
    PATH="/usr/bin:/app/selenium/driver:${PATH}" \
    CHROME_BIN=/usr/bin/chromium \
    CHROME_PATH=/usr/bin/chromium

LABEL org.opencontainers.image.source="https://github.com/steel-dev/steel-browser"

# Install dependencies
RUN rm -f /etc/apt/apt.conf.d/docker-clean; \
    echo 'Binary::apt::APT::Keep-Downloaded-Packages "true";' > /etc/apt/apt.conf.d/keep-cache; \
    apt-get update -qq && \
    DEBIAN_FRONTEND=noninteractive apt-get -yq dist-upgrade

# Stage 1: Build UI
FROM ${NODE_IMAGE} AS ui-build

WORKDIR /app

# Copy root workspace files for UI build
COPY --from=source /source/package.json /source/package-lock.json ./
COPY --from=source /source/ui/ ./ui/

# Install UI dependencies and build with correct base path
RUN npm ci --include=dev -w ui --ignore-scripts
RUN VITE_API_URL="" VITE_WS_URL="" npm run build -w ui -- --base=/ui

# Stage 2: Build API
FROM base AS api-build

RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y \
    build-essential \
    pkg-config \
    python-is-python3 \
    xvfb

# Copy root workspace files for API build
COPY --from=source /source/package.json /source/package-lock.json ./

# Remove or override the prepare script to avoid husky in Docker
RUN npm pkg set scripts.prepare="echo skip husky"

COPY --from=source /source/api/ ./api/
COPY --from=source /source/LICENSE ./LICENSE

# Install dependencies for API
RUN npm ci --include=dev --workspace=api

# Install dependencies for recorder extension separately
RUN cd api/extensions/recorder && npm ci --include=dev && cd -

# Build the API package
RUN npm run build -w api && npm test -w api -- src/services/file.service.test.ts src/services/cdp/instrumentation/storage/duckdb-storage.test.ts

# Build the recorder extension
RUN cd api/extensions/recorder && \
    npm run build && \
    cd -

# Prune dev dependencies
RUN npm prune --omit=dev -w api
RUN cd api/extensions/recorder && npm prune --omit=dev && cd -

# Cheerio's selector engine expects the isTag re-export removed in domutils 4.
# Remove this bridge when cheerio-select supports domutils 4 directly.
RUN printf '\nexport { isTag } from "domhandler";\n' >> node_modules/domutils/dist/index.js
RUN cd api && node --input-type=module <<'NODE'
import assert from "node:assert/strict";
import { load } from "cheerio";
import { JSDOM } from "jsdom";
const html = '<main><p class="item">first</p><p>second</p></main>';
assert.equal(load(html)("main > p.item").text(), "first");
assert.equal(new JSDOM(html).window.document.querySelector("main > p.item").textContent, "first");
NODE

COPY prepare-runtime.mjs /tmp/prepare-runtime.mjs
RUN node /tmp/prepare-runtime.mjs /app /runtime

# Stage 3: Production
FROM base AS production

# Install production dependencies
RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -yq --no-install-recommends \
    wget \
    nginx \
    gnupg \
    fonts-ipafont-gothic \
    fonts-wqy-zenhei \
    fonts-thai-tlwg \
    fonts-noto-core \
    fonts-freefont-ttf \
    libxss1 \
    xvfb \
    curl \
    unzip \
    dbus \
    dbus-x11 \
    procps \
    x11-xserver-utils

# Install Chrome and ChromeDriver
RUN apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    wget \
    ca-certificates \
    curl \
    unzip \
    # Download and install Chromium
    && apt-get install -y chromium chromium-driver \
    # Clean up
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/* \
    && rm -rf /var/cache/apt/*

RUN mkdir -p /files

# Copy compiled runtime assets and dependency notices from the build stage.
COPY --from=api-build /runtime /app
COPY --from=redistribution-source /sources/ /usr/share/voxos/source/
ADD --checksum=sha256:cd167b9a5d405e8e59fa316f949f7af256834545d0631d72224500dafbc79d0f https://github.com/SeleniumHQ/selenium/releases/download/selenium-4.52.0/selenium-server-4.52.0.jar /app/api/selenium/server/selenium-server.jar
RUN rm -rf /usr/local/lib/node_modules/npm /opt/yarn-* && \
    rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg

# Copy the built UI from ui-build stage into the API container
COPY --from=ui-build /app/ui/dist /app/ui/dist

# Copy entrypoint script
COPY --chmod=755 entrypoint.sh /app/entrypoint.sh
COPY configure-proxy.mjs nginx.conf.template /app/
RUN mkdir -p /files /home/node && chown -R node:node /files /home/node
USER 1000:1000

EXPOSE 3000 9223

ENV HOST_IP=localhost \
    DBUS_SESSION_BUS_ADDRESS=autolaunch:

ENV HOST=127.0.0.1 PORT=3001 CDP_REDIRECT_PORT=3000 DISABLE_CHROME_SANDBOX=false
ENTRYPOINT ["/app/entrypoint.sh"]
