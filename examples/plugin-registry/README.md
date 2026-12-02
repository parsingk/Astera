# Plugin registry template

The layout of Astera's official plugin catalog repository: the index and its key list, a validation workflow that runs
on pull requests with no secret, a signing workflow the maintainer starts by hand in a protected environment, a Pages
workflow that publishes only the signed files, and the submission templates.
[docs/plugin-registry.md](../../docs/plugin-registry.md) says how the index is read, signed, reviewed and revoked, and
how the keys are rotated and recovered.

**Not operated.** Nothing here is published, `keys.json` is unsigned and names a placeholder key, and the workflows pin
a placeholder tooling commit (`0000…`) that stops them until the registry is created and a real commit of
parsingk/astera is set in both.

## Files

- `index.json`: the index, with no plugin yet. `publishers` lists who may publish which package names.
- `keys.json`: the catalog keys that may sign `index.json`, signed by a root key into `keys.json.sig` with
  `astera plugins registry-keys-sign`. Astera checks it with the root public keys compiled into the app.
- `.github/workflows/validate.yml`: checks every pull request against the deployed signed index with
  `astera plugins registry-validate --key-list keys.json --official --previous … --same-stamp`, read-only and with no
  secret. A key list a pull request brings must be root-signed and not behind the deployed one.
- `.github/workflows/sign.yml`: started by hand on main, in the `catalog-signing` environment whose only secret is
  `CATALOG_SIGNING_KEY` (and whose variable `CATALOG_KEY_ID` names it). It stamps, checks the result against the
  reviewed commit, signs, commits and deploys.
- `.github/workflows/pages.yml`: deploys `index.json`, `keys.json` and their signatures to GitHub Pages.
- `.github/ISSUE_TEMPLATE/`, `.github/PULL_REQUEST_TEMPLATE.md`, `CONTRIBUTING.md`, `SECURITY.md`: how to submit a
  plugin, and how to report one.

## A private or team catalog

A catalog of your own does not need the key list: people set it with your catalog key directly
(`astera plugins catalog-configure --url <index> --key main=<public key>`). The workflows here are written for the
official layout. For your own catalog, take `keys.json` and `keys.json.sig` out of the fetch step in `validate.yml` and
`sign.yml` and out of the copy in `pages.yml`, drop `--official`, and add `--key main=<public key>` wherever
`--previous` is given. Or sign by hand:

```sh
astera plugins registry-keygen --out ~/registry-keys --key-id main     # keep the .pem off shared machines
astera plugins publish --path ../my-plugin --artifact-url https://example.com/my-plugin-0.1.0.tgz --publisher me
# add the printed entry to index.json
astera plugins registry-stamp --path index.json --previous index.json   # sequence one above the one published
astera plugins registry-sign --path index.json --key-file ~/registry-keys/main.pem --key-id main
astera plugins catalog-configure --url "$PWD/index.json" --key main=<public key from keygen>
astera plugins catalog --refresh
```
