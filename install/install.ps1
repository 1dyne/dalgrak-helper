# 달그락 연결 앱 한 줄 설치 (윈도우)
#
#   powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/1dyne/dalgrak-helper/main/install/install.ps1 | iex"
#
# 하는 일 (관리자 권한을 쓰지 않고, 내 계정의 %LOCALAPPDATA%\dalgrak-helper 안에만 둬요):
#   1. Node.js 20 이상이 없으면 nodejs.org에서 받아 그 폴더의 node 에 풀어요 (받은 파일의 SHA-256을 확인해요).
#   2. 연결 앱을 GitHub에서 받아 그 폴더의 app 에 풀어요. 다시 실행하면 최신으로 바뀌어요.
#      켜져 있던 연결 앱(옛 버전도)은 먼저 끄고, 바꾸다 잘못되면 쓰던 것을 되돌려요.
#   3. 켜는 길 두 가지를 만들어요: 달그락 화면의 "켜기"(dalgrak:// 주소, 내 계정에만 등록)와 바탕화면 바로가기.
#      바탕화면의 '달그락 대장간'을 두 번 누르면 연결 앱을 켜고 달그락 화면을 열어요.
#   4. 지금 뒤에서 켜요. 이 창은 닫아도 돼요. 예전처럼 창으로 켜려면 DALGRAK_WINDOW=1
#      컴퓨터를 켤 때 함께 켜지게 해요. 끄는 곳은 달그락 화면(설정 → AI 연결). 한 번 끄면 다시 켜지 않아요. 처음부터 막으려면 DALGRAK_AUTOSTART=0.
#   쓸 AI(ChatGPT·Claude)는 달그락 화면에서 골라요. Claude를 고르면 그때 Claude Code를 공식 설치(claude.ai/install.ps1)로 받아요.
# 달그락 화면에서 받은 설치 파일(dalgrak-setup.bat)은 DALGRAK_SETUP=1로 불러요: 잘됐으면 0, 아니면 1로 끝내서 창을 닫을지 정하게 해요.
# 지우려면 %LOCALAPPDATA%\dalgrak-helper 안의 "달그락 지우기"를 두 번 누르거나, dalgrak-helper uninstall 을 실행해요.
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

function Get-Setting($name, $fallback) { $v = [Environment]::GetEnvironmentVariable($name); if ($v) { $v } else { $fallback } }
$repo = Get-Setting "DALGRAK_HELPER_REPO" "1dyne/dalgrak-helper"
$ref = Get-Setting "DALGRAK_HELPER_REF" "main"
$nodeLine = Get-Setting "DALGRAK_NODE_LINE" "latest-v22.x"
$root = Get-Setting "DALGRAK_HELPER_HOME" (Join-Path $env:LOCALAPPDATA "dalgrak-helper")

function Test-Node($path) {
  if (-not $path -or -not (Test-Path $path)) { return $false }
  try { return ((& $path -p "Number(process.versions.node.split('.')[0]) >= 20") -eq "true") } catch { return $false }
}

# 연결 앱을 부르고 결과를 $script:helperCode에 둬요. PowerShell 5.1은 프로그램이 오류 글을 내면 멈추므로 여기서만 풀어 둬요.
$script:helperCode = 0
function Invoke-Helper($exe) {
  $before = $ErrorActionPreference; $ErrorActionPreference = "Continue"
  try { & $exe @args; $script:helperCode = $LASTEXITCODE } catch { $script:helperCode = 1 } finally { $ErrorActionPreference = $before }
}
# 백신이나 방금 꺼진 프로그램이 폴더를 잠깐 붙들고 있을 수 있어요. 조금 기다렸다 다시 해요.
function Move-Patiently($from, $to) {
  for ($i = 1; ; $i++) {
    try { Move-Item $from $to -ErrorAction Stop; return } catch { if ($i -ge 8) { throw "쓰던 연결 앱이 아직 꺼지지 않았어요. 달그락 연결 앱 창을 모두 닫고 다시 해 주세요." }; Start-Sleep -Milliseconds (400 * $i) }
  }
}

