#!/bin/sh
# Renders /config.js from container env before nginx starts (#566).
# The nginx image's entrypoint sources every /docker-entrypoint.d/*.sh at
# startup (as uid 101, #1096), so each container gets a config.js reflecting
# its own OIDC issuer / deploy mode without a rebuild. SPA consumption is #607.
set -eu

node /opt/render-config.mjs > /usr/share/nginx/html/config.js
echo "render-config: wrote /usr/share/nginx/html/config.js"

# The install's Content-Security-Policy (#1285), as an nginx include outside
# the web root. A config it can't turn into a policy (e.g. BASEMAP_MODE=custom
# with no style URL) exits non-zero, and set -e stops the container rather
# than serving no policy.
node /opt/render-csp-headers.mjs > /var/cache/nginx/csp-headers.conf
echo "render-config: wrote /var/cache/nginx/csp-headers.conf"
