#!/usr/bin/env bash
# Print the SolAnchor History admin key (stored in web/config.local.json).
node -e 'console.log(require(process.argv[1]).adminKey || "No adminKey set")' "$(dirname "$(readlink -f "$0")")/web/config.local.json"
