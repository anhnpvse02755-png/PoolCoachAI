# Notification service

The service owns Web Push registration, delivery scheduling, Directus delivery
records, and the Dart planner bridge. The client keeps local notifications as a
fallback and suppresses only notification kinds covered by a current server
lease.

## Local checks

From the repository root:

```powershell
dart build cli -t bin\notify_plan.dart -o build\notify_plan
$env:NOTIFY_PLAN_BIN = (Resolve-Path build\notify_plan\bundle\bin\notify_plan.exe)
Set-Location server\notify
npm ci
npm test
```

The helper is optional for Node-only tests; setting `NOTIFY_PLAN_BIN` runs the
real-helper integration tests too.

## Container

The image packages the Linux helper built with the repository's Dart SDK.
Build it before building the image:

```powershell
Set-Location <repository-root>
dart build cli -t bin\notify_plan.dart -o build\notify_plan_linux --target-os linux --target-arch x64
docker build -f server\notify\Dockerfile -t poolcoachai-notify:local .
```

The `notification service / test` GitHub Actions workflow builds and
smoke-tests the helper and image, then publishes
`ghcr.io/anhnpvse02755-png/poolcoachai-notify:latest` and a commit-specific
tag on pushes to `main` or manual workflow runs. Pull requests only build and
test. Configure Easypanel service `test-va/notify` to use that image and expose
container port `8080`. If the GHCR package is private, configure registry
credentials in Easypanel using a GitHub token with package-read access; never
put that token in the repository.

`deploy/publish-notify.sh` remains available for manual registry builds and
deploy hooks. It requires a clean worktree. The deployment platform must
provide the runtime variables below; do not commit them or place them in build
arguments.

## Runtime configuration

Required environment:

- `DIRECTUS_URL`
- `PUSH_SERVICE_TOKEN` — token for the Directus `PushService` role
- `PUSH_ENABLED` — exactly `true` or `false`
- `PUBLIC_URL` — the service's HTTPS origin
- `ALLOWED_ORIGINS` — comma-separated HTTPS app origins
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` when push is enabled
- `PORT` is optional and defaults to `8080`

Run `node deploy/directus/bootstrap.mjs` with Directus admin credentials,
`PUSH_SERVICE_TOKEN`, and (if required by the instance) its OIG license to
provision the required collections and service permissions before enabling
the service. Generate the VAPID pair out of band and keep the private key
only in the server's secret manager.

Build the web client with matching public settings:

```sh
flutter build web --release \
  --dart-define=NOTIFY_URL=https://notify.example.com \
  --dart-define=VAPID_PUBLIC_KEY="$VAPID_PUBLIC_KEY"
```

The browser asks for permission only after the player enables notifications.
`GET /healthz` reports service/helper readiness. FCM and APNs are not enabled by
this service.
