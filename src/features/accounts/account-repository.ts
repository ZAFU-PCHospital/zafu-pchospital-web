import { randomUUID } from "node:crypto";

import type { Prisma } from "@/generated/prisma/client";
import { AppError } from "@/lib/api/errors";
import {
  CLASS_NAME_LENGTH_MESSAGE,
  CLASS_NAME_MAX_LENGTH,
  STUDENT_ID_LENGTH_MESSAGE,
  STUDENT_ID_MAX_LENGTH,
  trimRequiredTextField,
} from "@/lib/security/normalization";
import { hashGeneratedPassword, hashPassword } from "@/lib/security/secrets";
import type { MemberDepartment, ProvisionSourceType } from "@/types/contracts";

type IdentityInput = { qq: string; phone: string };

export async function resolveOrCreateUser(
  tx: Prisma.TransactionClient,
  identity: IdentityInput,
  displayName: string,
): Promise<string> {
  const matches = await tx.userIdentity.findMany({
    where: {
      OR: [
        { type: "QQ", identifierNormalized: identity.qq },
        { type: "PHONE", identifierNormalized: identity.phone },
      ],
    },
    select: { userId: true, type: true, identifierNormalized: true, deletedAt: true },
  });
  const userIds = [...new Set(matches.map((match) => match.userId))];
  if (userIds.length > 1 || matches.some((match) => match.deletedAt !== null)) {
    throw new AppError("ACCOUNT_IDENTITY_CONFLICT", "账号身份信息存在冲突，需要管理员处理");
  }

  const now = new Date();
  const userId = userIds[0] ?? randomUUID();
  if (userIds.length === 0) {
    await tx.user.create({
      data: { id: userId, status: "ACTIVE", displayName, createdAt: now, updatedAt: now },
    });
  } else {
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt || user.status !== "ACTIVE") {
      throw new AppError("ACCOUNT_IDENTITY_CONFLICT", "账号身份信息存在冲突，需要管理员处理");
    }
  }

  const userIdentities =
    userIds.length === 0
      ? []
      : await tx.userIdentity.findMany({
          where: { userId, type: { in: ["QQ", "PHONE"] }, deletedAt: null },
          select: { type: true, identifierNormalized: true },
        });

  const requested = [
    { type: "QQ", value: identity.qq },
    { type: "PHONE", value: identity.phone },
  ] as const;
  for (const item of requested) {
    const existing = userIdentities.find((match) => match.type === item.type);
    if (existing && existing.identifierNormalized !== item.value) {
      throw new AppError("ACCOUNT_IDENTITY_CONFLICT", "账号身份信息存在冲突，需要管理员处理");
    }
    if (!existing) {
      await tx.userIdentity.create({
        data: {
          id: randomUUID(),
          userId,
          type: item.type,
          identifierNormalized: item.value,
          createdAt: now,
          updatedAt: now,
        },
      });
    }
  }
  return userId;
}

export async function ensureMemberProfile(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    realName: string;
    studentId?: string;
    className?: string;
    department?: MemberDepartment;
  },
): Promise<string> {
  const existing = await tx.memberProfile.findUnique({ where: { userId: input.userId } });
  const now = new Date();
  // 统一 trim 且只接受有效值：空串 / 超长在复用时忽略（保持原值），新建时由下方必填校验拒绝。
  const studentId =
    input.studentId === undefined
      ? undefined
      : (trimRequiredTextField(input.studentId, STUDENT_ID_MAX_LENGTH) ?? undefined);
  const className =
    input.className === undefined
      ? undefined
      : (trimRequiredTextField(input.className, CLASS_NAME_MAX_LENGTH) ?? undefined);
  if (existing) {
    // 复用已有档案（历史空白成员 / 历史空值报名）：只写有效值，未提供的字段保持原样。
    await tx.memberProfile.update({
      where: { id: existing.id },
      data: {
        realName: input.realName,
        studentId,
        className,
        department: input.department,
        // 部门变更使旧的管理端编辑草稿失效；未提供部门时保留既有归属。
        version:
          input.department && input.department !== existing.department
            ? { increment: 1 }
            : undefined,
        status: "ACTIVE",
        deletedAt: null,
      },
    });
    return existing.id;
  }
  // 新建成员档案必须带学号与班级：历史空白只能留在既有档案上，不能扩散到新账号。
  if (studentId === undefined || className === undefined) {
    const fieldErrors: Record<string, string[]> = {};
    if (studentId === undefined) fieldErrors.studentId = [STUDENT_ID_LENGTH_MESSAGE];
    if (className === undefined) fieldErrors.className = [CLASS_NAME_LENGTH_MESSAGE];
    throw new AppError("VALIDATION_FAILED", "新建成员档案必须填写学号与班级", { fieldErrors });
  }
  const id = randomUUID();
  await tx.memberProfile.create({
    data: {
      id,
      userId: input.userId,
      realName: input.realName,
      studentId,
      className,
      department: input.department,
      status: "ACTIVE",
      joinedAt: now,
      createdAt: now,
      updatedAt: now,
    },
  });
  return id;
}

export async function grantMemberRole(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    sourceType: ProvisionSourceType;
    sourceId: string;
    grantedBy?: string;
  },
): Promise<void> {
  const role = await tx.role.findUnique({ where: { code: "MEMBER" } });
  if (!role) throw new AppError("ACCOUNT_PROVISION_FAILED", "基础角色尚未初始化");
  const activeKey = `${input.userId}:${role.id}`;
  await tx.userRole.upsert({
    where: { activeKey },
    update: {},
    create: {
      id: randomUUID(),
      userId: input.userId,
      roleId: role.id,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      grantedBy: input.grantedBy,
      grantedAt: new Date(),
      activeKey,
    },
  });
}

export async function setInitialPassword(
  tx: Prisma.TransactionClient,
  userId: string,
  plainPassword: string,
): Promise<boolean> {
  const existing = await tx.passwordCredential.findUnique({ where: { userId } });
  if (existing) return false;
  const now = new Date();
  // 初始口令由发放规则生成（QQ 后 6 位，见 `initialPasswordFromQq`），走 hashGeneratedPassword：
  // 5 位老 QQ 号生成的口令只有 5 位，套表单策略会抛错、账号发不出去。
  const passwordHash = await hashGeneratedPassword(plainPassword);
  await tx.passwordCredential.create({
    data: {
      userId,
      passwordHash,
      mustChangePassword: true,
      createdAt: now,
      updatedAt: now,
    },
  });
  return true;
}

export async function setRegistrationPassword(
  tx: Prisma.TransactionClient,
  userId: string,
  plainPassword: string,
): Promise<void> {
  const existing = await tx.passwordCredential.findUnique({ where: { userId } });
  if (existing) {
    throw new AppError("ACCOUNT_IDENTITY_CONFLICT", "该身份已存在账号凭据，需要管理员处理");
  }
  const now = new Date();
  await tx.passwordCredential.create({
    data: {
      userId,
      passwordHash: await hashPassword(plainPassword),
      mustChangePassword: false,
      passwordChangedAt: now,
      createdAt: now,
      updatedAt: now,
    },
  });
}
