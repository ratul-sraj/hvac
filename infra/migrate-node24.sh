#!/usr/bin/env bash
# Runtime only. Leave environment variables, code, permissions and triggers intact.
set -euo pipefail
region=${AWS_REGION:-ap-south-1}
api=${1:-loadlens-api}

upgrade() {
  local name=$1 before runtime revision after
  local args=(--function-name "$name" --region "$region")
  before=$(aws lambda get-function-configuration "${args[@]}" --query '[Runtime,RevisionId]' --output text) || return 1
  read -r runtime revision <<<"$before"
  echo "$name in $region uses $runtime"
  case "$runtime" in
    nodejs24.x) return 0 ;;
    nodejs22.x) ;;
    *) echo "Unexpected runtime, leaving $name unchanged" >&2; return 1 ;;
  esac
  aws lambda update-function-configuration "${args[@]}" --revision-id "$revision" \
    --runtime nodejs24.x --query LastUpdateStatus --output text || return 1
  aws lambda wait function-updated "${args[@]}" || return 1
  after=$(aws lambda get-function-configuration "${args[@]}" --query Runtime --output text) || return 1
  echo "$name verified runtime $after"
  [[ $after == nodejs24.x ]]
}

if [[ $api != --helpers ]]; then
  upgrade "$api"
else
  failed=0
  for name in loadlens-cost-breaker loadlens-alert-push; do
    if ! upgrade "$name"; then
      echo "Could not verify $name on Node 24" >&2
      failed=1
    fi
  done
  exit "$failed"
fi
