import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  isIfNoneMatchHit,
  repairPhotoContentCacheControl,
  repairPhotoContentEtag,
  repairPhotoContentHeaders,
  repairPhotoVariantStorageKeys,
} from "../../src/features/repairs/repair-photo-content";
import { createRepairPhotoService } from "../../src/features/repairs/repair-photo-service";
import type { RepairPhotoStorage } from "../../src/features/repairs/repair-photo-storage";
import { AppError } from "../../src/lib/api/errors";
import { permissionsForRoles } from "../../src/lib/auth/permissions";
import type { AuthorizedActor } from "../../src/types/contracts";

const OWNER_ID = "10000000-0000-4000-8000-000000000001";
const DIGEST = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
const DISPLAY_KEY = "repairs/aa/display.webp";
const THUMB_KEY = "repairs/aa/thumb.webp";

const owner: AuthorizedActor = {
  actorType: "USER",
  userId: OWNER_ID,
  userStatus: "ACTIVE",
  permissions: permissionsForRoles(["MEMBER"]),
  requestId: "req_photo_content",
};
const other: AuthorizedActor = { ...owner, userId: "other-user" };

// getDb() 在非 production 下复用 globalThis 上的客户端，测试用假实现替代，避免连真实数据库。
const globalDb = globalThis as typeof globalThis & { __pcHospitalDb?: unknown };
const previousDb = globalDb.__pcHospitalDb;
after(() => {
  if (previousDb === undefined) delete globalDb.__pcHospitalDb;
  else globalDb.__pcHospitalDb = previousDb;
});

function photoRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "photo-1",
    deletedAt: null,
    storageKey: DISPLAY_KEY,
    thumbnailKey: THUMB_KEY,
    sizeBytes: 4,
    mimeType: "image/webp",
    sha256Digest: DIGEST,
    record: { deletedAt: null, status: "APPROVED", memberProfile: { userId: OWNER_ID } },
    ...overrides,
  };
}

function fakeDb(row: ReturnType<typeof photoRow>) {
  globalDb.__pcHospitalDb = {
    repairPhoto: { findFirst: async () => row },
  };
}

function fakeStorage(files: Record<string, Uint8Array>) {
  const opened: string[] = [];
  const storage: RepairPhotoStorage & { opened: string[] } = {
    opened,
    async put() {
      throw new Error("put is not used in content tests");
    },
    async open(key) {
      opened.push(key);
      const bytes = files[key];
      if (!bytes) throw Object.assign(new Error(`ENOENT: ${key}`), { code: "ENOENT" });
      return bytes;
    },
    async delete() {},
  };
  return storage;
}

test("ETag 只由摘要、变体与文件键决定：稳定、可区分变体与文件", () => {
  const display = repairPhotoContentEtag({
    sha256Digest: DIGEST,
    variant: "display",
    storageKey: DISPLAY_KEY,
  });
  assert.equal(
    display,
    repairPhotoContentEtag({ sha256Digest: DIGEST, variant: "display", storageKey: DISPLAY_KEY }),
  );
  assert.match(display, /^"[0-9a-f]{64}"$/);
  assert.notEqual(
    display,
    repairPhotoContentEtag({ sha256Digest: DIGEST, variant: "thumb", storageKey: DISPLAY_KEY }),
  );
  assert.notEqual(
    display,
    repairPhotoContentEtag({ sha256Digest: DIGEST, variant: "display", storageKey: THUMB_KEY }),
  );
  assert.notEqual(
    display,
    repairPhotoContentEtag({
      sha256Digest: new Uint8Array([0x00, 0x01]),
      variant: "display",
      storageKey: DISPLAY_KEY,
    }),
  );
});

test("缓存头：display max-age=300、thumb max-age=3600，保留 private 与 nosniff", () => {
  assert.deepEqual(repairPhotoContentCacheControl, {
    display: "private, max-age=300",
    thumb: "private, max-age=3600",
  });
  for (const [variant, cacheControl] of Object.entries(repairPhotoContentCacheControl)) {
    const headers = repairPhotoContentHeaders(variant as "display" | "thumb", '"etag-value"');
    assert.equal(headers.ETag, '"etag-value"');
    assert.equal(headers["Cache-Control"], cacheControl);
    assert.match(headers["Cache-Control"]!, /^private, /);
    assert.equal(headers["X-Content-Type-Options"], "nosniff");
  }
});

