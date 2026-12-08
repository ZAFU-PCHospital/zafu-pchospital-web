import assert from "node:assert/strict";
import test from "node:test";
import { validateProductionEnv } from "../../src/lib/env";
import { register } from "../../src/instrumentation";

const valid: NodeJS.ProcessEnv = {
  NODE_ENV: "production",
  DATABASE_URL: "mysql://unused",
  AUTH_SECRET: "test-auth",
  INVITE_CODE_PEPPER: "test-invite",
  PII_AUDIT_PEPPER: "test-audit",
  APP_BASE_URL: "https://example.invalid",
  RECRUITMENT_CYCLE: "2026-autumn",
};

test("生产启动要求配置显式齐全，错误只包含变量名，不读取数据库", () => {
  assert.doesNotThrow(() => validateProductionEnv(valid));
  for (const name of Object.keys(valid).filter((key) => key !== "NODE_ENV")) {
    assert.throws(
      () => validateProductionEnv({ ...valid, [name]: "  " }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, new RegExp(name));
        assert.doesNotMatch(error.message, /test-auth|test-invite|test-audit/);
        return true;
      },
    );
  }
  assert.throws(
    () => validateProductionEnv({ ...valid, RECRUITMENT_CYCLE: "configure-before-opening" }),
    /RECRUITMENT_CYCLE/,
  );
});

test("生产站点源必须 HTTPS 且非本机，不带凭据、路径或查询串", () => {
  for (const APP_BASE_URL of [
    "bad-url",
    "http://example.invalid",
    "https://localhost",
    "https://127.0.0.1",
    "https://[::1]",
    "https://0.0.0.0",
    "https://app.localhost",
    "https://user:password@example.invalid",
    "https://example.invalid/path",
    "https://example.invalid/?key=secret",
  ]) {
    assert.throws(
      () => validateProductionEnv({ ...valid, APP_BASE_URL }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /APP_BASE_URL/);
        assert.doesNotMatch(error.message, /password|secret/);
        return true;
      },
    );
  }
  assert.doesNotThrow(() => validateProductionEnv({ NODE_ENV: "development" }));
  assert.doesNotThrow(() => validateProductionEnv({ NODE_ENV: "test" }));
});

test("CI/E2E 逃生阀只放行本机 HTTP 站点源，生产默认仍拒绝", () => {
  // 未设置开关：localhost HTTP 仍被拒绝（生产不会误放行）。
  assert.throws(
    () => validateProductionEnv({ ...valid, APP_BASE_URL: "http://localhost:3311" }),
    /APP_BASE_URL/,
  );
  // 设置开关：放行本机 HTTP（E2E 需要），保留端口。
  assert.doesNotThrow(() =>
    validateProductionEnv({
      ...valid,
      APP_BASE_URL: "http://localhost:3311",
      RECRUITMENT_CYCLE: "e2e-smoke",
      ALLOW_INSECURE_APP_BASE_URL: "true",
    }),
  );
  // 开关只对本机生效：非本机 HTTP 仍拒绝。
  assert.throws(
    () =>
      validateProductionEnv({
        ...valid,
        APP_BASE_URL: "http://example.invalid",
        ALLOW_INSECURE_APP_BASE_URL: "true",
      }),
    /APP_BASE_URL/,
  );
  // 开关不能放行带凭据/路径的站点源。
  assert.throws(
    () =>
      validateProductionEnv({
        ...valid,
        APP_BASE_URL: "http://user:password@localhost:3311",
        ALLOW_INSECURE_APP_BASE_URL: "true",
      }),
    /APP_BASE_URL/,
  );
  // 开关不能绕过 HTTPS 生产规则以外的必需变量。
  assert.throws(
    () =>
      validateProductionEnv({
        ...valid,
        APP_BASE_URL: "http://localhost:3311",
        ALLOW_INSECURE_APP_BASE_URL: "true",
        RECRUITMENT_CYCLE: "configure-before-opening",
      }),
    /RECRUITMENT_CYCLE/,
  );
});

test("instrumentation 在 Node 生产配置缺失时退出，构建期与 Edge 跳过", async (t) => {
  const previous = { ...process.env };
  const logs: string[] = [];
  t.mock.method(console, "error", (line: string) => logs.push(line));
  t.mock.method(process, "exit", (code?: string | number | null): never => {
    assert.equal(code, 1);
    throw new Error("test-process-exit");
  });
  try {
    Object.assign(process.env, valid, { NEXT_RUNTIME: "nodejs" });
    delete process.env.NEXT_PHASE;
    delete process.env.APP_BASE_URL;
    await assert.rejects(register(), /test-process-exit/);
    assert.equal(JSON.parse(logs[0]).event, "startup_config_error");
    assert.match(JSON.parse(logs[0]).message, /APP_BASE_URL/);
    process.env.NEXT_PHASE = "phase-production-build";
    await assert.doesNotReject(register());
    delete process.env.NEXT_PHASE;
    process.env.NEXT_RUNTIME = "edge";
    await assert.doesNotReject(register());
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
  }
});
