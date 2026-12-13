# T3 Code Smart (side-by-side build)

"T3 Code Smart" is the same app built under a second identity so it installs and runs next to the official T3 Code. The variant is selected by `T3CODE_APP_VARIANT=smart`, baked into the desktop bundle at build time (and honored at runtime for testing). Identity values live in `apps/desktop/src/app/DesktopVariant.ts`; every value two copies could contend over must differ there.

| Concern                 | Official               | Smart                              |
| ----------------------- | ---------------------- | ---------------------------------- |
| App ID / AUMID          | `com.t3tools.t3code`   | `com.t3tools.t3code.smart`         |
| Product / executable    | `T3 Code (Beta)`       | `T3 Code Smart`                    |
| Install directory       | `Programs\T3 Code ...` | `Programs\T3 Code Smart`           |
| Base dir (DB, sessions) | `~/.t3`                | `~/.t3-smart` (`T3CODE_HOME` wins) |
| Electron userData       | `t3code-v2`            | `t3code-smart-v2`                  |
| Protocol scheme         | `t3code`               | `t3code-smart`                     |
| Update feed channel     | `latest`/`nightly`     | `smart` (`smart.yml`)              |
| Installer artifact      | `T3-Code-...`          | `T3-Code-Smart-...`                |

Separate userData gives each app its own single-instance lock; separate base dirs give separate home locks, databases and config; backend ports are already scanned for conflicts per process. Smart does not migrate the official app's profile.

## Build

```bash
T3CODE_APP_VARIANT=smart T3CODE_DESKTOP_UPDATE_REPOSITORY=<owner>/<repo> \
  node scripts/build-desktop-artifact.ts --platform win --target nsis
```

Use the same flags you would for the official build; only the variant env differs. Publishing releases to the `smart` feed is a manual step.

## Verification status

Identity separation is covered by unit tests (`DesktopVariant.test.ts`, `build-desktop-artifact.test.ts`). The NSIS installer and the concurrent-run behavior on Windows must be verified on a Windows machine: install both, launch both, confirm separate shortcuts, ports, data directories and updates, then uninstall each independently.
