#!/usr/bin/env node
// 시험용 가짜 nvidia-smi. FAKE_GPUS에 적은 줄을 그대로 내놓는다. FAKE_SMI_FAIL=1이면 드라이버 오류처럼 실패한다.
import { appendFileSync } from "node:fs";
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ smi: process.argv.slice(2) })}\n`);
if (process.env.FAKE_SMI_FAIL === "1") { console.error("NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver."); process.exit(9); }
process.stdout.write(process.env.FAKE_GPUS ?? "NVIDIA GeForce RTX 3060, 12288\n");
