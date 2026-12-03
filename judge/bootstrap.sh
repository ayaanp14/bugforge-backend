#!/bin/bash
#
# EC2 user data for the judge instance (Amazon Linux 2023, arm64). Runs once,
# as root, on first boot; backend/judge/README.md has the launch command and
# what each AWS piece is for. Safe to run again by hand.
#
# What it sets up: Docker, and one systemd unit that runs the judge image. The
# unit fetches the judge's token from SSM Parameter Store at every start (the
# instance role may read that one parameter and nothing else) into a root-only
# env file, so the token is never in this script, the user data, the image or
# a process's command line. Which image runs is /etc/codekairo-judge/image —
# a sha tag, written here and replaced by judge/deploy-judge.sh.
set -euo pipefail

IMAGE="${JUDGE_IMAGE:-ghcr.io/ayaanp14/codekairo-judge:latest}"
REGION="ap-south-1"
TOKEN_PARAM="/codekairo/judge/token"

dnf install -y docker
systemctl enable --now docker

install -d -m 0700 /etc/codekairo-judge
[ -s /etc/codekairo-judge/image ] || echo "$IMAGE" > /etc/codekairo-judge/image

cat > /usr/local/sbin/judge-env <<EOF
#!/bin/bash
# Writes the judge's env file from Parameter Store. Root-only, rewritten at
# every start so a rotated token takes effect with a restart.
set -euo pipefail
umask 077
token="\$(aws ssm get-parameter --region $REGION --name $TOKEN_PARAM --with-decryption --query Parameter.Value --output text)"
printf 'ES_AUTH_TOKEN=%s\n' "\$token" > /etc/codekairo-judge/env.tmp
mv /etc/codekairo-judge/env.tmp /etc/codekairo-judge/env
EOF
chmod 0700 /usr/local/sbin/judge-env

# Parallelism = vCPUs: one program per core, the rest wait in go-judge's queue.
cat > /etc/systemd/system/codekairo-judge.service <<'EOF'
[Unit]
Description=CodeKairo code judge (go-judge)
After=docker.service network-online.target
Requires=docker.service
Wants=network-online.target
# Never give up: a pull that fails (registry down, tag not yet published)
# is retried for as long as it takes, not five times and then left dead.
StartLimitIntervalSec=0

[Service]
Restart=always
RestartSec=5
TimeoutStartSec=900
ExecStartPre=/usr/local/sbin/judge-env
ExecStartPre=-/usr/bin/docker rm -f judge
ExecStartPre=/bin/sh -c '/usr/bin/docker pull "$(cat /etc/codekairo-judge/image)"'
# --privileged: go-judge makes namespaces and cgroups for every run, which
# Docker allows only so. The boundary around a program is go-judge's sandbox
# (backend/judge/mount.yaml); the boundary around the box is that it holds
# nothing — no secret but this token, no route to the database.
# --ulimit stack=-1:-1: Docker here caps a container's stack at 10 MB hard
# (inherited from the host), and the sandbox, running as an unprivileged user,
# cannot raise a run's stack past that — every run failed "setrlimit:
# operation not permitted" until this was added. The per-run limit is the
# engine's (src/lib/judge-engine.ts), never unlimited.
ExecStart=/bin/sh -c 'exec /usr/bin/docker run --rm --name judge --privileged --shm-size=1g --ulimit stack=-1:-1 \
  --log-driver=journald -p 5050:5050 --env-file /etc/codekairo-judge/env \
  -e ES_PARALLELISM="$(nproc)" "$(cat /etc/codekairo-judge/image)"'
ExecStop=/usr/bin/docker stop -t 10 judge

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now codekairo-judge.service

# Old images pile up with every deploy; clear the unused ones weekly (a
# systemd timer: Amazon Linux 2023 ships without cron).
cat > /etc/systemd/system/judge-prune.service <<'EOF'
[Unit]
Description=Remove judge images unused for a week

[Service]
Type=oneshot
ExecStart=/usr/bin/docker image prune -af --filter until=168h
EOF
cat > /etc/systemd/system/judge-prune.timer <<'EOF'
[Unit]
Description=Weekly judge image prune

[Timer]
OnCalendar=weekly
Persistent=true

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now judge-prune.timer
