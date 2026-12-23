#!/usr/bin/env bash
set -Eeuo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
export TOOLSHUB_URL=http://127.0.0.1:4141
python_bin="${PYTHON:-python}"
server_log=$(mktemp)
server_pid=
cleanup() {
  local code=$?
  if [[ -n "$server_pid" ]]; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  if (( code != 0 )); then
    cat "$server_log" >&2
  fi
  rm -f "$server_log"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if curl --noproxy '*' --silent --max-time 2 "$TOOLSHUB_URL" >/dev/null; then
  echo "Port 4141 is already in use; stop the existing server before running checks." >&2
  exit 1
fi

node_modules/.bin/next start --hostname 127.0.0.1 --port 4141 >"$server_log" 2>&1 &
server_pid=$!
for (( attempt=0; attempt<60; attempt++ )); do
  if ! kill -0 "$server_pid" 2>/dev/null; then
    echo "The ToolsHub test server stopped before it became ready." >&2
    exit 1
  fi
  if curl --noproxy '*' --fail --silent --max-time 2 "$TOOLSHUB_URL/tools" >/dev/null; then
    TOOLSHUB_BROWSER_ENGINE=chromium TOOLSHUB_TEST_WIDTHS=320,390,1440 "$python_bin" tests/toolshub_directory_search.py
    TOOLSHUB_BROWSER_ENGINE=webkit TOOLSHUB_TEST_WIDTHS=320,390,1440 "$python_bin" tests/toolshub_directory_search.py
    TOOLSHUB_BROWSER_ENGINE=chromium "$python_bin" tests/toolshub_page_loader.py
    TOOLSHUB_BROWSER_ENGINE=webkit "$python_bin" tests/toolshub_page_loader.py
    "$python_bin" tests/toolshub_pdf_startup.py
    TOOLSHUB_BROWSER_ENGINE=chromium "$python_bin" tests/toolshub_editor_batch.py
    TOOLSHUB_BROWSER_ENGINE=webkit "$python_bin" tests/toolshub_editor_batch.py
    TOOLSHUB_BROWSER_ENGINE=chromium "$python_bin" tests/toolshub_ocr_cancel.py
    TOOLSHUB_BROWSER_ENGINE=webkit "$python_bin" tests/toolshub_ocr_cancel.py
    "$python_bin" tests/toolshub_storage.py
    "$python_bin" tests/toolshub_image_formats.py
    exit 0
  fi
  sleep 1
done
echo "Timed out waiting for the ToolsHub test server." >&2
exit 1
