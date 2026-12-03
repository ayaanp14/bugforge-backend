# syntax=docker/dockerfile:1.7
#
# CodeKairo's code-execution engine: go-judge (github.com/criyle/go-judge)
# and the thirteen toolchains the site judges, in one image.
#
# Every version below is the one Paiza.IO ran when this replaced it
# (2026-12-03), read off Paiza's own containers by probing each language — the
# catalogue, the study plans, the skill-test banks and the compiler pages'
# FAQs were all written and checked against those, so a "newer is better"
# bump here is a content change, not an upgrade. In particular:
#   - Java 18: the Java track teaches records, sealed types and text blocks.
#   - Go 1.19: a skill-test question turns on loop-variable capture, which
#     Go 1.22 changed.
#   - C on Clang 14, on ARM: plain `char` is unsigned there, and the compiler
#     page says so. The production judge is a Graviton box for that reason.
#   - TypeScript 5.9 with its default ES5 target and strict off, plus
#     @types/node 16, run on Node 16.17.1 — exactly Paiza's setup.
#   - Rust with no --edition flag (2015), as Paiza compiled it.
#   - C++ on Clang 18 with Ubuntu 24.04's libstdc++ 13, C++20.
#   - Python 3.11 with numpy 1.26.4 and pandas 2.3.3 (an exercise imports
#     numpy; installed from PyPI by version).
#   - C++ on Clang 18 with libstdc++ 13 (Ubuntu 24.04's), C++20.
#   - Python 3.11 with numpy 1.26.4 and pandas 2.3.3.
# The commands themselves live in the API (src/lib/judge-languages.ts); this
# image only provides the binaries.
#
# Every download is pinned by sha256 (Swift's digests taken from tarballs
# whose release signatures were checked). Built for linux/arm64 (production)
# and linux/amd64 (local development) by .github/workflows/judge-image.yml.

FROM ubuntu:24.04 AS base
ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8

# ── Ruby 3.1.2 from source: Ubuntu 24.04 ships 3.2, which removed APIs 3.1
# still had (Fixnum, File.exists?). Built in its own stage so the compilers
# it needs never reach the runtime image.
FROM base AS ruby
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl gcc make autoconf bison libc6-dev \
      libssl-dev libyaml-dev zlib1g-dev libffi-dev libgmp-dev libreadline-dev \
 && rm -rf /var/lib/apt/lists/*
ARG RUBY_SHA256=61843112389f02b735428b53bb64cf988ad9fb81858b8248e22e57336f24a83e
RUN curl -fsSL -o /tmp/ruby.tgz https://cache.ruby-lang.org/pub/ruby/3.1/ruby-3.1.2.tar.gz \
 && echo "${RUBY_SHA256}  /tmp/ruby.tgz" | sha256sum -c - \
 && mkdir /tmp/ruby && tar xzf /tmp/ruby.tgz -C /tmp/ruby --strip-components=1 \
 && cd /tmp/ruby \
 && ./configure --prefix=/usr/local --disable-install-doc --disable-install-rdoc \
 && make -j"$(nproc)" \
 && make install DESTDIR=/out

# ── Downloads, each checked before it is unpacked.
FROM base AS fetch
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils unzip \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /dl

ARG GO_JUDGE_VERSION=1.14.2
ARG GO_JUDGE_SHA256_amd64=0f38f7a09a4c583585852f54ebdf08b6b852fdc659fed104363d1151ce1f95a8
ARG GO_JUDGE_SHA256_arm64=c24ada7327ffd50a1bb60f3c846acfe557f2772593ce9f078900dc5b55a2fbdc
RUN set -eu; \
    sha="$( [ "$TARGETARCH" = arm64 ] && echo "$GO_JUDGE_SHA256_arm64" || echo "$GO_JUDGE_SHA256_amd64" )"; \
    curl -fsSL -o go-judge "https://github.com/criyle/go-judge/releases/download/v${GO_JUDGE_VERSION}/go-judge_${GO_JUDGE_VERSION}_linux_${TARGETARCH}"; \
    echo "${sha}  go-judge" | sha256sum -c -; \
    mkdir -p /out/opt/go-judge && install -m 0755 go-judge /out/opt/go-judge/go-judge

ARG NODE_SHA256_amd64=06ba2eb34aa385967f5f58c87a44753f83212f6cccea892b33f80a2e7fda8384
ARG NODE_SHA256_arm64=3dfb8fd8f6b97df69cdc56524abc906c50ef1d0bf091188616802e6c7c731389
RUN set -eu; \
    arch="$( [ "$TARGETARCH" = arm64 ] && echo arm64 || echo x64 )"; \
    sha="$( [ "$TARGETARCH" = arm64 ] && echo "$NODE_SHA256_arm64" || echo "$NODE_SHA256_amd64" )"; \
    curl -fsSL -o node.tar.xz "https://nodejs.org/dist/v16.17.1/node-v16.17.1-linux-${arch}.tar.xz"; \
    echo "${sha}  node.tar.xz" | sha256sum -c -; \
    mkdir -p /out/usr/local && tar xJf node.tar.xz -C /out/usr/local --strip-components=1 \
      --exclude='*/share/doc' --exclude='*/share/man' --exclude='*/include' --exclude='*/CHANGELOG.md' --exclude='*/README.md'

