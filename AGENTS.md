# Working on Astera

Read [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md) before changing anything: how to build and test, where things live,
and the rules that are not obvious. [docs/releasing.md](docs/releasing.md) is how a release is made.

## On a Mac

GitHub's CI does not test on macOS. A maintainer's Mac does, and leaves the result on the commit as `mac check`. When you
are asked to run the Mac check, the Mac tests or the Mac CI, or a release waits for them, read
[scripts/mac-check/ci.md](scripts/mac-check/ci.md) (in Korean) and follow it:

```bash
node scripts/mac-check/ci.mjs        # develop as it is on GitHub; or name a commit
```

It takes longer than a shell tool waits, so run it in the background. Never run `scripts/app-check/flow.mjs` on a person's
Mac, and never set `CI` to get past its refusal: it changes `~/.ssh/config` and Astera's profile.
