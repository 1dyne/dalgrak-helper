#!/bin/bash
# 달그락 연결 앱 한 줄 설치 (맥 · 리눅스)
#
#   curl -fsSL https://raw.githubusercontent.com/1dyne/dalgrak-helper/main/install/install.sh | bash
#
# 하는 일 (관리자 권한을 쓰지 않고, 내 홈 폴더의 ~/.dalgrak-helper 안에만 둬요):
#   1. Node.js 20 이상이 없으면 nodejs.org에서 받아 ~/.dalgrak-helper/node 에 풀어요 (받은 파일의 SHA-256을 확인해요).
#   2. 연결 앱을 GitHub에서 받아 ~/.dalgrak-helper/app 에 풀어요. 다시 실행하면 최신으로 바뀌어요.
#      켜져 있던 연결 앱(옛 버전도)은 먼저 끄고, 바꾸다 잘못되면 쓰던 것을 되돌려요.
#   3. 켜는 길 두 가지를 만들어요: 달그락 화면의 "켜기"(dalgrak:// 주소, 내 계정에만 등록)와 바탕화면 바로가기.
#   4. Claude Code가 없으면 공식 설치 스크립트(claude.ai/install.sh)로 받아요. 건너뛰려면 DALGRAK_SKIP_CLAUDE=1
#   5. 지금 뒤에서 켜요. 이 창은 닫아도 돼요. 예전처럼 창으로 켜려면 DALGRAK_WINDOW=1
#      컴퓨터를 켤 때 함께 켜지게 해요. 끄는 곳은 달그락 화면(설정 → AI 연결). 한 번 끄면 다시 켜지 않아요. 처음부터 막으려면 DALGRAK_AUTOSTART=0.
# 지우려면 ~/.dalgrak-helper 안의 "달그락 지우기"를 두 번 누르거나, dalgrak-helper uninstall 을 실행해요.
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
  say "1/5 Node.js를 받고 있어요 (이 폴더 안에만 둬요: $ROOT/node)"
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
say "1/5 Node.js 준비됐어요 ($("$NODE" -v))"

# 2. 연결 앱
say "2/5 달그락 연결 앱을 받고 있어요"
curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$REF" -o "$TMP/app.tar.gz" || fail "연결 앱을 내려받지 못했어요. 인터넷 연결을 확인해 주세요."
mkdir -p "$TMP/app" && tar -xzf "$TMP/app.tar.gz" -C "$TMP/app" --strip-components 1
[ -f "$TMP/app/bin/dalgrak-helper.mjs" ] || fail "받은 연결 앱이 온전하지 않아요."
"$NODE" "$TMP/app/bin/dalgrak-helper.mjs" help >/dev/null 2>&1 || fail "받은 연결 앱이 이 컴퓨터에서 켜지지 않아요."
# 켜져 있는 연결 앱을 끄고 자리를 바꿔요. 옛것은 새것이 자리를 잡을 때까지 app.old로 둬요.
"$NODE" "$TMP/app/bin/dalgrak-helper.mjs" stop --all || true
rm -rf "$ROOT/app.old"
if [ -d "$ROOT/app" ]; then mv "$ROOT/app" "$ROOT/app.old"; fi
mv "$TMP/app" "$ROOT/app" || { [ -d "$ROOT/app.old" ] && mv "$ROOT/app.old" "$ROOT/app"; fail "연결 앱을 바꾸지 못했어요. 쓰던 것을 그대로 두었어요."; }
rm -rf "$ROOT/app.old"
APP="$ROOT/app/bin/dalgrak-helper.mjs"
# 어디서 받았는지 적어 둬요. 새 버전이 나오면 연결 앱이 같은 곳에서 스스로 받아요.
"$NODE" "$APP" note-install "$REPO" "$REF" || true

# 3. 켜는 길 (못 만들어도 설치는 계속해요)
say "3/5 켜는 길을 만들어요 (달그락 화면의 '켜기', 바탕화면 바로가기)"
"$NODE" "$APP" register-url || true
"$NODE" "$APP" install-shortcut || say "바로가기는 만들지 못했어요. 달그락 화면의 '켜기'로 켜 주세요."
# 함께 켜기를 이미 골라 둔 컴퓨터면 새 버전에 맞게 파일만 다시 써요. 처음이면 아래에서 켤 때 함께 만들어요.
if [ "${DALGRAK_AUTOSTART:-}" = "1" ] || [ -f "$HOME/Library/LaunchAgents/app.dalgrak.helper.plist" ] || [ -f "${XDG_CONFIG_HOME:-$HOME/.config}/autostart/dalgrak-helper.desktop" ]; then "$NODE" "$APP" autostart on || true; fi

if [ "${DALGRAK_INSTALL_ONLY:-}" = "1" ]; then say "설치만 하고 마쳤어요."; exit 0; fi

# 4. Claude Code (내 Claude 구독으로 답하는 프로그램). 있으면 그대로 쓰고, 없으면 공식 설치 스크립트로 받아요.
if command -v claude >/dev/null 2>&1 || [ -x "$HOME/.local/bin/claude" ] || [ -x "$HOME/.claude/local/claude" ]; then
  say "4/5 Claude Code가 이미 있어요"
elif [ "${DALGRAK_SKIP_CLAUDE:-}" = "1" ]; then
  say "4/5 Claude Code 설치는 건너뛰어요"
else
  say "4/5 Claude Code를 받고 있어요 (claude.ai 공식 설치)"
  if curl -fsSL https://claude.ai/install.sh -o "$TMP/claude-install.sh" && bash "$TMP/claude-install.sh" >/dev/null 2>&1; then say "4/5 Claude Code 준비됐어요"
  else say "Claude Code는 받지 못했어요. 나중에 달그락 화면의 안내를 따라 주세요. 설치는 계속해요."; fi
fi

# 5. 켜기. 지금 뒤에서 켜요. 안 되면 예전처럼 이 창에서 켜요.
if [ "${DALGRAK_WINDOW:-}" != "1" ] && "$NODE" "$APP" launch --quiet </dev/null; then
  say ""
  say "5/5 다 됐어요. 이 창은 닫아도 돼요. 다음부터는 컴퓨터를 켜면 저절로 이어져요."
  say "브라우저에 달그락 화면이 열리면 '연결 허용'을 눌러 주세요."
  exit 0
fi
say "5/5 연결 앱을 켜요. 브라우저가 열리면 로그인해 주세요. 이 창은 닫지 말고 켜 두세요."
say ""
if [ -r /dev/tty ]; then exec "$NODE" "$APP" </dev/tty; else exec "$NODE" "$APP"; fi
