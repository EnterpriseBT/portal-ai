FROM node:22 AS dev

# Pin npm to the version that writes package-lock.json (package.json's
# `packageManager`). node:22 bundles npm 10, which re-serializes the lockfile
# on every `npm i`: it drops the platform packages' `libc` fields and rewrites
# dev/peer flags. onCreateCommand's install then leaves a lockfile diff on
# every container boot. Bump this and `packageManager` together.
RUN npm install -g npm@11.21.1

# Install git, git autocomplete, ngrok CLI, and AWS CLI v2. redis-tools gives
# redis-cli, for inspecting the dev Redis (turn locks, job queues) like psql
# does the database.
RUN apt-get update && apt-get install -y \
    git \
    bash-completion \
    curl \
    gnupg \
    unzip \
    jq \
    postgresql-client \
    redis-tools \
    && curl -fsSL https://ngrok-agent.s3.amazonaws.com/ngrok.asc | tee /etc/apt/trusted.gpg.d/ngrok.asc >/dev/null \
    && echo "deb https://ngrok-agent.s3.amazonaws.com buster main" | tee /etc/apt/sources.list.d/ngrok.list \
    && apt-get update && apt-get install -y ngrok \
    && rm -rf /var/lib/apt/lists/* \
    && ARCH=$(uname -m) \
    && curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-${ARCH}.zip" -o /tmp/awscliv2.zip \
    && unzip /tmp/awscliv2.zip -d /tmp \
    && /tmp/aws/install \
    && rm -rf /tmp/awscliv2.zip /tmp/aws \
    && case "$ARCH" in \
        x86_64) SMP_URL="ubuntu_64bit" ;; \
        aarch64) SMP_URL="ubuntu_arm64" ;; \
        *) echo "Unsupported arch for session-manager-plugin: $ARCH" && exit 1 ;; \
    esac \
    && curl -fsSL "https://s3.amazonaws.com/session-manager-downloads/plugin/latest/${SMP_URL}/session-manager-plugin.deb" -o /tmp/ssm.deb \
    && dpkg -i /tmp/ssm.deb \
    && rm /tmp/ssm.deb

# AWS CLI v2 pages output through `less` by default; `less` isn't installed
# in this image, so disable the pager globally.
ENV AWS_PAGER=""

# Install Docker CLI (for building/pushing images via host Docker socket)
RUN curl -fsSL https://download.docker.com/linux/debian/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/debian $(. /etc/os-release && echo $VERSION_CODENAME) stable" \
    | tee /etc/apt/sources.list.d/docker.list > /dev/null \
    && apt-get update && apt-get install -y docker-ce-cli \
    && rm -rf /var/lib/apt/lists/*

# Install GitHub CLI so the in-container Claude session can open PRs / manage
# issues / read CI runs without leaving the devcontainer. Uses the official
# cli.github.com apt repo so updates flow through the normal apt cycle.
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
    | dd of=/etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
    | tee /etc/apt/sources.list.d/github-cli.list > /dev/null \
    && apt-get update && apt-get install -y gh \
    && rm -rf /var/lib/apt/lists/*

# Install Stripe CLI (webhook forwarding for local billing dev: `stripe listen
# --forward-to localhost:3001/api/webhooks/stripe`, #176). Official apt repo.
RUN curl -fsSL https://packages.stripe.dev/api/security/keypair/stripe-cli-gpg/public \
    | gpg --dearmor -o /etc/apt/keyrings/stripe.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/stripe.gpg] https://packages.stripe.dev/stripe-cli-debian-local stable main" \
    | tee /etc/apt/sources.list.d/stripe.list > /dev/null \
    && apt-get update && apt-get install -y stripe \
    && rm -rf /var/lib/apt/lists/*

# Install Auth0 CLI (tenant administration from the devcontainer). No apt repo —
# the official installer drops the arch-appropriate release binary.
RUN curl -sSfL https://raw.githubusercontent.com/auth0/auth0-cli/main/install.sh \
    | sh -s -- -b /usr/local/bin

# Install Helm (chart lint/template for the L2 install package, #566) so
# `helm lint` / `helm template` run locally in the devcontainer, matching the
# check the Static Checks CI runs against deploy/helm/portalai.
#
# Installed from the get.helm.sh release tarball, NOT the baltocdn apt repo:
# baltocdn chains to ISRG Root YR, a root that Debian bookworm's newest
# ca-certificates (20250419) does not carry, so curl fails cert verification
# there and the build dies. No trust-store upgrade fixes it. apt bought us
# nothing here anyway — this image is rebuilt, never `apt upgrade`d.
ARG HELM_VERSION=3.19.0
RUN ARCH="$(dpkg --print-architecture)" \
    && curl -fsSL "https://get.helm.sh/helm-v${HELM_VERSION}-linux-${ARCH}.tar.gz" -o /tmp/helm.tgz \
    && tar -xzf /tmp/helm.tgz -C /tmp \
    && install -m 0755 "/tmp/linux-${ARCH}/helm" /usr/local/bin/helm \
    && rm -rf /tmp/helm.tgz "/tmp/linux-${ARCH}" \
    && helm version --short

# Install kubectl (#946) to drive a Kubernetes cluster that runs OUTSIDE this
# container: the local mock client install targets Docker Desktop's built-in
# cluster on the host. Client only; keep it within one minor of that cluster.
# Release binary from dl.k8s.io, verified against its published sha256.
ARG KUBECTL_VERSION=1.37.2
RUN ARCH="$(dpkg --print-architecture)" \
    && curl -fsSL "https://dl.k8s.io/release/v${KUBECTL_VERSION}/bin/linux/${ARCH}/kubectl" -o /tmp/kubectl \
    && echo "$(curl -fsSL "https://dl.k8s.io/release/v${KUBECTL_VERSION}/bin/linux/${ARCH}/kubectl.sha256")  /tmp/kubectl" | sha256sum --check \
    && install -m 0755 /tmp/kubectl /usr/local/bin/kubectl \
    && rm /tmp/kubectl \
    && kubectl version --client

# Install Claude CLI
RUN curl -fsSL https://claude.ai/install.sh | bash
ENV PATH="/root/.local/bin:${PATH}"

# Install the Playwright Chromium browser + its apt libraries, baked into an
# image layer (#304). Browsers default to ~/.cache/ms-playwright, which is on
# no persisted mount — only ~/.claude is bind-mounted, and /workspace is the
# repo bind-mount — so pin PLAYWRIGHT_BROWSERS_PATH to a path the image keeps.
# --with-deps pulls the system libraries headless Chromium needs.
#
# Two consumers drive a browser, and each must get the exact build its own
# Playwright shipped with — a Playwright launches only the browser revision it
# bundles, so one shared install cannot serve both:
#   1. packages/e2e's @playwright/test (1.62.1) — first RUN below, same pin.
#   2. the @playwright/mcp pin in .mcp.json — second RUN below, which installs
#      through the MCP package's own `install-browser` so the revision tracks
#      that pin by construction (no third version literal to keep in sync).
# Bumping either pin means updating its RUN line here and rebuilding.
# node_modules is not present at image-build time, so install via a pinned
# `npx` rather than the workspace binary. Chromium-only for now (the agent
# walks one browser); the matrix widens when CI specs land.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN npx --yes playwright@1.62.1 install --with-deps chromium
RUN npx --yes @playwright/mcp@0.0.80 install-browser chrome-for-testing

# Put the Portal operator CLIs and turbo on PATH so developers run `portalops`
# / `portalai` / `turbo` directly instead of `npx <tool>`. The bins are
# workspace symlinks npm creates under the root node_modules/.bin on `npm i`;
# the repo is bind-mounted at /workspace at runtime, so these links are
# dangling at image-build time and resolve once onCreateCommand's install
# populates node_modules/.bin. /usr/local/bin is already on PATH.
#
# turbo is symlinked rather than `npm install -g turbo` on purpose (#454): a
# globally pinned version could differ from the lockfile's, and two turbo
# versions compute DIFFERENT task hashes — so a developer and CI would silently
# disagree about what is cached. The symlink makes the CLI *be* the lockfile's
# turbo, so drift is structurally impossible.
#
# No cache credentials are baked into the image, and the devcontainer is not
# linked to the remote cache. See docs/LOCAL_DEVELOPMENT.md for why a developer
# machine reads at most, and never writes.
RUN ln -sf /workspace/node_modules/.bin/portalops /usr/local/bin/portalops \
    && ln -sf /workspace/node_modules/.bin/portalai /usr/local/bin/portalai \
    && ln -sf /workspace/node_modules/.bin/turbo /usr/local/bin/turbo

# Enable bash completion (git completion is included automatically)
RUN printf 'if [ -f /usr/share/bash-completion/bash_completion ]; then\n  . /usr/share/bash-completion/bash_completion\nfi\n' >> ~/.bashrc

# Set working directory
WORKDIR /workspace

# Default command
CMD ["node"]