ARG GO_SHA256_amd64=464b6b66591f6cf055bc5df90a9750bf5fbc9d038722bb84a9d56a2bea974be6
ARG GO_SHA256_arm64=efa97fac9574fc6ef6c9ff3e3758fb85f1439b046573bf434cccb5e012bd00c8
RUN set -eu; \
    sha="$( [ "$TARGETARCH" = arm64 ] && echo "$GO_SHA256_arm64" || echo "$GO_SHA256_amd64" )"; \
    curl -fsSL -o go.tgz "https://go.dev/dl/go1.19.linux-${TARGETARCH}.tar.gz"; \
    echo "${sha}  go.tgz" | sha256sum -c -; \
    tar xzf go.tgz -C /out/usr/local; \
    rm -rf /out/usr/local/go/test /out/usr/local/go/doc /out/usr/local/go/api /out/usr/local/go/misc

ARG KOTLIN_SHA256=7683f5451ef308eb773a686ee7779a76a95ed8b143c69ac247937619d7ca3a09
RUN set -eu; \
    curl -fsSL -o kotlin.zip https://github.com/JetBrains/kotlin/releases/download/v1.7.10/kotlin-compiler-1.7.10.zip; \
    echo "${KOTLIN_SHA256}  kotlin.zip" | sha256sum -c -; \
    unzip -q kotlin.zip -d /out/opt

# Swift: swift.org signs its tarballs rather than publishing digests. These
# digests are of tarballs whose signatures were checked against swift.org's
# release key on 2026-12-03 ("Good signature from Swift 5.x Release Signing
# Key") — pinned rather than re-verified per build because GitHub's runners
# were served something other than the key file.
ARG SWIFT_SHA256_amd64=e1a56752d80b2b759d9ccceae548bd8bdf21674c2b807b0a2738fdb0ba7034ef
ARG SWIFT_SHA256_arm64=07778e12131f0d405923ff854ee289e49475803e4ca59a0e0e18f4a45fbc6145
RUN set -eu; \
    dir="$( [ "$TARGETARCH" = arm64 ] && echo ubuntu2404-aarch64 || echo ubuntu2404 )"; \
    file="$( [ "$TARGETARCH" = arm64 ] && echo swift-5.10.1-RELEASE-ubuntu24.04-aarch64 || echo swift-5.10.1-RELEASE-ubuntu24.04 )"; \
    sha="$( [ "$TARGETARCH" = arm64 ] && echo "$SWIFT_SHA256_arm64" || echo "$SWIFT_SHA256_amd64" )"; \
    curl -fsSL -o swift.tgz "https://download.swift.org/swift-5.10.1-release/${dir}/swift-5.10.1-RELEASE/${file}.tar.gz"; \
    echo "${sha}  swift.tgz" | sha256sum -c -; \
    mkdir -p /out/opt/swift && tar xzf swift.tgz -C /out/opt/swift --strip-components=1; \
    rm -rf swift.tgz; \
    cd /out/opt/swift/usr; \
    rm -rf bin/lldb* bin/sourcekit-lsp bin/docc bin/swift-format bin/swift-plugin-server bin/repl_swift \
           lib/liblldb* lib/libsourcekitdInProc.so lib/python3* share/docc share/doc share/man lib/swift_static

FROM base
ARG TARGETARCH
# Compilers and runtimes from Ubuntu (Clang 14 and 18, Mono 6.8 — the same
# Ubuntu builds Paiza used), then Python 3.11 and PHP 8.1 from their usual
# PPAs, then what Ruby and Swift need at run time.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl gnupg software-properties-common \
      clang-14 clang-18 gcc libc6-dev libstdc++-13-dev libgcc-13-dev binutils \
      mono-devel \
      libssl3t64 libyaml-0-2 libffi8 libgmp10 libreadline8t64 zlib1g \
      libcurl4t64 libedit2 libsqlite3-0 libxml2 libz3-4 libncurses6 tzdata unzip \
 && add-apt-repository -y ppa:deadsnakes/ppa \
 && add-apt-repository -y ppa:ondrej/php \
 && apt-get update && apt-get install -y --no-install-recommends \
      python3.11 python3.11-venv php8.1-cli php8.1-mbstring php8.1-bcmath php8.1-gmp \
 && python3.11 -m ensurepip \
 && python3.11 -m pip install --no-cache-dir --root-user-action=ignore numpy==1.26.4 pandas==2.3.3 \
 && apt-get purge -y software-properties-common gnupg && apt-get autoremove -y \
 && rm -rf /var/lib/apt/lists/* /usr/share/doc /usr/share/man \
 && mkdir -p /lib64

COPY --from=eclipse-temurin:18.0.2.1_1-jdk /opt/java/openjdk /opt/java/openjdk
COPY --from=rust:1.75.0-slim-bookworm /usr/local/rustup /usr/local/rustup
COPY --from=ruby /out/usr/local /usr/local
COPY --from=fetch /out /

# Stable names for what the API calls, so no command spells a version or an
# architecture: rustc's real binary sits under a triple-named directory, and
# it finds its sysroot from its own path, so the link is enough.
RUN set -eu; \
    rm -rf /usr/local/rustup/toolchains/*/share/doc /usr/local/rustup/toolchains/*/lib/rustlib/src; \
    ln -s /usr/local/rustup/toolchains/1.75.0-*/bin/rustc /usr/local/bin/rustc; \
    ln -s /opt/java/openjdk/bin/java /usr/local/bin/java; \
    ln -s /opt/java/openjdk/bin/javac /usr/local/bin/javac; \
    ln -s /usr/local/go/bin/go /usr/local/bin/go; \
    ln -s /opt/kotlinc/bin/kotlinc /usr/local/bin/kotlinc; \
    ln -s /opt/swift/usr/bin/swiftc /usr/local/bin/swiftc; \
    npm install -g --no-fund --no-audit typescript@5.9.3 @types/node@16.18.126; \
    npm cache clean --force; rm -rf /root/.npm; \
    java -version; go version; rustc --version; node -v; tsc -v; python3.11 --version; \
    php8.1 -v | head -1; ruby -v; mono --version | head -1; clang-14 --version | head -1; \
    clang++-18 --version | head -1; swiftc --version | head -1; JAVA_HOME=/opt/java/openjdk kotlinc -version 2>&1 | tail -1

