# 달그락 연결 앱 한 줄 설치 (윈도우)
#
#   powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/1dyne/dalgrak-helper/main/install/install.ps1 | iex"
#
# 하는 일 (관리자 권한을 쓰지 않고, 내 계정의 %LOCALAPPDATA%\dalgrak-helper 안에만 둬요):
#   1. Node.js 20 이상이 없으면 nodejs.org에서 받아 그 폴더의 node 에 풀어요 (받은 파일의 SHA-256을 확인해요).
#   2. 연결 앱을 GitHub에서 받아 그 폴더의 app 에 풀어요. 다시 실행하면 최신으로 바뀌어요.
#   3. 바탕화면에 "달그락 연결 앱" 바로가기를 만들어요 (지금 상태를 보는 창이에요).
#   4. Claude Code가 없으면 공식 설치 스크립트(claude.ai/install.ps1)로 받아요. 건너뛰려면 DALGRAK_SKIP_CLAUDE=1
#   5. 컴퓨터를 켤 때 창 없이 함께 켜지게 하고, 지금도 뒤에서 켜요. 이 창은 닫아도 돼요. 예전처럼 창으로 켜려면 DALGRAK_NO_AUTOSTART=1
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
    Write-Host "1/5 Node.js를 받고 있어요 (이 폴더 안에만 둬요: $root\node)"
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
  Write-Host "1/5 Node.js 준비됐어요 ($(& $node -v))"

  # 2. 연결 앱
  Write-Host "2/5 달그락 연결 앱을 받고 있어요"
  $appZip = Join-Path $tmp "app.zip"
  Invoke-WebRequest -UseBasicParsing "https://codeload.github.com/$repo/zip/$ref" -OutFile $appZip
  Expand-Archive -Path $appZip -DestinationPath (Join-Path $tmp "app") -Force
  $inner = Get-ChildItem (Join-Path $tmp "app") -Directory | Select-Object -First 1
  if (-not (Test-Path (Join-Path $inner.FullName "bin\dalgrak-helper.mjs"))) { throw "받은 연결 앱이 온전하지 않아요." }
  if (Test-Path (Join-Path $root "app")) { Remove-Item -Recurse -Force (Join-Path $root "app") }
  Move-Item $inner.FullName (Join-Path $root "app")
  $app = Join-Path $root "app\bin\dalgrak-helper.mjs"
  # 어디서 받았는지 적어 둬요. 새 버전이 나오면 연결 앱이 같은 곳에서 스스로 받아요.
  try { & $node $app note-install $repo $ref } catch {}

  # 3. 바탕화면 바로가기 (못 만들어도 설치는 계속해요)
  Write-Host "3/5 바탕화면에 바로가기를 만들어요"
  try { & $node $app install-shortcut } catch { Write-Host "바로가기는 만들지 못했어요. 다음에는 이 한 줄을 다시 붙여넣어 켜 주세요." }
}
catch {
  Write-Host ""
  Write-Host "설치하지 못했어요: $($_.Exception.Message)"
  Write-Host "이 창의 글을 그대로 복사해 1dyne.official@gmail.com 으로 보내 주시면 도와드릴게요."
  return
}
finally {
  if ($tmp -and (Test-Path $tmp)) { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
}

if ($env:DALGRAK_INSTALL_ONLY -eq "1") { Write-Host "설치만 하고 마쳤어요."; return }

# 4. Claude Code (내 Claude 구독으로 답하는 프로그램). 있으면 그대로 쓰고, 없으면 공식 설치 스크립트로 받아요.
$claudeFound = (Get-Command claude -ErrorAction SilentlyContinue) -or (Test-Path (Join-Path $env:USERPROFILE ".local\bin\claude.exe")) -or (Test-Path (Join-Path $env:APPDATA "npm\claude.cmd"))
if ($claudeFound) { Write-Host "4/5 Claude Code가 이미 있어요" }
elseif ($env:DALGRAK_SKIP_CLAUDE -eq "1") { Write-Host "4/5 Claude Code 설치는 건너뛰어요" }
else {
  Write-Host "4/5 Claude Code를 받고 있어요 (claude.ai 공식 설치)"
  try { Invoke-Expression (Invoke-RestMethod "https://claude.ai/install.ps1") *> $null; Write-Host "4/5 Claude Code 준비됐어요" }
  catch { Write-Host "Claude Code는 받지 못했어요. 나중에 달그락 화면의 안내를 따라 주세요. 설치는 계속해요." }
}

# 5. 켜기. 컴퓨터를 켤 때 함께 켜지게 하고 지금도 뒤에서 켜요. 안 되면 예전처럼 이 창에서 켜요.
if ($env:DALGRAK_NO_AUTOSTART -ne "1") {
  $started = $false
  try { & $node $app autostart on; $started = ($LASTEXITCODE -eq 0) } catch {}
  if ($started) {
    Write-Host ""
    Write-Host "5/5 다 됐어요. 연결 앱이 뒤에서 켜졌어요."
    Write-Host "브라우저에 달그락 화면이 열리면 '연결 허용'을 눌러 주세요. 이 창은 닫아도 돼요."
    return
  }
}
Write-Host "5/5 연결 앱을 켜요. 브라우저가 열리면 로그인해 주세요. 이 창은 닫지 말고 켜 두세요."
Write-Host ""
& $node $app
