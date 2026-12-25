# 달그락 연결 앱 (dalgrak-helper)

내 컴퓨터에서 돌면서, **내 ChatGPT 요금제**로 [달그락 대장간](https://dalgrak.app)의 달그락들과 대화하게 해 주는 작은 오픈소스 앱이에요.

이 앱을 켜 두면 달그락 대장간 화면에서(휴대폰이든 다른 PC든) 바로 대화할 수 있어요. API 키는 필요 없어요.

NVIDIA GPU(메모리 8GB 이상)가 있으면 그림 한 장으로 캐릭터 3D 외형을 만드는 일도 이 컴퓨터에서 해요([그림으로 외형 만들기](#그림으로-외형-만들기-triposg) 참고).

화면의 "펌웨어 만들기"도 이 앱이 이 컴퓨터에서 해요. 처음 쓸 때 도구를 내려받아도 되는지 한 번 물어요([펌웨어 만들기](#펌웨어-만들기) 참고).

## 켜는 법

### 한 줄로 설치하고 켜기 (추천)

Node.js나 git이 없어도 돼요. 필요한 것은 이 한 줄이 알아서 받아요.

**맥** — “터미널”을 열고 아래를 붙여넣은 뒤 Enter를 눌러요.

```bash
curl -fsSL https://raw.githubusercontent.com/1dyne/dalgrak-helper/main/install/install.sh | bash
```

**윈도우** — “명령 프롬프트”나 “PowerShell”을 열고 아래를 붙여넣은 뒤 Enter를 눌러요.

```
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/1dyne/dalgrak-helper/main/install/install.ps1 | iex"
```

- 관리자 권한을 쓰지 않아요. 내 계정 폴더(맥 `~/.dalgrak-helper`, 윈도우 `%LOCALAPPDATA%\dalgrak-helper`) 안에만 둬요.
- Node.js 20 이상이 이미 있으면 그것을 쓰고, 없으면 nodejs.org에서 받아 그 폴더 안에 풀어요(받은 파일의 SHA-256을 확인해요).
- 바탕화면에 **달그락 연결 앱** 바로가기가 생겨요. 다음부터는 그것을 두 번 누르면 켜져요.
- 새 버전으로 바꾸려면 같은 한 줄을 다시 붙여넣어요. 지우려면 그 폴더와 바탕화면 바로가기를 지워요.
- 무엇을 하는지는 [`install/install.sh`](install/install.sh), [`install/install.ps1`](install/install.ps1)에 그대로 있어요.

### 다른 방법으로 켜기

아래 두 방법은 Node.js가 먼저 있어야 해요([nodejs.org](https://nodejs.org)의 LTS 버전).

**ZIP을 받아 두 번 눌러서 켜기**

1. 이 페이지 위쪽의 초록색 **Code → Download ZIP**으로 내려받아 압축을 풀어요.
2. `launch` 폴더에서 내 컴퓨터에 맞는 파일을 두 번 눌러요.
   - 맥: `달그락 연결 앱.command`
   - 윈도우: `달그락 연결 앱.bat`

맥에서 처음 누를 때 경고가 뜨면, 파일을 오른쪽 클릭 → **열기**를 한 번 해 주세요.

**터미널로 켜기** (git도 있어야 해요)

맥은 "터미널", 윈도우는 "PowerShell"을 열고 아래를 붙여넣어요.

```bash
npx github:1dyne/dalgrak-helper
```

### 로그인하고 켜 두기

1. 브라우저가 열리면 **달그락 대장간**에 로그인하고 연결을 허용해요.
2. 이어서 **ChatGPT**에 로그인하고 "ChatGPT 요금제 사용"을 허용해요.
3. 창에 "준비됐어요"가 뜨면 달그락 대장간 화면에서 대화를 시작해요.

한 줄 설치로 깔았다면 연결 앱은 창 없이 뒤에서 돌아요. 설치 창은 닫아도 되고, 컴퓨터를 켜면 함께 켜져요. 연결이 끊기면 스스로 다시 잇고, 새 버전이 나오면 스스로 바꿔요. 지금 상태는 달그락 대장간 화면의 표시(연결됨 · 다시 연결 중 · 업데이트 중 · 로그인 필요 · 꺼짐)로 보여요.

위험한 일의 허락은 화면(웹)이 아니라 이 컴퓨터에 뜨는 작은 창에서만 받아요. 기본으로 눌리는 단추는 항상 "거절"이에요.

`npx`나 `dalgrak-helper start`로 직접 켰다면 그 창을 닫을 때 대화가 멈춰요. 기록·설계·파일은 달그락 대장간에 그대로 남고, 다시 켜면 이어져요. 로그인은 한 번 하면 다시 묻지 않아요.

## 더 편하게

| 하고 싶은 것 | 명령 |
|---|---|
| 바탕화면에 바로가기 만들기 | `dalgrak-helper install-shortcut` |
| 컴퓨터를 켤 때 함께 켜기 | `dalgrak-helper autostart on` (끄려면 `off`). 지금도 바로 뒤에서 켜요 |
| 뒤에서 도는 연결 앱 끄기 | `dalgrak-helper stop` |
| 연결 상태 보기 | `dalgrak-helper status` |
| 스스로 새 버전으로 바꾸기 끄기 · 켜기 · 지금 하기 | `dalgrak-helper update off` · `on` · `now` |
| 모두 지우기 | `dalgrak-helper uninstall` (바탕화면의 "달그락 지우기"를 두 번 눌러도 돼요) |
| 쓸 수 있는 모델 보기 · 정하기 | `dalgrak-helper models` · `dalgrak-helper model <이름>` |
| 펌웨어 만들기 켜기 · 끄기 | `dalgrak-helper compile on` · `dalgrak-helper compile off` |
| 이번에는 펌웨어 만들기 없이 켜기 | `dalgrak-helper --no-compile` |
| 코드 작업 켜기 · 끄기 | `dalgrak-helper coding on` · `dalgrak-helper coding off` |
| 기다리는 확인 요청 보고 허락하기 | `dalgrak-helper approve` |
| "항상"으로 허락한 것 보기 · 지우기 | `dalgrak-helper approvals` · `dalgrak-helper approvals clear` |
| 연결 모두 끊기 | `dalgrak-helper logout` |

`npx`로 켰다면 `dalgrak-helper` 자리에 `npx github:1dyne/dalgrak-helper`를 써요.

## Claude 구독으로 쓰기 (Claude Code)

이 컴퓨터에 [Claude Code](https://claude.com/claude-code)가 깔려 있고 로그인돼 있으면, 달그락 화면의 모델 선택에 **Claude** 항목이 함께 떠요. 그걸 고르면 그 말은 내 Claude 구독으로 답해요.

- 준비: Claude Code를 설치하고 터미널에서 `claude`를 한 번 실행해 로그인해요. 그게 전부예요.
- ChatGPT가 없어도 돼요. Claude Code만 있으면 이 앱은 ChatGPT 로그인을 묻지 않아요. 둘 다 쓰려면 `npx github:1dyne/dalgrak-helper connect chatgpt`.
- 이 앱은 Claude Code를 고치지 않고, Claude 로그인에 관여하지 않으며, 로그인 정보를 읽지 않아요. 내 컴퓨터의 Claude Code를 화면 없는 모드(`claude -p`)로 실행해 달그락의 규칙과 도구(MCP)를 붙이고 말을 넘길 뿐이에요.
- 코딩 권한을 허락하기 전에는 대화·설계 전용이에요. Claude Code의 파일 쓰기·명령 실행 도구는 꺼 두고 달그락 도구와 웹 검색만 허락하므로, 내 컴퓨터의 파일은 건드리지 않아요. 코드까지 맡기려면 아래 "코드 작업 맡기기"를 봐 주세요.
- 웹 검색을 써요(부품의 실제 가격·재고·배송, 도면 치수, 근처 메이커스페이스). 그 밖의 기본 도구는 꺼져 있어요.
- 사진·PDF 보기: 달그락 화면에서 붙인 사진(한 번에 20장까지)과 PDF(5개까지, 합쳐서 약 18MB까지)를 Claude가 함께 봐요. 붙인 그 말에서만 보이고 저장되지 않으니, 질문을 같은 말에 적어 주세요. 아주 오래된 Claude Code에서는 전달되지 않아요(최신으로 올리면 돼요).
- 연결 앱 여러 대: 같은 계정으로 연결 앱을 여러 컴퓨터(예: 노트북과 리눅스 보드)에서 켜도 돼요. 가장 나중에 켠 쪽이 일을 맡고, 그쪽이 꺼지면 남은 쪽이 이어받아요. 다른 컴퓨터로 받고 싶으면 그 컴퓨터의 연결 앱을 껐다 켜면 돼요.
- 링크 읽기: 내가 적은 링크, 이 대화에 나온 링크, 프로젝트의 참고 링크의 사이트를 Claude가 열어 볼 수 있어요. 대화에 나온 적 없는 사이트는 열지 않아요(`dalgrak-helper web on`을 켜면 제한 없이 열어요). 줄임 링크는 넘어간 곳이 다른 사이트면 못 열 수 있어요.

## 코드 작업 맡기기 (Claude Code · Codex)

프로젝트를 열고 말하면, AI가 이 컴퓨터의 **프로젝트 작업 폴더**에서 코드를 만들고, 돌려 보고, 펌웨어를 컴파일해 보드에 올리는 것까지 할 수 있어요. Claude Code와 Codex 둘 다 같은 폴더, 같은 설계, 같은 규칙으로 일해요.

**켜는 법**

- 처음 코드 작업이 필요한 말이 오면, 이 앱의 창에 "AI가 이 컴퓨터의 작업 폴더에서 코드를 만들고 돌려도 될까요?"가 한 번 떠요. `y`를 누르면 기억해요.
- 바꾸려면 `dalgrak-helper coding on` · `dalgrak-helper coding off`. 꺼 두면 지금까지처럼 대화와 설계만 해요.
- Claude Code: 달그락 화면의 모델 선택에서 **Claude**를 고르면 돼요.
- Codex: `npm i -g @openai/codex`로 설치하고 `dalgrak-helper engine codex`로 바꿔요(원래대로는 `engine responses`). 내 ChatGPT 요금제를 써요.
- 컴퓨터를 켤 때 함께 켜지게 해 두었다면 창이 없어 물어볼 수 없어요. 터미널에서 `dalgrak-helper coding on`을 한 번 실행해 주세요.

**작업 폴더**

홈 폴더 아래 `Dalgrak/<프로젝트 이름>/`이에요. 프로젝트마다 하나이고, 턴이 끝나도 그대로 남아요. 내 파일이니 직접 열어 보고 고쳐도 돼요.

```
Dalgrak/모터 로봇/
  DALGRAK.md              달그락의 설계 요약: 보드, 부품, 핀 연결, 데이터 약속, 전원 (턴마다 새로 써요)
  SPEC.md CLAUDE.md AGENTS.md   달그락의 SW 명세와 코딩 규칙 (서버가 내려 줄 때)
  dalgrak/                보드 목록(boards.json), 데이터 약속 파일(contract.h 등)
  firmware/<보드>/        보드마다 하나씩. 펌웨어 코드
  linux/<기기>/           라즈베리 파이 같은 리눅스 기기에 올릴 파일과 설치 스크립트
  .dalgrak/               이 앱의 기록(지난 설계의 지문, 컴파일 결과물, 백업)
```

- 턴을 시작할 때마다 달그락의 최신 설계를 이 폴더에 다시 내려놓아요. 값이 없는 칸은 "확인하지 못함"으로 적고, AI에게 지어내지 말라고 알려요.
- 달그락에서 만든 SW 작업 파일(`SPEC.md`, `CLAUDE.md`, `AGENTS.md`)과 데이터 약속 파일(`dalgrak/contract.h`, `contract.ts`, `CONTRACT.md`)도 함께 내려놓아요. 보드별 폴더와 보드 이름(FQBN)은 달그락이 알려 준 보드 목록을 따르고, 달그락이 모르는 값은 채우지 않아요. 크기 제한 때문에 받지 못한 파일은 `DALGRAK.md`의 "받지 못한 파일"에 이유와 함께 적어요.
- **설계가 바뀌었으면**(보드, 부품, 핀, 데이터 약속, 전원, 명세) AI에게 "설계가 바뀌었어요. 코드의 이 부분을 다시 확인하세요"라고 무엇이 바뀌었는지와 함께 알려요.
- 보드가 여러 개면 `firmware/` 아래 보드별 폴더로 나눠요.
- 코드 작업에서 한 일은 달그락의 진행 기록(log_dev_progress)에 남아요. AI가 남기지 않으면 이 앱이 사실만 적어 남겨요.
- Claude Code는 지난 대화를 이어 가요(같은 프로젝트의 지난 코드 작업을 기억해요). 그 사이 달그락 화면에서 오간 말은 이번 말 앞에 붙여 줘요.

**안전 장치**

- AI는 작업 폴더 밖에 파일을 쓰지 못해요. 맥과 리눅스에서는 운영체제의 샌드박스 안에서 명령을 돌려요(리눅스는 `bubblewrap`과 `socat`이 깔려 있어야 해요. `dalgrak-helper status`가 알려 줘요). 샌드박스가 없는 곳(윈도우 등)에서는 명령을 돌릴 때마다 이 앱의 창에서 물어봐요.
- 관리자 권한(`sudo`), 디스크·시스템 명령, `git push`, 패키지 배포 같은 명령은 막아요.
- 지우기(`rm`), 권한 바꾸기(`chmod`), 인터넷으로 보내거나 받기(`curl`, `ssh`), 패키지 설치 같은 명령은 **이 앱의 창에서 사람에게 물어요.** `y` = 이번만, `a` = 이 프로젝트에서 같은 명령은 항상, `n` = 안 함.
- 창이 없어 묻지 못한 것은 하지 않고 기다리는 요청으로 남겨요. `dalgrak-helper approve`로 보고 허락할 수 있어요. "항상"으로 허락한 것은 `dalgrak-helper approvals`로 보고 `approvals clear`로 지워요.
- **실행한 명령, 이 앱이 한 일, 하지 않은 것, 만들거나 바꾼 파일**을 알려요. 달그락 화면의 "한 일" 상자에 보여요(달그락 서버가 아직 받지 못하면 답의 끝에 글로 붙어요).
- 이 앱의 창에서 대답을 기다리는 동안 달그락 화면에 "연결 앱 창에서 확인을 기다리고 있어요"가 보여요. 화면은 알려 주기만 해요. **허락은 이 컴퓨터의 창에서만 할 수 있어요.**
- 달그락 화면의 입력창 아래에 코딩 권한이 켜져 있는지(켜짐 · 꺼짐 · 아직 안 물음) 보여요. 바꾸는 것은 이 컴퓨터에서만 돼요(`dalgrak-helper coding on` · `off`).
- 컴파일, 보드 지원 파일 설치, 기기 설치, 긴 명령처럼 오래 걸리는 일을 하는 동안에는 몇 분마다 "아직 하고 있어요"를 화면에 보내요. 달그락은 15분 동안 소식이 없으면 멈춘 것으로 보고, 한 번의 말은 길어도 75분까지예요.

**펌웨어 컴파일과 보드에 올리기**

- Arduino 스케치(`.ino`)는 이 앱이 준비한 arduino-cli로 컴파일해요(아래 "펌웨어 만들기"와 같은 도구, 같은 허락).
- `platformio.ini`가 있으면 PlatformIO, `CMakeLists.txt`와 `main/`이 있으면 ESP-IDF를 써요. 이 둘은 이 컴퓨터에 이미 깔려 있을 때만 쓰고, 없으면 설치 방법을 안내해요(대신 깔지 않아요).
- 보드에 올리기 전에 이 앱의 창에서 물어봐요. 올리면 달그락에 올린 기록(record_firmware_flash)을 남겨요.
- 올린 기록에는 "연결 앱이 내 컴퓨터에서 올렸고 연결 앱 창에서 허락했다"는 것이 함께 남아요.
- 올린 뒤에는 보드가 시리얼로 보내는 줄을 읽어 달그락의 데이터 약속 검사(check_data_contract)에 넘겨요. 통과 여부는 사람이 정해요.
- 라이브러리는 AI가 정확한 이름과 버전을 청하고, 사람이 허락하면 Arduino 공식 목록에서 받아요.
- 설계에서 보드 이름(FQBN)을 알 수 없으면 지어내지 않고 사용자에게 물어요.

**리눅스 기기 (라즈베리 파이 등)**

1. AI가 작업 폴더의 `linux/<기기>/`에 설정 파일, 서비스 파일, 설치 스크립트(`install.sh`)를 만들어요.
2. 이 앱의 창에 올릴 파일 목록과 스크립트 내용이 떠요. 읽어 보고 `y`를 눌러요.
3. 이 앱이 SSH로 그 폴더를 기기의 `~/dalgrak/<프로젝트>/<기기>/`에 올리고 스크립트를 실행해요. 그 뒤 서비스 상태와 기록을 읽어 올 수 있어요.

- SSH는 이 컴퓨터에 이미 있는 키와 설정(`~/.ssh/config`, ssh-agent)을 그대로 써요. **이 앱은 비밀번호나 키를 받지도 저장하지도 않아요.** 비밀번호로만 들어갈 수 있는 기기라면 먼저 터미널에서 `ssh-copy-id <주소>`로 키 로그인을 열어 주세요.
- 처음 접속하는 기기는 터미널에서 한 번 직접 `ssh <주소>`로 들어가 지문을 확인해 주세요. 이 앱이 대신 받아 주지 않아요.
- 스크립트가 바뀌면 다시 물어봐요. 기기에서 `sudo`가 비밀번호를 물으면 멈추니, 그때는 기기에서 직접 실행해 주세요.

**지금의 한계** (꼭 읽어 주세요)

- 진짜 Claude Code, 진짜 Codex, 진짜 보드, 진짜 SSH 기기로는 아직 맞춰 보지 못했어요. 시험은 가짜 실행 파일로만 했어요. 안 되면 오류 문구를 알려 주세요.
- Codex는 자기 샌드박스(작업 폴더 안에서만 쓰기, 인터넷 막힘) 안에서 일하고, 그 안에서 파일을 지우는 것은 사람에게 묻지 않아요. Codex가 샌드박스 밖에서 명령을 실행하겠다고 물어 오면 이 앱의 창에서 사람에게 물어요. **허락한 명령은 울타리 없이 돌아요.** 막는 명령, 인터넷 연결을 여는 물음, 작업 폴더 밖 파일 바꾸기는 묻지 않고 거절해요. 창이 없으면 Codex가 아예 묻지 않게 해요. 이 물음과 답의 모양은 Codex 저장소의 정의에서 읽은 것이고, 진짜 Codex로는 아직 맞춰 보지 못했어요.
- 윈도우에서 Codex와 Claude Code는 셸(cmd)을 거쳐 띄워요. 사용자 폴더 이름에 `&`, `%`, `^` 같은 기호가 있으면 띄우지 못할 수 있어요.
- 윈도우에서는 운영체제 샌드박스가 없어요. 대신 명령마다 물어보니, 창을 켜 두고 써 주세요.
- 사진 보기는 Claude Code 방식에서 돼요. Codex 방식에도 넣었지만 실제 계정으로는 아직 확인하지 못했어요. PDF와 링크 읽기는 Claude Code 방식에서만 돼요.

## 펌웨어 만들기

달그락 대장간의 작업대 → 파일 → **테스트**에서 "펌웨어 만들기"를 누르면, 이 앱이 이 컴퓨터에서 펌웨어를 보드가 알아듣는 파일로 바꿔(컴파일) 화면으로 돌려줘요. 화면은 그 파일을 크롬·엣지에서 USB로 보드에 바로 올려요. 터미널 명령을 칠 일은 없어요.

**처음 한 번만 이렇게 해요**

1. 이 앱의 창에 "펌웨어를 만들려면 도구를 내려받아야 해요. 받을까요? (y/n)"가 떠요. `y`를 누르고 Enter를 눌러요. 대답은 기억해요.
2. 이 앱이 Arduino의 공식 도구(arduino-cli, 약 20MB)를 내려받아요. 1~2분 걸려요.
3. 보드 지원 파일을 설치해요. **크기가 커요.** ESP32 보드는 1GB 넘게 내려받고 설치하면 2~3GB를 차지해서, 인터넷 속도에 따라 10~30분 걸릴 수 있어요. 그동안 이 창을 닫지 말아 주세요.
4. 다음부터는 바로 컴파일해요(처음 컴파일은 몇 분, 그 뒤로는 더 빨라요).

**알아 두면 좋은 것**

- 도구와 보드 지원 파일은 이 앱의 폴더(`~/.config/dalgrak-helper/arduino/`)에만 둬요. 이미 깔린 Arduino IDE나 시스템 설정은 건드리지 않아요. 공간이 필요하면 그 폴더를 지워도 돼요(다음에 다시 받아요).
- 도구는 버전을 고정해(arduino-cli 1.6.0) 받고, Arduino가 공개한 체크섬(SHA-256)과 맞지 않으면 실행하지 않고 지워요.
- 펌웨어가 쓰는 라이브러리(예: `#include <HX711.h>`)는 자동으로 설치하지 않아요. 없으면 화면에 오류가 쉬운 말로 뜨니, 그대로 달그락에게 알려 주세요. (코드 작업을 켰다면 AI가 라이브러리를 청하고, 이 앱의 창에서 허락하면 받아요.)
- 쓰지 않으려면 `dalgrak-helper compile off`(기억해요), 이번 한 번만 빼려면 `dalgrak-helper --no-compile`로 켜요.
- 컴퓨터를 켤 때 함께 켜지게 해 두면 창이 없어 물어볼 수 없어요. 그때는 터미널에서 `dalgrak-helper compile on`을 한 번 실행해 주세요.
- 무엇을 내려받고 무엇을 실행하는지는 [SECURITY.md](SECURITY.md#펌웨어-만들기-arduino-cli)에 자세히 적었어요.

## 그림으로 외형 만들기 (TripoSG)

달그락 대장간 화면에서 사람이 **그림 한 장**을 올리고 "그림으로 외형 만들기"를 누르면, 이 앱이 **이 컴퓨터의 GPU**로 그 그림을 캐릭터 3D 모양(STL)으로 바꿔 달그락에 올려요. 만드는 도구는 오픈소스 [TripoSG](https://github.com/VAST-AI-Research/TripoSG)예요.

- **그림은 이 컴퓨터 밖으로 나가지 않아요.** 만드는 일은 모두 이 컴퓨터에서 하고, 달그락으로 올라가는 것은 만들어진 STL 파일뿐이에요.
- 시작은 화면의 단추를 누른 사람만 해요. AI는 시작하지 못해요.
- 베타 동안에는 내 GPU로만 돌려요. 사양이 안 되면 돌리지 않고, 화면에 "개발자에게 건의하기"가 보여요.

**필요한 것**

- NVIDIA GPU(CUDA), 메모리(VRAM) **8GB 이상**. 맥이나 내장 그래픽에서는 안 돼요.
- Python **3.10** 과 git. 이 앱이 대신 설치하지는 않아요. (TripoSG가 쓰는 꾸러미 numpy 1.22.3이 Python 3.10까지만 맞아요.)
- 디스크 여유 20GB 이상을 권해요. PyTorch(CUDA)와 모델 가중치가 각각 수 GB예요(정확한 크기는 확인하지 못했어요).

**쓰는 법**

```bash
dalgrak-helper shape3d status              # 내 GPU로 되는지, 설치됐는지 봐요
dalgrak-helper shape3d install             # 무엇을 받는지 보여 주고, y라고 하면 설치해요
dalgrak-helper shape3d install --cuda cu118   # 내 그래픽 드라이버에 맞는 CUDA 버전을 골라요 (기본 cu121)
dalgrak-helper shape3d remove              # 받은 것을 모두 지워요
```

(`npx github:1dyne/dalgrak-helper shape3d status` 처럼 써도 돼요.)

1. `shape3d install`을 실행하면 GPU, 디스크 여유, 받을 것과 받는 곳, 실행할 명령을 단계별로 그대로 보여 줘요. 읽어 보고 `y`를 눌러야만 받아요. 수십 분에서 몇 시간 걸릴 수 있어요.
2. 설치가 끝나면 이 앱을 켜 둬요. 달그락 화면에서 "그림으로 외형 만들기"를 쓸 수 있게 돼요.
3. 화면에서 그림(PNG·JPEG, 4MB까지)을 올리고 단추를 누르면 몇 분 뒤 STL이 프로젝트의 외형 파일로 올라가요.
4. 만든 모양에는 **실제 치수가 없어요.** 화면에서 "가장 긴 변을 몇 mm로 할지" 정해 주세요.

**알아 두면 좋은 것**

- 받는 곳은 네 군데뿐이에요: `github.com/VAST-AI-Research/TripoSG`(코드, 커밋 `fc5c40990181e2a756c4e0b1c2f4d6b5202faf8c`로 고정), `download.pytorch.org`(PyTorch), `pypi.org`(Python 꾸러미), `huggingface.co`(모델 가중치).
- 모두 이 앱의 폴더(`~/.config/dalgrak-helper/shape3d/`) 안의 전용 Python 가상환경에만 깔아요. 이미 깔린 Python이나 다른 프로젝트는 건드리지 않아요.
- 달그락에 알리는 내 컴퓨터 정보는 **GPU 이름과 메모리 크기(MB)** 뿐이에요.
- 한 번 만드는 데 20분을 넘기면 멈춰요. 면 수는 따로 정하지 않으면 10만 개로 줄여요(달그락의 올리기 한도 8MB에 맞추려고 15만 개까지만 돼요).
- 만든 모양이 닫힌 덩어리인지 간단히 검사해 결과를 화면에 알려요. 면이 서로 뚫고 지나가는지까지는 보지 않으니, 출력 전에 슬라이서에서 한 번 더 확인해 주세요.
- 이 저장소에서는 진짜 GPU로 TripoSG를 돌려 보지 못했어요(시험은 가짜 프로그램으로 했어요). 처음 쓸 때 문제가 나면 연결 앱 창에 나온 글과 함께 알려 주세요.

**라이선스 (직접 확인해 주세요)**

- TripoSG 코드: MIT (저장소의 LICENSE 원문으로 확인했어요).
- TripoSG 모델 가중치([huggingface.co/VAST-AI/TripoSG](https://huggingface.co/VAST-AI/TripoSG)): **확인하지 못했어요.**
- 배경 지우기 모델 RMBG-1.4([huggingface.co/briaai/RMBG-1.4](https://huggingface.co/briaai/RMBG-1.4)): TripoSG의 NOTICE 파일에는 라이선스 이름이 "bria-rmbg-1.4"라고만 적혀 있어요. 조건 원문(상업적으로 써도 되는지 등)은 **확인하지 못했어요.**
- TripoSG의 NOTICE 파일은 Diffusers(Apache 2.0), Tencent HunyuanDiT·FlashVDM(각각 Tencent의 커뮤니티 라이선스)에서 가져온 코드가 들어 있다고 적어요. 그 조건의 원문은 확인하지 못했어요.
- 만든 모양을 팔거나 제품에 쓰려면 위 페이지에서 조건을 먼저 읽어 주세요.

자세한 것은 [SECURITY.md](SECURITY.md#그림으로-외형-만들기-triposg)에 적었어요.

## 보안

설치하기 전에 [SECURITY.md](SECURITY.md)를 읽어 주세요. 이 앱이 무엇을 하고 무엇을 하지 않는지, 이 컴퓨터에 무엇이 남는지, 알고 있어야 할 위험을 적어 두었어요.

- 버전을 정해 쓰기: `npx github:1dyne/dalgrak-helper#8c19c359abc688ece7033b46751e621fadf4819a` (버전을 붙이지 않으면 그때의 최신 코드를 받아요)
- 로그인 정보는 운영체제의 보안 저장소 열쇠로 잠가 둬요. 확인: `npx github:1dyne/dalgrak-helper status`
- 검색에서 찾은 페이지를 직접 여는 기능은 기본으로 꺼져 있어요.

## 무엇이 어디로 가나요

```
달그락 대장간 화면 (어느 기기든)
        │  내가 쓴 말 / 화면에 보일 답
달그락 대장간 서버 ── 대화 기록·설계·파일 보관, 설계 규칙 검사
        │  내가 쓴 말 / 도구 호출 / 답
달그락 연결 앱 (이 컴퓨터) ── ChatGPT 로그인 보관
        │  AI 요청 (내 ChatGPT 요금제)
api.openai.com
```

- **ChatGPT 로그인 정보는 이 컴퓨터 밖으로 나가지 않아요.** `~/.config/dalgrak-helper/`에 본인만 읽을 수 있게(0600) 저장되고, `auth.openai.com`과 `api.openai.com`으로만 보내요. Codex를 쓸 때는 이 컴퓨터에서 도는 Codex 프로세스에 넘겨요. 달그락 대장간 서버는 이 토큰을 받지 않아요.
- **ChatGPT의 대화나 메모리에는 접근하지 않아요.** 요청하는 권한은 이름·이메일·프로필과 "요금제로 AI 요청하기"뿐이에요.
- **달그락 대장간 서버가 받는 것**은 달그락 로그인, 설계를 기록하는 도구 호출, 화면에 보여줄 답(코드 작업이면 실행한 명령과 바뀐 파일의 이름 목록이 함께 가요), 사람의 확인을 기다리는 일이 무엇인지 한 줄(명령이면 그 명령 줄), 코딩 권한이 켜져 있는지, 시리얼에서 읽어 검사에 넘긴 줄, 그리고 Codex가 만든 파일 중 글자로 된 작은 설계 파일이에요. 작업 폴더의 코드 자체는 이 컴퓨터에 남아요.
- **코드 작업**을 켜면 작업 폴더의 파일 내용이 내가 고른 AI(Claude Code는 Anthropic, Codex는 OpenAI)로 가요. 리눅스 기기에 올리기를 허락하면 그 폴더의 파일이 SSH로 그 기기에 가요.
- **펌웨어 만들기**를 쓰면 처음 한 번 `downloads.arduino.cc`(arduino-cli와 체크섬), 보드 목록 주소(ESP32는 `espressif.github.io`)와 그 목록에 적힌 곳에서 도구를 받아요. 달그락 대장간 서버에는 컴파일한 펌웨어 파일과 컴파일 기록만 올라가요.
- **그림으로 외형 만들기**를 쓰면 화면에서 올린 그림이 달그락 서버를 거쳐 이 컴퓨터로 와요. 이 컴퓨터에서 3D 모양으로 바꾼 뒤 그림은 지우고, 달그락에는 만들어진 STL만 올려요. 그림을 다른 곳(AI 회사, Hugging Face 등)으로 보내지 않아요. 설치할 때는 `github.com`, `download.pytorch.org`, `pypi.org`, `huggingface.co`에서 도구와 모델을 받아요. 달그락에는 GPU 이름과 메모리 크기만 알려요.
- 이 컴퓨터로 들어오는 연결은 없어요. 앱이 밖으로 묻는 연결만 써서 공유기 설정이 필요 없어요(로그인할 때만 잠깐 `127.0.0.1`에서 결과를 받아요).

## 사용량

AI 요청은 내 ChatGPT 요금제 사용량에서 나가요. [ChatGPT 설정 → 사용량](https://chatgpt.com/settings/usage)에서 이 앱의 사용량을 보고 한도를 정하거나 연결을 끊을 수 있어요. ChatGPT Plus·Pro 요금제에서 쓸 수 있어요.

## 어떻게 동작하나요

- ChatGPT 연결은 OpenAI의 [Sign in with ChatGPT · ChatGPT plan usage](https://developers.openai.com/siwc/token-sharing-open-source) 공개 흐름을 따라요(PKCE, 클라이언트 시크릿 없음, `127.0.0.1` 콜백, ID 토큰 검증).
- 달그락 연결은 Claude 커넥터와 같은 OAuth와 같은 MCP 도구를 써요. 설계 규칙과 검사는 전부 달그락 서버의 도구 안에 있어요.
- 의존 패키지가 없어요. `src/`의 파일이 전부라 직접 읽어볼 수 있어요.

| 파일 | 하는 일 |
|---|---|
| `src/openai-auth.mjs` | ChatGPT 로그인, 토큰 갱신, 로그아웃 |
| `src/dalgrak.mjs` | 달그락 대장간 로그인과 도구 호출 |
| `src/agent.mjs` | 한 번의 대화 턴(모델 호출 ↔ 도구 호출), 사진 붙이기 |
| `src/claude-code.mjs` | Claude Code로 하는 턴(설계 전용 · 코드 작업), 세션 이어 가기 |
| `src/codex.mjs` | Codex로 하는 턴, 만든 파일 올리기 |
| `src/coding.mjs` | 코드 작업 한 턴 여닫기: 권한 확인, 작업 폴더, 설계 내려놓기, 한 일 모으기 |
| `src/workspace.mjs` | 프로젝트 작업 폴더, 설계 내려놓기와 바뀐 것 찾기, 보드별 폴더, 작업 규칙 |
| `src/guard.mjs` | 울타리: 폴더 안팎 판단, 명령 분류(막기 · 묻기), Claude Code 권한 설정 |
| `src/approvals.mjs` | 코딩 권한(처음 한 번), 사람 확인(이번만 · 항상), 기다리는 요청 |
| `src/bench.mjs` | 작업대: 컴파일, 보드 찾기, 올리기, 시리얼 읽기, 라이브러리, 리눅스 기기(SSH) |
| `src/bench-mcp.mjs` · `src/mailbox.mjs` | AI가 작업대를 부르는 작은 도구 서버와, 그 요청을 이 앱 본체로 넘기는 우체통 |
| `src/relay.mjs` | 달그락 서버에서 말을 받아 답을 올려보내기, 방식 고르기 |
| `src/compile.mjs` | 펌웨어 컴파일: arduino-cli 받기(버전 고정·체크섬 확인), 보드 지원 파일 설치, 컴파일, 결과 올리기 |
| `src/compile-runner.mjs` | 컴파일 고리를 대화와 나란히 돌리기, 처음 한 번 묻기 |
| `src/launchers.mjs` | 바탕화면 바로가기, 함께 켜기 |
| `src/loopback.mjs` · `src/store.mjs` | 로그인 결과 받기, 로컬 저장 |

## 개발

```bash
npm test                              # 실제 로그인 없이 도는 테스트 (OpenAI·Claude Code·Codex·arduino-cli·ssh 자리는 가짜)
DALGRAK_SERVER=http://localhost:3000 node bin/dalgrak-helper.mjs   # 로컬 서버에 붙이기
```

## 라이선스

MIT. 이 앱은 OpenAI나 ChatGPT의 공식 제품이 아니에요.
