// The names of the Host package's files, apart from what makes them: the publish job reads them on Node alone, with no
// package installed (scripts/release-assets.mjs).

/** What scripts/host-package-linux.mjs writes beside SHA256SUMS. */
export const packageFiles = (version) => ({
  tar: `astera-host-${version}-linux-x64.tar.gz`,
  deb: `astera-host_${version}_amd64.deb`,
  sbom: `astera-host-${version}-linux-x64.spdx.json`
})