# The C++ standard library, parsed once: <bits/stdc++.h> under C++20 is
# 164,352 lines, and parsing it was 2.2 of a problem's 2.8-second compile.
# The flags must be exactly the engine's (src/lib/judge-engine.ts CPP_PCH,
# withPch) or clang refuses the file — the engine then compiles without it
# and logs a warning. Under /usr, so the sandbox's read-only /usr has it.
RUN set -eu; \
    header="$(ls /usr/include/*-linux-gnu/c++/13/bits/stdc++.h)"; \
    mkdir -p /usr/local/lib/codekairo; \
    clang++-18 -std=c++20 -O2 -x c++-header "$header" -o /usr/local/lib/codekairo/stdc++.h.pch; \
    ls -la /usr/local/lib/codekairo/stdc++.h.pch

# Compiler start-up, paid once here instead of on every compile (measured on
# the production judge, 2026-12-03, Two Sum's generated program):
#   - javac and kotlinc are JVM programs that load the same few thousand
#     classes every time: a class-data-sharing archive of them, made by
#     compiling a real program once, cut javac 517 → 298 ms and kotlinc
#     (with C1-only JIT and the serial GC, the flags the engine passes)
#     4.0 → 3.1 s. A JVM that cannot use an archive just ignores it.
#   - swiftc rebuilt the Foundation/Glibc clang modules into an empty cache on
#     every compile: a warm cache, read-only, cut 1.58 → 1.10 s. An import it
#     lacks makes the engine fall back to a private cache (judge-engine).
# The flags here must match src/lib/judge-engine.ts JVM_COMPILE_FLAGS and the
# Swift fast path exactly; judge/warmup holds the programs compiled.
COPY warmup /tmp/warmup
RUN set -eu; \
    A=/usr/local/lib/codekairo; mkdir -p "$A"; cd /tmp/warmup; \
    javac -J-XX:TieredStopAtLevel=1 -J-XX:+UseSerialGC -J-XX:ArchiveClassesAtExit="$A/javac.jsa" -J-Xlog:disable -encoding UTF-8 -d /tmp/warmup/java Main.java; \
    JAVA_HOME=/opt/java/openjdk JAVA_OPTS="-XX:TieredStopAtLevel=1 -XX:+UseSerialGC -Xmx1g -Xss4m -XX:ArchiveClassesAtExit=$A/kotlinc.jsa -Xlog:disable" \
      kotlinc Main.kt -d /tmp/warmup/Main.jar 2>/dev/null; \
    swiftc -O -module-cache-path "$A/swift-module-cache" -o /tmp/warmup/swift-main Main.swift; \
    chmod -R a+rX "$A"; ls -la "$A"; du -sh "$A/swift-module-cache"; \
    cd / && rm -rf /tmp/warmup

COPY mount.yaml /opt/go-judge/mount.yaml
WORKDIR /opt/go-judge
# go-judge reads its settings from ES_* variables (ES_AUTH_TOKEN, ES_PARALLELISM,
# ES_FILE_TIMEOUT …) — the token goes in that way, never on the command line.
# ES_CONTAINER_CRED_START: without it a program runs as root inside its user
# namespace (powerless outside it, but root all the same); with it, as the
# mount.yaml uid, 1536. scripts/judge-check.ts holds it to that.
ENV ES_MOUNT_CONF=/opt/go-judge/mount.yaml ES_DIR=/var/lib/go-judge ES_FILE_TIMEOUT=15m     ES_CONTAINER_CRED_START=10000
RUN mkdir -p /var/lib/go-judge
EXPOSE 5050
ENTRYPOINT ["/opt/go-judge/go-judge"]
