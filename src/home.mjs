import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { autostartFile } from "./launchers.mjs";
import { installInfo } from "./update.mjs";
import { read, write } from "./store.mjs";

// 이 컴퓨터를 달그락 화면에서 알아보게 하는 것.
//
// 연결 앱을 두 대(학교 컴퓨터와 집 컴퓨터)에서 켜면, 하나가 꺼졌을 때 다른 하나가 말없이 이어받는다. 그때 화면이
// "어느 컴퓨터인지"를 말하지 못하면 사람은 버전이나 권한이 저절로 바뀐 줄 안다. 그래서 컴퓨터 이름을 함께 보낸다.
//
//   id    이 컴퓨터에 처음 켤 때 만든 아무 뜻 없는 번호. 켤 때마다 바뀌는 device.id와 달리 그대로 남아, 화면에서 고른 컴퓨터를 기억하게 한다.
//   name  컴퓨터 이름(운영체제 설정의 이름). 서버가 받는다고 한 뒤에만, 로그인한 내 계정에만 간다. 보내지 않으려면
//         DALGRAK_DEVICE_NAME 에 다른 이름을 적는다(예: DALGRAK_DEVICE_NAME=노트북).

const FILE = "device.json";
/** 이 컴퓨터의 번호. 로그인 수단이 아니다: 이것만 알아서는 아무것도 할 수 없다 */
export function homeId() {
  const saved = read(FILE)?.id;
  if (typeof saved === "string" && /^[0-9a-f-]{36}$/.test(saved)) return saved;
  const id = randomUUID();
  try { write(FILE, { id }); } catch { /* 적지 못하면 켤 때마다 새 컴퓨터로 보인다 */ }
  return id;
}

/** 화면에 보일 컴퓨터 이름. 제어 문자는 빼고 40자까지 */
export function homeName({ env = process.env, host = hostname } = {}) {
  let name = env.DALGRAK_DEVICE_NAME ?? "";
  if (!name.trim()) { try { name = host(); } catch { name = ""; } name = name.replace(/\.(local|lan|home)$/i, ""); }
  return name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40) || "이름 없는 컴퓨터";
}

/** 컴퓨터를 켤 때 함께 켜지는가 */
export const autostartOn = ({ file = autostartFile(), exists = existsSync } = {}) => exists(file.path);

/**
 * 인사에 싣는 이 컴퓨터의 상태.
 * @param {{ state: string, what?: string }} health health.mjs의 checkHealth가 준 것
 * @param {{ claude?: "installing"|"failed" }} [progress] 지금 하는 중인 설치(ai-login.mjs). AI마다의 상태에 덧씌운다
 * @returns {{ id: string, name: string, autostart: boolean, ai: "ok"|"login"|"missing", installed: boolean, ais?: object }}
 */
export function homeOf(health = { state: "ok" }, progress = {}) {
  return {
    id: homeId(), name: homeName(), autostart: autostartOn(),
    ai: health.state !== "login" ? "ok" : health.what === "missing" ? "missing" : "login",
    // 설치 파일로 깐 것인가: 그래야 화면의 "켜기"로 켤 수 있고, 새 버전으로 스스로 바뀐다
    installed: installInfo() !== null,
    ...(health.ais ? { ais: { ...health.ais, ...progress } } : {})
  };
}
