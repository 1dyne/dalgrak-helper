import { spawn } from "node:child_process";
import { encoded } from "./launchers.mjs";

// 창 없이 뒤에서 돌 때(컴퓨터를 켤 때 함께 켜짐) 사람에게 묻는 길: 운영체제의 알림 창.
// 터미널이 없어도 "해도 될까요?"를 이 컴퓨터에서, 이 앱이 띄운 창으로만 묻는다. 달그락 서버나 웹 페이지는 이 창을 누를 수 없다.
// 글은 명령 줄에 끼워 넣지 않는다(맥은 인자, 윈도우는 환경 변수로 넘긴다): 묻는 글에 무엇이 들어 있어도 명령이 되지 않는다.

const TITLE = "달그락 연결 앱";
const MAX_TEXT = 1400;

/** 알림 창으로 물을 수 있는가. 뒤에서 도는 중(DALGRAK_BACKGROUND=1)인 맥·윈도우에서만 */
export const dialogOn = ({ platform = process.platform, env = process.env } = {}) => env.DALGRAK_BACKGROUND === "1" && env.DALGRAK_DIALOG !== "off" && (platform === "darwin" || platform === "win32");

const clip = (text) => { const t = String(text ?? "").replace(/\r/g, "").trim(); return t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT)}\n…(줄였어요)` : t; };

// 맥: 첫 단추가 기본(Enter)이다. 거절을 맨 앞에 둬서, 무심코 Enter를 눌러도 허락되지 않는다.
const MAC_SCRIPT = (count) => [
  "on run argv",
  `set theButtons to {${Array.from({ length: count }, (_, i) => `item ${i + 4} of argv`).join(", ")}}`,
  "set r to display dialog (item 1 of argv) with title (item 2 of argv) buttons theButtons default button 1 with icon caution giving up after ((item 3 of argv) as integer)",
  "if gave up of r then return \"\"",
  "return button returned of r",
  "end run"
];

// 윈도우: 작은 창 하나. 글과 단추 이름은 환경 변수로 받는다. 고른 단추의 번호를 한 줄로 내놓는다.
const WIN_SCRIPT = `Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$labels = $env:DALGRAK_DLG_BUTTONS -split "\`n"
$f = New-Object Windows.Forms.Form; $f.Text = $env:DALGRAK_DLG_TITLE; $f.TopMost = $true; $f.StartPosition = 'CenterScreen'; $f.FormBorderStyle = 'FixedDialog'; $f.MaximizeBox = $false; $f.MinimizeBox = $false; $f.ClientSize = New-Object Drawing.Size(520, 300); $f.Tag = -1
$t = New-Object Windows.Forms.TextBox; $t.Multiline = $true; $t.ReadOnly = $true; $t.ScrollBars = 'Vertical'; $t.TabStop = $false; $t.Text = ($env:DALGRAK_DLG_TEXT -replace "\`n", "\`r\`n"); $t.SetBounds(12, 12, 496, 236); $f.Controls.Add($t)
$x = 508
for ($i = $labels.Count - 1; $i -ge 0; $i--) { $b = New-Object Windows.Forms.Button; $b.Text = $labels[$i]; $b.Tag = $i; $b.SetBounds($x - 150, 258, 146, 30); $x -= 154; $b.Add_Click({ $f.Tag = $this.Tag; $f.Close() }); $f.Controls.Add($b); if ($i -eq 0) { $f.AcceptButton = $b; $f.ActiveControl = $b } }
$timer = New-Object Windows.Forms.Timer; $timer.Interval = [Math]::Min([int]$env:DALGRAK_DLG_SECONDS, 2000000) * 1000; $timer.Add_Tick({ $f.Close() }); $timer.Start()
[void]$f.ShowDialog(); Write-Output $f.Tag`;

/**
 * 알림 창을 띄울 명령. 순수 함수(테스트한다).
 * @param {{ platform?: string, text: string, buttons: string[], timeoutSec?: number, title?: string }} options buttons[0]이 기본 단추(거절을 둔다). 맥은 3개까지
 * @returns {{ command: string, args: string[], env: Record<string, string> }}
 */
export function dialogCommand({ platform = process.platform, text, buttons, timeoutSec = 300, title = TITLE }) {
  const labels = buttons.slice(0, 3).map((b) => String(b).replace(/\s+/g, " ").slice(0, 24));
  const seconds = String(Math.max(5, Math.min(86_400, Math.round(timeoutSec))));
  if (platform === "darwin") return { command: "osascript", args: [...MAC_SCRIPT(labels.length).flatMap((line) => ["-e", line]), clip(text), title, seconds, ...labels], env: {} };
  return { command: "powershell", args: encoded(WIN_SCRIPT).filter((a) => a !== "-NonInteractive"), env: { DALGRAK_DLG_TEXT: clip(text), DALGRAK_DLG_TITLE: title, DALGRAK_DLG_BUTTONS: labels.join("\n"), DALGRAK_DLG_SECONDS: seconds } };
}

/** 명령이 내놓은 글에서 고른 단추의 번호를 읽는다. 시간이 지났거나 창을 닫았으면 null */
export function dialogAnswer({ platform = process.platform, stdout, buttons }) {
  const out = String(stdout ?? "").trim();
  if (platform === "darwin") { const at = buttons.slice(0, 3).map((b) => String(b).replace(/\s+/g, " ").slice(0, 24)).indexOf(out); return at >= 0 ? at : null; }
  const n = /^-?\d+$/.test(out) ? Number(out) : -1;
  return n >= 0 && n < buttons.length ? n : null;
}

/**
 * 알림 창으로 묻는다.
 * @returns {Promise<number|null>} 고른 단추의 번호. 대답이 없거나 창을 띄우지 못했으면 null(= 허락하지 않음)
 */
export function nativeAsk({ text, buttons, timeoutSec = 300, platform = process.platform, spawnImpl = spawn, signal }) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(null);
    let out = "";
    try {
      const { command, args, env } = dialogCommand({ platform, text, buttons, timeoutSec });
      const child = spawnImpl(command, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
      const timer = setTimeout(() => { try { child.kill(); } catch { /* 이미 끝남 */ } }, (timeoutSec + 15) * 1000);
      // 달그락 화면에서 먼저 답했으면 이 창은 거둔다
      const close = () => { try { child.kill(); } catch { /* 이미 끝남 */ } };
      signal?.addEventListener("abort", close, { once: true });
      const end = () => { clearTimeout(timer); signal?.removeEventListener("abort", close); };
      child.stdout.on("data", (chunk) => { out += chunk; });
      child.on("error", () => { end(); resolve(null); });
      child.on("close", (code) => { end(); resolve(code === 0 ? dialogAnswer({ platform, stdout: out, buttons }) : null); });
    } catch { resolve(null); }
  });
}
