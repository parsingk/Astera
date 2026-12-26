#!/usr/bin/env bash
# Installs the Linux Host package in a clean Ubuntu container and starts a Runtime from it, as a person on a server
# would (docs/superpowers/specs/2026-12-21-headless-host-package-design.md §6). Run as root in the container, with the
# folder holding the built packages:
#
#   docker run --rm -v "$PWD/dist-installer:/artifacts:ro" -v "$PWD/scripts:/scripts:ro" ubuntu:24.04 \
#     bash /scripts/host-package-smoke.sh /artifacts
#
# Each user runs through `su`, which has no user systemd bus: the service check must say so and not fail.
set -euo pipefail
A=${1:?usage: host-package-smoke.sh <folder holding the packages>}

step() { echo "=== $*"; }
fail() { echo "FAILED: $*" >&2; exit 1; }
as_user() { su - "$1" -s /bin/bash -c "$2"; }
# The package's own Node reads the JSON answers: nothing else is installed to read them with.
NODE=/opt/astera-host/node/bin/node
expect_json() { # <file> <what> <JavaScript condition on `d`, the answer's data>
  "$NODE" -e '
    const [file, what, cond] = process.argv.slice(1)
    const env = JSON.parse(require("fs").readFileSync(file, "utf8"))
    const d = env.data
    if (env.ok !== true || !new Function("d", `return (${cond})`)(d)) {
      console.error(`${what}: not as expected`); console.error(JSON.stringify(env, null, 2)); process.exit(1)
    }' "$1" "$2" "$3" || fail "$2"
}

step "checksums"
(cd "$A" && sha256sum -c SHA256SUMS) || fail "SHA256SUMS does not match the packages"

step "install the deb with apt"
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$A"/astera-host_*.deb || fail "apt could not install the deb"
test -x "$NODE" || fail "no Node at $NODE"
test -L /usr/bin/astera || fail "/usr/bin/astera is not a link"
test -f /usr/lib/systemd/user/astera-runtime.service || fail "the user unit is not at /usr/lib/systemd/user"
grep -q '^ExecStart=/usr/bin/astera runtime serve$' /usr/lib/systemd/user/astera-runtime.service || fail "the deb's unit does not run /usr/bin/astera"

# <user> <the astera command, as that user calls it>
runtime_round() {
  local u=$1 cli=$2 out=/tmp/smoke-$1
  mkdir -p "$out" && chmod 777 "$out"
  step "$u: version"
  as_user "$u" "'$cli' version --json > $out/version.json" || fail "$u: astera version failed"
  expect_json "$out/version.json" "$u: astera version" 'typeof d.cli === "string" && d.cli !== ""'
  step "$u: runtime status, before anything runs"
  as_user "$u" "'$cli' runtime status --json > $out/status.json" || fail "$u: astera runtime status failed"
  expect_json "$out/status.json" "$u: the install is the Host package, and node-pty loads" \
    'd.install.kind === "host-package" && d.checks.find((c) => c.id === "terminal").status === "ok" && d.host === "not running"'
  expect_json "$out/status.json" "$u: no user systemd bus is skipped, not failed" \
    'd.checks.find((c) => c.id === "service").status === "skipped"'
  step "$u: runtime start"
  as_user "$u" "'$cli' runtime start --json > $out/start.json" || { cat "$out/start.json" >&2 || true; fail "$u: runtime start did not reach a ready Gateway"; }
  as_user "$u" "'$cli' runtime status --json > $out/running.json" || fail "$u: runtime status failed with a Host up"
  expect_json "$out/running.json" "$u: a running Host with a ready Gateway, of this install's version" \
    'd.host === "running" && d.gateway.state === "ready" && d.checks.find((c) => c.id === "version").status === "ok"'
  step "$u: runtime stop, host stop"
  as_user "$u" "'$cli' runtime stop --json > /dev/null" || fail "$u: runtime stop failed"
  as_user "$u" "'$cli' host stop --json > /dev/null" || fail "$u: host stop failed"
}

useradd -m -s /bin/bash smoke
runtime_round smoke /usr/bin/astera

step "the tarball, unpacked under a folder with a space in its name and run through a link"
useradd -m -s /bin/bash smoke2
TARBALL=$(ls "$A"/astera-host-*-linux-x64.tar.gz)
as_user smoke2 "mkdir -p ~/'my tools' ~/.local/bin && tar -xzf '$TARBALL' -C ~/'my tools' && ln -s ~/'my tools'/astera-host-*-linux-x64/bin/astera ~/.local/bin/astera" \
  || fail "the tarball did not unpack and link"
runtime_round smoke2 /home/smoke2/.local/bin/astera

step "another architecture is refused in one line"
mkdir -p /tmp/arm && printf '#!/bin/sh\necho aarch64\n' > /tmp/arm/uname && chmod -R a+rx /tmp/arm
code=0
as_user smoke "PATH=/tmp/arm:\$PATH /usr/bin/astera version > /tmp/arm.out 2> /tmp/arm.err" || code=$?
[ "$code" -eq 78 ] || fail "astera on another architecture left with $code, not 78"
[ "$(cat /tmp/arm.err)" = "astera: this package is for x64 computers, and this one is aarch64" ] || { cat /tmp/arm.err >&2; fail "astera on another architecture did not say so"; }
[ ! -s /tmp/arm.out ] || fail "astera on another architecture wrote an answer"

step "shared-library links of every ELF the deb installs"
status=0
checked=0
while IFS= read -r obj; do
  # ELF magic, and x86-64 only (the sandbox runtime ships an arm64 helper beside the x64 one): the app deb's check.
  [ "$(od -An -N4 -tx1 "$obj" | tr -d ' \n')" = "7f454c46" ] || continue
  [ "$(od -An -j18 -N2 -tx1 "$obj" | tr -d ' \n')" = "3e00" ] || { echo "not x86-64, skipped: $obj"; continue; }
  checked=$((checked + 1))
  if ! out=$(ldd "$obj" 2>&1); then
    if printf '%s\n' "$out" | grep -q 'not a dynamic executable'; then echo "statically linked: $obj"; continue; fi
    echo "ldd failed on $obj:"; echo "$out"; status=1; continue
  fi
  if missing=$(printf '%s\n' "$out" | grep 'not found'); then echo "unresolved shared libraries in $obj:"; echo "$missing"; status=1; fi
done < <(find /opt/astera-host -type f)
echo "checked $checked ELF objects"
[ "$checked" -ge 2 ] || fail "fewer than two ELF objects under /opt/astera-host (Node and pty.node at least)"
[ "$status" -eq 0 ] || fail "an ELF object of the install has unresolved libraries"
step "all well"
