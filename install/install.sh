#!/bin/bash
# 달그락 연결 앱 한 줄 설치 (맥 · 리눅스)
#
#   curl -fsSL https://raw.githubusercontent.com/1dyne/dalgrak-helper/main/install/install.sh | bash
#
# 하는 일 (관리자 권한을 쓰지 않고, 내 홈 폴더의 ~/.dalgrak-helper 안에만 둬요):
#   1. Node.js 20 이상이 없으면 nodejs.org에서 받아 ~/.dalgrak-helper/node 에 풀어요 (받은 파일의 SHA-256을 확인해요).
#   2. 연결 앱을 GitHub에서 받아 ~/.dalgrak-helper/app 에 풀어요. 다시 실행하면 최신으로 바뀌어요.
#   3. 바탕화면에 "달그락 연결 앱" 바로가기를 만들어요. 다음부터는 그것을 두 번 누르면 돼요.
#   4. 연결 앱을 켜요.
# 지우려면 ~/.dalgrak-helper 폴더와 바탕화면 바로가기를 지우면 돼요.
set -euo pipefail

REPO="${DALGRAK_HELPER_REPO:-1dyne/dalgrak-helper}"
REF="${DALGRAK_HELPER_REF:-main}"
NODE_LINE="${DALGRAK_NODE_LINE:-latest-v22.x}"
ROOT="${DALGRAK_HELPER_HOME:-$HOME/.dalgrak-helper}"
say() { printf '%s\n' "$*"; }
fail() { say ""; say "설치하지 못했어요: $*"; say "이 창의 글을 그대로 복사해 1dyne.official@gmail.com 으로 보내 주시면 도와드릴게요."; exit 1; }

command -v curl >/dev/null 2>&1 || fail "curl이 없어요."
command -v tar >/dev/null 2>&1 || fail "tar가 없어요."
mkdir -p "$ROOT"
TMP="$(mktemp -d "$ROOT/tmp.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

node_ok() { [ -x "$1" ] && [ "$("$1" -p 'Number(process.versions.node.split(".")[0]) >= 20' 2>/dev/null)" = "true" ]; }

# 1. Node.js
NODE=""
if node_ok "$ROOT/node/bin/node"; then NODE="$ROOT/node/bin/node"
elif [ "${DALGRAK_OWN_NODE:-}" != "1" ] && command -v node >/dev/null 2>&1 && node_ok "$(command -v node)"; then NODE="$(command -v node)"
else
  case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) fail "이 컴퓨터 종류($(uname -s))는 아직 지원하지 않아요." ;; esac
  case "$(uname -m)" in arm64|aarch64) arch=arm64 ;; x86_64|amd64) arch=x64 ;; *) fail "이 컴퓨터의 칩($(uname -m))은 아직 지원하지 않아요." ;; esac
  say "1/4 Node.js를 받고 있어요 (이 폴더 안에만 둬요: $ROOT/node)"
  base="https://nodejs.org/dist/$NODE_LINE"
  curl -fsSL "$base/SHASUMS256.txt" -o "$TMP/sums.txt" || fail "nodejs.org에 연결하지 못했어요. 인터넷 연결을 확인해 주세요."
  line="$(grep -E " node-v[0-9.]+-$os-$arch\.tar\.gz\$" "$TMP/sums.txt" | head -n 1)"
  [ -n "$line" ] || fail "이 컴퓨터에 맞는 Node.js 파일을 찾지 못했어요."
  want="${line%% *}"; file="${line##* }"
  curl -fL --progress-bar "$base/$file" -o "$TMP/node.tar.gz" || fail "Node.js를 내려받지 못했어요."
  if command -v shasum >/dev/null 2>&1; then got="$(shasum -a 256 "$TMP/node.tar.gz" | cut -d' ' -f1)"; else got="$(sha256sum "$TMP/node.tar.gz" | cut -d' ' -f1)"; fi
  [ "$got" = "$want" ] || fail "받은 Node.js 파일이 원본과 달라요. 다시 시도해 주세요."
  mkdir -p "$TMP/node" && tar -xzf "$TMP/node.tar.gz" -C "$TMP/node" --strip-components 1
  rm -rf "$ROOT/node" && mv "$TMP/node" "$ROOT/node"
  NODE="$ROOT/node/bin/node"
  node_ok "$NODE" || fail "받은 Node.js가 실행되지 않아요."
fi
say "1/4 Node.js 준비됐어요 ($("$NODE" -v))"

# 2. 연결 앱
say "2/4 달그락 연결 앱을 받고 있어요"
curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$REF" -o "$TMP/app.tar.gz" || fail "연결 앱을 내려받지 못했어요. 인터넷 연결을 확인해 주세요."
mkdir -p "$TMP/app" && tar -xzf "$TMP/app.tar.gz" -C "$TMP/app" --strip-components 1
[ -f "$TMP/app/bin/dalgrak-helper.mjs" ] || fail "받은 연결 앱이 온전하지 않아요."
rm -rf "$ROOT/app" && mv "$TMP/app" "$ROOT/app"
APP="$ROOT/app/bin/dalgrak-helper.mjs"

# 3. 바탕화면 바로가기 (못 만들어도 설치는 계속해요)
say "3/4 바탕화면에 바로가기를 만들어요"
"$NODE" "$APP" install-shortcut || say "바로가기는 만들지 못했어요. 다음에는 이 한 줄을 다시 붙여넣어 켜 주세요."

if [ "${DALGRAK_INSTALL_ONLY:-}" = "1" ]; then say "설치만 하고 마쳤어요."; exit 0; fi

# 4. 켜기. 한 줄 설치는 글이 파이프로 들어와서, 키보드 입력은 터미널에서 직접 받아요.
say "4/4 연결 앱을 켜요. 브라우저가 열리면 로그인해 주세요. 이 창은 닫지 말고 켜 두세요."
say ""
if [ -r /dev/tty ]; then exec "$NODE" "$APP" </dev/tty; else exec "$NODE" "$APP"; fi
