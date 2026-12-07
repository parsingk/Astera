# Changelog

## 0.1.0

First release (Astera 1.5.7). A completion check that scans a Task's folder with your own Trivy and fails only on the
vulnerable dependencies the Task brought, compared with a scan of its base commit; the vulnerability database is
updated only when you press Update, and a database older than your limit makes the check say it cannot tell. Trivy
0.69.4, the release compromised in March 2026, and versions below the minimum are refused. Ignore entries count only
from the base commit's `.trivyignore.yaml`, with a justification and an expiry date. A panel shows Trivy, its
database, a scan of the project and the ignore entries.
