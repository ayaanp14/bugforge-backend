#!/usr/bin/env bash
#
# Put a published judge image on the judge instance, from any machine with the
# AWS CLI signed in to the account:
#
#   judge/deploy-judge.sh sha-<commit>     # a tag .github/workflows/judge-image.yml pushed
#
# Through SSM Run Command (no SSH — the box has no open port but the judge's,
# and that one only to the API). Writes the tag, restarts the unit, which pulls
# it, and waits for the judge to answer on its own port. To go back, deploy
# the previous tag the same way.
set -euo pipefail

TAG="${1:?usage: deploy-judge.sh sha-<commit>}"
case "$TAG" in sha-*|latest) ;; *) echo "expected a sha-<commit> tag"; exit 1 ;; esac
IMAGE="ghcr.io/ayaanp14/codekairo-judge:${TAG}"
REGION="ap-south-1"
INSTANCE_ID="${JUDGE_INSTANCE_ID:-$(aws ec2 describe-instances --region "$REGION" \
  --filters Name=tag:Name,Values=codekairo-judge Name=instance-state-name,Values=running \
  --query 'Reservations[0].Instances[0].InstanceId' --output text)}"
[ "$INSTANCE_ID" != "None" ] || { echo "no running codekairo-judge instance"; exit 1; }

# The token is read on the box from its own env file, never sent from here.
read -r -d '' SCRIPT <<EOF || true
set -e
# Pull while the old judge is still serving, so the restart below is only
# the container swap (~5 s), which the API rides out by retrying refused
# connections (src/lib/judge-engine.ts RESTART_WINDOW_MS).
docker pull -q "$IMAGE"
echo "$IMAGE" > /etc/codekairo-judge/image
systemctl restart codekairo-judge.service
for i in \$(seq 1 120); do
  token=\$(sed -n 's/^ES_AUTH_TOKEN=//p' /etc/codekairo-judge/env)
  if curl -fsS -m 2 -H "Authorization: Bearer \$token" http://127.0.0.1:5050/version; then echo; echo "judge is up on $IMAGE"; exit 0; fi
  sleep 5
done
journalctl -u codekairo-judge.service -n 40 --no-pager
exit 1
EOF

PARAMS="$(python3 -c 'import json,sys; print(json.dumps({"commands": [sys.argv[1]]}))' "$SCRIPT" 2>/dev/null \
  || node -e 'console.log(JSON.stringify({commands: [process.argv[1]]}))' "$SCRIPT")"
CMD_ID="$(aws ssm send-command --region "$REGION" --instance-ids "$INSTANCE_ID" \
  --document-name AWS-RunShellScript --comment "deploy judge $TAG" \
  --parameters "$PARAMS" --timeout-seconds 900 --query Command.CommandId --output text)"
echo "deploying $IMAGE to $INSTANCE_ID (command $CMD_ID)"
aws ssm wait command-executed --region "$REGION" --command-id "$CMD_ID" --instance-id "$INSTANCE_ID" || true
aws ssm get-command-invocation --region "$REGION" --command-id "$CMD_ID" --instance-id "$INSTANCE_ID" \
  --query '[Status, StandardOutputContent, StandardErrorContent]' --output text
