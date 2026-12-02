#!/usr/bin/env bash
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
cd "$root"
DART="${DART:-dart}"

if [ -n "$(git status --porcelain)" ]; then
  echo "Cây làm việc còn thay đổi chưa commit — dừng." >&2
  exit 1
fi

: "${NOTIFY_IMAGE:?Đặt NOTIFY_IMAGE thành tên image có tag trong registry}"

"$DART" build cli -t bin/notify_plan.dart -o build/notify_plan_linux \
  --target-os linux --target-arch x64
docker build --pull -f server/notify/Dockerfile -t "$NOTIFY_IMAGE" .
docker push "$NOTIFY_IMAGE"

if [ -n "${NOTIFY_DEPLOY_HOOK:-}" ]; then
  curl --fail --silent --show-error --request POST "$NOTIFY_DEPLOY_HOOK"
  echo
  echo "Đã yêu cầu nền tảng triển khai notification service."
else
  echo "Image đã được đẩy. Hãy cập nhật service server/notify trong nền tảng triển khai."
fi
