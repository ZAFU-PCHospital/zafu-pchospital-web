import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";

import { PrismaClient } from "../../src/generated/prisma/client";
import { authService } from "../../src/features/auth/auth-service";
import { authenticateRequest } from "../../src/lib/auth/request";
import { disconnectDb, getDb } from "../../src/lib/db/client";
import { resetServerEnvForTests } from "../../src/lib/env";
import { digestSessionToken } from "../../src/lib/security/secrets";
import { integrationTestsEnabled } from "./db-guard";

const enabled = integrationTestsEnabled();
const dbTest = enabled ? test : test.skip;
const userId = randomUUID();
const profileId = randomUUID();
const sessionId = randomUUID();
const token = randomUUID();
const statements: string[] = [];
const originalMode = process.env.EMAIL_GATE_MODE;

before(async () => {
  if (!enabled) return;
  const url = new URL(process.env.DATABASE_URL!);
  // Query 事件统计实际 SQL，而非 Prisma 顶层方法调用次数。
  const db = new PrismaClient({
    adapter: new PrismaMariaDb({
      host: url.hostname,
      port: Number(url.port || 3306),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: url.pathname.slice(1),
      allowPublicKeyRetrieval: url.searchParams.get("allowPublicKeyRetrieval") === "true",
      timezone: "Z",
    }),
    log: [{ level: "query", emit: "event" }],
  });
  db.$on("query", (event) => statements.push(event.query));
  (globalThis as typeof globalThis & { __pcHospitalDb?: PrismaClient }).__pcHospitalDb = db;
  const now = new Date();
  await db.user.create({
    data: { id: userId, displayName: "I408 查询夹具", status: "ACTIVE", createdAt: now },
  });
  await db.passwordCredential.create({
    data: { userId, passwordHash: "unused-i408", mustChangePassword: false, createdAt: now },
  });
  await db.memberProfile.create({
    data: {
      id: profileId,
      userId,
      realName: "I408",
      status: "ACTIVE",
      joinedAt: now,
      createdAt: now,
    },
  });
  for (const code of ["ADMIN", "MEMBER"]) {
    const role = await db.role.findUniqueOrThrow({ where: { code } });
    await db.userRole.create({
      data: {
        id: randomUUID(),
        userId,
        roleId: role.id,
        sourceType: "ADMIN_CREATED",
        grantedAt: now,
        activeKey: `${userId}:${role.id}`,
      },
    });
  }
  await db.userIdentity.create({
    data: {
      id: randomUUID(),
      userId,
      type: "EMAIL",
      identifierNormalized: `${userId}@example.com`,
      verifiedAt: now,
      createdAt: now,
    },
  });
  await db.authSession.create({
    data: {
      id: sessionId,
      userId,
      tokenDigest: digestSessionToken(token),
      createdAt: now,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + 3_600_000),
      rememberMe: true,
    },
  });
});

after(async () => {
  if (!enabled) return;
  const db = getDb();
  await db.authSession.deleteMany({ where: { userId } });
  await db.userIdentity.deleteMany({ where: { userId } });
  await db.userRole.deleteMany({ where: { userId } });
  await db.memberProfile.deleteMany({ where: { userId } });
  await db.passwordCredential.deleteMany({ where: { userId } });
  await db.user.deleteMany({ where: { id: userId } });
  if (originalMode === undefined) delete process.env.EMAIL_GATE_MODE;
  else process.env.EMAIL_GATE_MODE = originalMode;
  resetServerEnvForTests();
  await disconnectDb();
});

function request() {
  return new Request("http://localhost/api/v1/me", {
    headers: { cookie: `pc_hospital_session=${token}` },
  });
}

dbTest("认证实际 SQL：邮箱关闭 2 条、开启 3 条，首次 touch 只额外写 1 条", async (t) => {
  for (const [mode, expected] of [
    ["off", 2],
    ["all", 3],
  ] as const) {
    process.env.EMAIL_GATE_MODE = mode;
    resetServerEnvForTests();
    statements.length = 0;
    const result = await authenticateRequest(request(), "i408-query");
    assert.equal(result.accountAccess.state, "READY");
    assert.equal(result.principal.rememberMe, true);
    assert.deepEqual([...result.principal.roles].sort(), ["ADMIN", "MEMBER"]);
    assert.equal(result.principal.memberProfileId, profileId);
    assert.equal(statements.length, expected);
    assert.ok(
      statements.every((sql) => !sql.includes("password_hash") && !sql.includes("real_name")),
    );
    t.diagnostic(`EMAIL_GATE_MODE=${mode}: ${statements.length} SQL`);
  }
  const db = getDb();
  const expiresAt = (await db.authSession.findUniqueOrThrow({ where: { id: sessionId } }))
    .expiresAt;
  await db.authSession.update({
    where: { id: sessionId },
    data: { lastSeenAt: new Date(Date.now() - 600_000) },
  });
  statements.length = 0;
  await authenticateRequest(request(), "i408-touch");
  assert.equal(statements.length, 4);
  assert.equal(statements.filter((sql) => /^\s*UPDATE/.test(sql)).length, 1);
  assert.equal(
    (await db.authSession.findUniqueOrThrow({ where: { id: sessionId } })).expiresAt.getTime(),
    expiresAt.getTime(),
  );
});

dbTest("同一令牌的角色撤销、改密、成员停用与会话撤销在下一次请求生效", async () => {
  const db = getDb();
  const admin = await db.role.findUniqueOrThrow({ where: { code: "ADMIN" } });
  await db.userRole.updateMany({
    where: { userId, roleId: admin.id },
    data: { revokedAt: new Date(), activeKey: null },
  });
  assert.deepEqual((await authService.authenticate(token)).roles, ["MEMBER"]);
  await db.passwordCredential.update({ where: { userId }, data: { mustChangePassword: true } });
  await assert.rejects(authenticateRequest(request(), "i408-password"), {
    code: "PASSWORD_CHANGE_REQUIRED",
  });
  await db.passwordCredential.update({ where: { userId }, data: { mustChangePassword: false } });
  await db.memberProfile.update({ where: { id: profileId }, data: { status: "REVOKED" } });
  await assert.rejects(authService.authenticate(token), { code: "MEMBER_PROFILE_INACTIVE" });
  await db.memberProfile.update({
    where: { id: profileId },
    data: { status: "ACTIVE", deletedAt: new Date() },
  });
  await assert.rejects(authService.authenticate(token), { code: "MEMBER_PROFILE_INACTIVE" });
  await db.memberProfile.update({ where: { id: profileId }, data: { deletedAt: null } });
  await db.user.update({ where: { id: userId }, data: { status: "DISABLED" } });
  await assert.rejects(authService.authenticate(token), { code: "ACCOUNT_DISABLED" });
  await db.user.update({ where: { id: userId }, data: { status: "ACTIVE" } });
  await db.authSession.update({ where: { id: sessionId }, data: { revokedAt: new Date() } });
  await assert.rejects(authService.authenticate(token), { code: "AUTH_SESSION_INVALID" });
});