$script:failed = $false
try {
  New-Item -ItemType Directory -Force -Path $root | Out-Null
  $tmp = Join-Path $root ("tmp-" + [Guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null

  # 1. Node.js
  $node = $null
  $own = Join-Path $root "node\node.exe"
  $found = Get-Command node -ErrorAction SilentlyContinue
  if (Test-Node $own) { $node = $own }
  elseif ($env:DALGRAK_OWN_NODE -ne "1" -and $found -and (Test-Node $found.Source)) { $node = $found.Source }
  else {
    Write-Host "1/4 Node.js를 받고 있어요 (이 폴더 안에만 둬요: $root\node)"
    $base = "https://nodejs.org/dist/$nodeLine"
    $sums = (Invoke-WebRequest -UseBasicParsing "$base/SHASUMS256.txt").Content
    $line = ($sums -split "`n") | Where-Object { $_ -match " node-v[0-9.]+-win-x64\.zip\s*$" } | Select-Object -First 1
    if (-not $line) { throw "이 컴퓨터에 맞는 Node.js 파일을 찾지 못했어요." }
    $parts = $line.Trim() -split "\s+"
    $zip = Join-Path $tmp "node.zip"
    Invoke-WebRequest -UseBasicParsing "$base/$($parts[1])" -OutFile $zip
    if ((Get-FileHash $zip -Algorithm SHA256).Hash.ToLower() -ne $parts[0].ToLower()) { throw "받은 Node.js 파일이 원본과 달라요. 다시 시도해 주세요." }
    Expand-Archive -Path $zip -DestinationPath (Join-Path $tmp "node") -Force
    $inner = Get-ChildItem (Join-Path $tmp "node") -Directory | Select-Object -First 1
    if (Test-Path (Join-Path $root "node")) { Remove-Item -Recurse -Force (Join-Path $root "node") }
    Move-Item $inner.FullName (Join-Path $root "node")
    $node = $own
    if (-not (Test-Node $node)) { throw "받은 Node.js가 실행되지 않아요." }
  }
  Write-Host "1/4 Node.js 준비됐어요 ($(& $node -v))"

  # 2. 연결 앱
  Write-Host "2/4 달그락 연결 앱을 받고 있어요"
  $appZip = Join-Path $tmp "app.zip"
  Invoke-WebRequest -UseBasicParsing "https://codeload.github.com/$repo/zip/$ref" -OutFile $appZip
  Expand-Archive -Path $appZip -DestinationPath (Join-Path $tmp "app") -Force
  $inner = Get-ChildItem (Join-Path $tmp "app") -Directory | Select-Object -First 1
  $newBin = Join-Path $inner.FullName "bin\dalgrak-helper.mjs"
  if (-not (Test-Path $newBin)) { throw "받은 연결 앱이 온전하지 않아요." }
  & $node $newBin help | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "받은 연결 앱이 이 컴퓨터에서 켜지지 않아요." }
  # 켜져 있는 연결 앱을 끄고 자리를 바꿔요. 옛것은 새것이 자리를 잡을 때까지 app.old로 둬요.
  Invoke-Helper $node $newBin stop --all
  $appDir = Join-Path $root "app"
  $oldDir = Join-Path $root "app.old"
  if (Test-Path $oldDir) { Remove-Item -Recurse -Force $oldDir }
  if (Test-Path $appDir) { Move-Patiently $appDir $oldDir }
  try { Move-Patiently $inner.FullName $appDir }
  catch { if (Test-Path $oldDir) { Move-Item $oldDir $appDir }; throw }
  if (Test-Path $oldDir) { Remove-Item -Recurse -Force $oldDir -ErrorAction SilentlyContinue }
  $app = Join-Path $root "app\bin\dalgrak-helper.mjs"
  # 어디서 받았는지 적어 둬요. 새 버전이 나오면 연결 앱이 같은 곳에서 스스로 받아요.
  Invoke-Helper $node $app note-install $repo $ref

  # 3. 켜는 길 (못 만들어도 설치는 계속해요)
  Write-Host "3/4 켜는 길을 만들어요 (달그락 화면의 '켜기', 바탕화면의 '달그락 대장간')"
  Invoke-Helper $node $app register-url
  Invoke-Helper $node $app install-shortcut
  $script:shortcut = $script:helperCode -eq 0
  if (-not $script:shortcut) { Write-Host "바탕화면 바로가기는 만들지 못했어요. 달그락 화면의 '켜기'로 켜 주세요." }
  # 함께 켜기를 이미 골라 둔 컴퓨터면 새 버전에 맞게 파일만 다시 써요. 처음이면 아래에서 켤 때 함께 만들어요.
  $startup = [Environment]::GetFolderPath("Startup")
  if ($env:DALGRAK_AUTOSTART -eq "1" -or ($startup -and (Test-Path (Join-Path $startup "달그락 연결 앱.bat")))) { Invoke-Helper $node $app autostart on }
}
catch {
  Write-Host ""
  Write-Host "설치하지 못했어요: $($_.Exception.Message)"
  Write-Host "이 창의 글을 그대로 복사해 1dyne.official@gmail.com 으로 보내 주시면 도와드릴게요."
  $script:failed = $true
}
finally {
  if ($tmp -and (Test-Path $tmp)) { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
}

# 직접 연 PowerShell 창에서는 exit를 쓰지 않아요(창이 닫혀 글을 못 봐요)
$script:setup = $env:DALGRAK_SETUP -eq "1"
if ($script:failed) { if ($script:setup) { exit 1 }; return }
if ($env:DALGRAK_INSTALL_ONLY -eq "1") { Write-Host "설치만 하고 마쳤어요."; if ($script:setup) { exit 0 }; return }

# Claude Code는 미리 받지 않아요: 달그락 화면에서 Claude를 고르면 그때 연결 앱이 받아요(src/ai-login.mjs).
# 지금 함께 받으려면 DALGRAK_WITH_CLAUDE=1
if ($env:DALGRAK_WITH_CLAUDE -eq "1") {
  Write-Host "Claude Code를 받고 있어요 (claude.ai 공식 설치)"
  try { Invoke-Expression (Invoke-RestMethod "https://claude.ai/install.ps1") *> $null }
  catch { Write-Host "Claude Code는 받지 못했어요. 달그락 화면에서 Claude를 고르면 다시 받아요." }
}

# 4. 켜기. 지금 뒤에서 켜요. 안 되면 예전처럼 이 창에서 켜요.
if ($env:DALGRAK_WINDOW -ne "1") {
  Invoke-Helper $node $app launch --quiet
  if ($script:helperCode -eq 0) {
    Write-Host ""
    if ($script:shortcut) { Write-Host "4/4 다 됐어요. 바탕화면에 '달그락 대장간'이 생겼어요." } else { Write-Host "4/4 다 됐어요." }
    Write-Host "브라우저에 달그락 화면이 열리면 '허용'을 눌러 주세요."
    if ($script:setup) { Write-Host "이 창은 저절로 닫혀요."; Start-Sleep -Seconds 8; exit 0 }
    Write-Host "이 창은 닫아도 돼요."
    return
  }
}
Write-Host "4/4 연결 앱을 켜요. 브라우저가 열리면 로그인해 주세요. 이 창은 닫지 말고 켜 두세요."
Write-Host ""
& $node $app
