# The code judge

Every Run and Submit on the site, in all thirteen languages: problems, duels,
contests, bug hunts, placement and skill tests, study plans, the online
compiler, Battles. It replaced Judge0, Paiza, Wandbox and Piston on
2026-12-03.

- **Engine**: [go-judge](https://github.com/criyle/go-judge) — a sandbox
  server: `POST /run` with a command, files and limits, answered when the
  program has finished.
- **Image**: `ghcr.io/ayaanp14/codekairo-judge` — go-judge plus the
  toolchains (`Dockerfile`, which says why each version is the one it is).
  Built for arm64 and amd64 by `.github/workflows/judge-image.yml` on any
  push that touches this folder; tagged `sha-<commit>`, and `latest` from
  main. Public: it holds compilers and nothing else.
- **Client**: `src/lib/judge-engine.ts` — how each language is compiled and
  run, the limits, the compiled-program cache, and the mapping of go-judge's
  answers onto the verdicts the rest of the API reads.
- **Gate**: `npx tsx scripts/judge-check.ts` — toolchain versions, verdicts
  and the security boundaries, against whatever `JUDGE_URL` names.

## Where it runs

| | |
| --- | --- |
| Instance | `codekairo-judge` (`i-070aa71540f817c52`), c7g.xlarge (4 vCPU Graviton, 8 GB, ~$72/month), Amazon Linux 2023, ap-south-1a. The account's standard-instance quota is 8 vCPUs, the API takes 2 |
| Address | `172.31.40.50:5050`, private, in the API's subnet — the API's `JUDGE_URL` |
| Security group | `codekairo-judge` (`sg-029d906aee0b1e1ee`): **in** 5050 from the API's group only; **out** 80/443 only |
| Role | `codekairo-judge`: the SSM agent's permissions and `ssm:GetParameter` on its own token — nothing else |
| Token | SecureString `/codekairo/judge/token` in Parameter Store; the API holds the same value as `JUDGE_TOKEN` |
| Boot | `bootstrap.sh` as user data: Docker and the `codekairo-judge` systemd unit |

Graviton on purpose: the site's content was written against Paiza's ARM
machines (C's plain `char` is unsigned there, and the compiler page says so).

## Why the database's secrets are safe from submitted code

Four walls, each enough on its own for the ones after it:

1. **The sandbox** (`mount.yaml`, go-judge's defaults). Every run gets fresh
   mount, PID, IPC, UTS, user and network namespaces; a read-only view of the
   toolchains; empty tmpfs scratch space that is gone afterwards; an
   unprivileged uid; Docker's default seccomp profile; and cgroup limits on
   CPU, memory, processes and output. The network namespace is empty: no
   internet, no DNS, no instance metadata, no route to the API.
   `scripts/judge-check.ts --only security` proves each of those.
2. **The box holds nothing.** No `.env`, no database credentials, no API
   keys: its one secret is its own token. Its role reads that parameter and
   nothing else, and IMDSv2 with a hop limit of 1 keeps even the container
   from asking for the role's credentials.
3. **The network.** The judge accepts connections only from the API's
   security group, and only with the token. Nothing on it can open a
   connection to the API box, whose MySQL and Redis have no published ports
   anyway.
4. **The API trusts nothing it gets back.** It sends a program, its stdin and
   limits; expected answers never leave the API, and the output is size-capped
   and parsed as hostile (`src/lib/batch.ts`).

## Operating it

**Deploy a new image** — after `judge-image.yml` has pushed `sha-<commit>`:

```bash
judge/deploy-judge.sh sha-<commit>
```

It writes the tag, restarts the unit (which pulls it) and waits until the
judge answers. Roll back by deploying the previous tag. Run
`scripts/judge-check.ts` against it (from the API box, the only place that
can reach it) before calling it done.

**Rotate the token** — put a new value in `/codekairo/judge/token`, restart
the judge (`systemctl restart codekairo-judge` over SSM: the unit re-reads
the parameter on every start), then set the same value as `JUDGE_TOKEN` in
the API's `deploy/.env.production` and restart the API. Between the two
restarts every run answers 503.

**Look at it** — SSM Session Manager (`aws ssm start-session --target
<instance>`); `journalctl -u codekairo-judge -f` for its log.

**When it is down** every Run and Submit answers 503 with "the code execution
service is down" — there is no fallback engine. AWS recovers the instance
on a failed system status check (the `codekairo-judge-recover` alarm) and
reboots it on a failed instance check; the unit restarts the container on
any exit. The API logs `[judge] NOT reachable` at boot if it cannot reach it.

**Capacity** — go-judge runs one program per vCPU and queues the rest; the
API gives a request 45 s in that queue (`QUEUE_SLACK_MS`) before it calls the
judge down. If submits start waiting, move to a bigger size (stop, change the
type, start — the private address stays).

## Locally

```bash
cd judge && docker compose up -d     # the published image, on 127.0.0.1:5050
docker compose up -d --build         # or build this folder
```

The API's default `JUDGE_URL` is `http://localhost:5050` with no token. On an
x86 machine you get the amd64 build: identical but for C's signed `char`.
