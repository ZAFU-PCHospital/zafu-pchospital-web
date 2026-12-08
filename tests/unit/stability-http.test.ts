import assert from "node:assert/strict";
import { beforeEach, afterEach, test } from "node:test";
import { setImmediate } from "node:timers/promises";

import { POST as login } from "../../src/app/api/v1/auth/login/route";
import { POST as signup } from "../../src/app/api/v1/join-applications/route";
import { POST as upload } from "../../src/app/api/v1/repairs/[id]/photos/route";
import { GET as repairExport } from "../../src/app/api/v1/admin/repairs/export/route";
import { GET as memberExport } from "../../src/app/api/v1/admin/members/export/route";
import { GET as joinExport } from "../../src/app/api/v1/admin/join-applications/export/route";
import { authService } from "../../src/features/auth/auth-service";
import { repairExportService } from "../../src/features/admin/repair-export-service";
import { memberExportService } from "../../src/features/admin/member-export-service";
import { joinApplicationExportService } from "../../src/features/admin/join-application-export-service";
import { exportGate } from "../../src/features/admin/export-admission";
import { repairPhotoService } from "../../src/features/repairs/repair-photo-service";
import { assertPhotoRequestSize } from "../../src/features/repairs/repair-photo-request";
import { AppError } from "../../src/lib/api/errors";
import { apiFailure } from "../../src/lib/api/response";
import { resetRateLimitsForTests } from "../../src/lib/api/rate-limit";
import { permissionsForRoles } from "../../src/lib/auth/permissions";
import { resetServerEnvForTests } from "../../src/lib/env";

let previous: NodeJS.ProcessEnv;
beforeEach(() => {
  previous = { ...process.env };
  Object.assign(process.env, {
    DATABASE_URL: "mysql://unused",
    AUTH_SECRET: "unit-test-auth-secret-at-least-32-bytes",
    INVITE_CODE_PEPPER: "unit-test-invite-pepper",
    PII_AUDIT_PEPPER: "unit-test-audit-pepper",
    APP_BASE_URL: "https://example.invalid",
    EMAIL_GATE_MODE: "off",
    UPLOAD_MAX_BYTES: "10485760",
    UPLOAD_MAX_FILES_PER_REPAIR: "9",
  });
  resetServerEnvForTests();
  resetRateLimitsForTests();
});
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
  Object.assign(process.env, previous);
  resetServerEnvForTests();
  resetRateLimitsForTests();
});

const principal: Awaited<ReturnType<typeof authService.authenticate>> = {
  userId: "41000000-0000-4000-8000-000000000001",
  displayName: "测试管理员",
  roles: ["ADMIN"],
  permissions: permissionsForRoles(["ADMIN"]),
  memberProfileId: null,
  memberStatus: null,
  mustChangePassword: false,
  sessionId: "test-session",
  expiresAt: "2030-01-01T00:00:00Z",
  rememberMe: false,
};

function request(path: string, body = "{", ip = "192.0.2.10") {
  return new Request(`https://example.invalid/api/v1/${path}`, {
    method: "POST",
    headers: {
      origin: "https://example.invalid",
      "x-real-ip": ip,
      "x-request-id": "req_410_http",
      cookie: "pc_hospital_session=unit-test",
    },
    body,
  });
}

test("未知异常与受控 5xx 输出可关联日志，消息、cause 与多行敏感内容不进入日志", async (t) => {
  const logs: string[] = [];
  t.mock.method(console, "error", (line: string) => logs.push(line));
  const message = "SQL password=secret-410\n    at private-410@example.invalid";
  const error = new TypeError(message, { cause: new Error("cause-secret-410") });
  const response = apiFailure(error, "req_410_error");
  assert.equal(response.status, 500);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal((await response.json()).meta.requestId, "req_410_error");
  const log = JSON.parse(logs[0]);
  assert.equal(log.event, "api_error");
  assert.equal(log.requestId, "req_410_error");
  assert.equal(log.errorName, "TypeError");
  assert.equal(log.code, "INTERNAL_ERROR");
  assert.ok(log.stack.length > 0 && log.stack.length <= 5);
  assert.doesNotMatch(logs[0], /secret-410|private-410|password=/);
  apiFailure(new AppError("REPAIR_PHOTO_STORAGE_FAILED", "storage-secret-410"), "req_controlled");
  assert.equal(JSON.parse(logs[1]).code, "REPAIR_PHOTO_STORAGE_FAILED");
  apiFailure({ password: "non-error-secret-410" }, "req_non_error");
  assert.doesNotMatch(logs[2], /non-error-secret-410/);
  apiFailure(new AppError("FORBIDDEN", "禁止访问"), "req_403");
  assert.equal(logs.length, 3);
});

