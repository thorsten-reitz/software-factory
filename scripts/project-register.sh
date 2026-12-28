#!/usr/bin/env bash
# Host-only #136: register the resource and pause it in one #49 config
# transaction. No repair, labels, board, environments, or automatic start.
set -euo pipefail
. "$(dirname "$0")/lib/config.sh"
repo="${1:?}"; actor="${2:?}"
valid_repo "$repo" && valid_login "$actor" || exit 2
config_edit "${FACTORY_CONFIG:-/etc/software-factory/config.json}" '
  ($repo | ascii_downcase) as $key
  | if ((.policySources // {}) | any(.[]; (.repo | ascii_downcase) == $key))
      then error("policy source")
    elif (.repos | any(.[]; ascii_downcase == $key))
      then if ((.repos | index($repo)) and (.paused | has($repo))) then . else error("registration changed") end
    elif ((.paused // {}) | keys | any(.[]; ascii_downcase == $key))
      then error("pause changed")
    else .repos += [$repo] | .paused[$repo] = {by:$actor, at:(now | todateiso8601)}
    end
' --arg repo "$repo" --arg actor "$actor"