test("If-None-Match 命中：精确值、逗号列表、弱校验与 *；不匹配时不误命中", () => {
  const etag = '"abc123"';
  assert.equal(isIfNoneMatchHit(etag, etag), true);
  assert.equal(isIfNoneMatchHit(`"x", ${etag}`, etag), true);
  assert.equal(isIfNoneMatchHit(`  ${etag}  `, etag), true);
  assert.equal(isIfNoneMatchHit(`W/${etag}`, etag), true);
  assert.equal(isIfNoneMatchHit("*", etag), true);
  assert.equal(isIfNoneMatchHit(null, etag), false);
  assert.equal(isIfNoneMatchHit("", etag), false);
  assert.equal(isIfNoneMatchHit('"different"', etag), false);
});

test("变体候选键：display 只读展示图，thumb 优先缩略图并回退展示图", () => {
  assert.deepEqual(
    repairPhotoVariantStorageKeys({ storageKey: DISPLAY_KEY, thumbnailKey: THUMB_KEY }, "display"),
    [DISPLAY_KEY],
  );
  assert.deepEqual(
    repairPhotoVariantStorageKeys({ storageKey: DISPLAY_KEY, thumbnailKey: THUMB_KEY }, "thumb"),
    [THUMB_KEY, DISPLAY_KEY],
  );
  // 历史照片没有 thumbnailKey：两个变体都回退到原图。
  assert.deepEqual(
    repairPhotoVariantStorageKeys({ storageKey: DISPLAY_KEY, thumbnailKey: null }, "thumb"),
    [DISPLAY_KEY],
  );
});

test("describe 只读元数据算 ETag，不读文件；read 才打开文件且 ETag 一致", async () => {
  const storage = fakeStorage({ [DISPLAY_KEY]: new Uint8Array([1, 2, 3, 4]) });
  const service = createRepairPhotoService(storage);
  fakeDb(photoRow());
  const descriptor = await service.describe("photo-1", owner, "display");
  assert.deepEqual(storage.opened, []);
  assert.equal(
    descriptor.etag,
    repairPhotoContentEtag({ sha256Digest: DIGEST, variant: "display", storageKey: DISPLAY_KEY }),
  );
  const opened = await service.read(descriptor, owner);
  assert.deepEqual(storage.opened, [DISPLAY_KEY]);
  assert.equal(opened.etag, descriptor.etag);
  assert.equal(opened.mimeType, "image/webp");
  assert.deepEqual([...opened.bytes], [1, 2, 3, 4]);
});

test("describe 不调用 storage.open：304 命中路径不读整文件", async () => {
  const storage = fakeStorage({
    [THUMB_KEY]: new Uint8Array([9, 9]),
    [DISPLAY_KEY]: new Uint8Array([8]),
  });
  const service = createRepairPhotoService(storage);
  fakeDb(photoRow());
  const descriptor = await service.describe("photo-1", owner, "thumb");
  assert.deepEqual(storage.opened, []);
  assert.equal(
    descriptor.etag,
    repairPhotoContentEtag({ sha256Digest: DIGEST, variant: "thumb", storageKey: THUMB_KEY }),
  );
  await service.read(descriptor, owner);
  assert.deepEqual(storage.opened, [THUMB_KEY]);
});

test("缩略图文件缺失时 read 回退展示图，并用实际文件重算 ETag", async () => {
  const storage = fakeStorage({ [DISPLAY_KEY]: new Uint8Array([4, 3, 2, 1]) });
  const service = createRepairPhotoService(storage);
  fakeDb(photoRow());
  const descriptor = await service.describe("photo-1", owner, "thumb");
  const opened = await service.read(descriptor, owner);
  assert.deepEqual(storage.opened, [THUMB_KEY, DISPLAY_KEY]);
  assert.equal(
    opened.etag,
    repairPhotoContentEtag({ sha256Digest: DIGEST, variant: "thumb", storageKey: DISPLAY_KEY }),
  );
  assert.equal(opened.mimeType, "image/webp");
});

test("describe 仍保留权限校验：无读取权限的用户得到 REPAIR_NOT_FOUND", async () => {
  const service = createRepairPhotoService(fakeStorage({}));
  fakeDb(
    photoRow({
      record: { deletedAt: null, status: "PENDING", memberProfile: { userId: OWNER_ID } },
    }),
  );
  await assert.rejects(
    () => service.describe("photo-1", other, "display"),
    (error: unknown) => error instanceof AppError && error.code === "REPAIR_NOT_FOUND",
  );
});