test("登录与招募写入口的非法 JSON 返回 400，解析内容不回显", async (t) => {
  const calls = t.mock.method(authService, "login", async () => {
    throw new Error("不应验密");
  });
  for (const route of [login, signup]) {
    const response = await route(request("test", '{"password":"secret-410"'));
    assert.equal(response.status, 400);
    const text = await response.text();
    assert.equal(JSON.parse(text).error.code, "VALIDATION_FAILED");
    assert.doesNotMatch(text, /secret-410|SyntaxError/);
  }
  assert.equal(calls.mock.callCount(), 0);
});

test("登录按 IP 在正文解析和验密前限流，换 QQ 不换桶，独立 IP 与窗口重置有效", async (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  const calls = t.mock.method(authService, "login", async () => {
    throw new AppError("AUTH_INVALID_CREDENTIALS", "账号或密码错误");
  });
  for (let i = 0; i < 60; i++) {
    const response = await login(
      request("auth/login", JSON.stringify({ qq: `12345${i}`, password: "x" })),
    );
    assert.equal(response.status, 401);
  }
  const blocked = request("auth/login");
  t.mock.method(blocked, "json", async () => assert.fail("超限后不应解析正文"));
  assert.equal((await login(blocked)).status, 429);
  assert.equal(calls.mock.callCount(), 60);
  assert.equal((await login(request("auth/login", "{", "192.0.2.11"))).status, 400);
  now += 60_000;
  assert.equal((await login(request("auth/login"))).status, 400);
});

test("照片请求体边界与配置一致，超限在 multipart 和上传服务之前返回 413", async (t) => {
  const cap = 9 * 10 * 1024 * 1024 + 1024 * 1024;
  const sized = (size: string) =>
    new Request("https://example.invalid", { headers: { "content-length": size } });
  assert.doesNotThrow(() => assertPhotoRequestSize(sized(String(cap))));
  assert.doesNotThrow(() => assertPhotoRequestSize(sized(String(20 * 1024 * 1024))));
  assert.doesNotThrow(() => assertPhotoRequestSize(new Request("https://example.invalid")));
  assert.throws(() => assertPhotoRequestSize(sized("-1")), { code: "VALIDATION_FAILED" });
  assert.throws(() => assertPhotoRequestSize(sized("999999999999999999999")), { status: 413 });
  t.mock.method(authService, "authenticate", async () => principal);
  const uploadCall = t.mock.method(repairPhotoService, "upload", async () =>
    assert.fail("不应上传"),
  );
  const req = request("repairs/test/photos");
  req.headers.set("content-length", String(cap + 1));
  t.mock.method(req, "formData", async () => assert.fail("不应读取 multipart"));
  const response = await upload(req, { params: Promise.resolve({ id: "test" }) });
  assert.equal(response.status, 413);
  assert.equal((await response.json()).error.code, "REPAIR_PHOTO_TOO_LARGE");
  assert.equal(uploadCall.mock.callCount(), 0);
  process.env.UPLOAD_MAX_BYTES = "100";
  process.env.UPLOAD_MAX_FILES_PER_REPAIR = "2";
  assert.throws(() => assertPhotoRequestSize(sized(String(1024 * 1024 + 201))), { status: 413 });
});

test("三类 HTTP 导出共享单任务和一个等待位，队列满返回 429，失败释放后继续执行", async (t) => {
  t.mock.method(authService, "authenticate", async () => principal);
  let failFirst!: () => void;
  const firstTask = new Promise<never>((_, reject) => {
    failFirst = () => reject(new AppError("EXPORT_ROW_LIMIT_EXCEEDED", "超限"));
  });
  t.mock.method(repairExportService, "export", () => firstTask);
  const memberCall = t.mock.method(memberExportService, "export", async () => ({
    format: "CSV" as const,
    body: new Uint8Array([1]),
    rowCount: 1,
    fileName: "test.csv",
    contentType: "text/csv",
  }));
  const joinCall = t.mock.method(joinApplicationExportService, "export", async () =>
    assert.fail("队列满不应取数"),
  );
  const get = () =>
    new Request("https://example.invalid/api/v1/admin/test/export", {
      headers: { cookie: "pc_hospital_session=unit-test" },
    });
  const first = repairExport(get());
  await setImmediate();
  const second = memberExport(get());
  await setImmediate();
  const third = await joinExport(get());
  assert.equal(third.status, 429);
  assert.equal(third.headers.has("Content-Disposition"), false);
  assert.equal(memberCall.mock.callCount(), 0);
  assert.equal(joinCall.mock.callCount(), 0);
  failFirst();
  assert.equal((await first).status, 409);
  assert.equal((await second).status, 200);
  assert.equal(memberCall.mock.callCount(), 1);
  assert.deepEqual(exportGate.snapshot(), { active: 0, waiting: 0 });
  t.mock.method(authService, "authenticate", async () => ({
    ...principal,
    roles: ["MEMBER"],
    permissions: permissionsForRoles(["MEMBER"]),
  }));
  assert.equal((await repairExport(get())).status, 403);
  assert.deepEqual(exportGate.snapshot(), { active: 0, waiting: 0 });
});
