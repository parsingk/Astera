# A computer for the release checks (release checks design §5.3): Ubuntu as it boots, with systemd, a person who may log in
# over ssh, and git. The Host package's own needs are its deb's to bring. polkit is what lets a person turn their own
# lingering on, as it does on an installed Ubuntu; its package has another name in each release.
ARG IMAGE
FROM ${IMAGE}
RUN apt-get update -qq \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
       systemd systemd-sysv dbus dbus-user-session libpam-systemd openssh-server git ca-certificates procps iproute2 \
       "$(. /etc/os-release && [ "$VERSION_ID" = 22.04 ] && echo policykit-1 || echo polkitd)" > /dev/null \
  && useradd -m -s /bin/bash box \
  && mkdir -p /var/log/journal \
  && systemctl enable ssh
# systemd's own shutdown. Docker's default signal it ignores, and ten seconds later the machine would be killed.
STOPSIGNAL SIGRTMIN+3
CMD ["/lib/systemd/systemd"]
