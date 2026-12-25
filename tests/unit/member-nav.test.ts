import assert from "node:assert/strict";
import test from "node:test";

import { memberCopy, memberNav, memberTabs } from "../../src/config/member";

/**
 * 成员端侧栏配置契约。
 * - 侧栏按 3 组平铺 5 个入口（概览 / 维修 / 账户）；
 * - 编号延续公开 01–05 之后为 06–10，且全局唯一；
 * - 每条都有 shortLabel（窄屏标签栏短标）与 label；
 * - 入口位置变了，页面与接口不变，所有 href 必须仍然可达。
 */

test("侧栏按 3 组平铺 5 个入口（概览 / 维修 / 账户）", () => {
  assert.deepEqual(
    memberNav.map((group) => group.title),
    ["概览", "维修", "账户"],
  );
  assert.deepEqual(
    memberNav.flatMap((group) => group.items).map((item) => item.href),
    [
      "/member",
      "/member/repairs",
      "/member/repairs/new",
      "/member/repair-activities",
      "/member/profile",
    ],
  );
});

test("成员导航编号为 06–10，且全局唯一", () => {
  const items = memberNav.flatMap((group) => group.items);
  assert.deepEqual(
    items.map((item) => item.index),
    ["06", "07", "08", "09", "10"],
  );
  assert.equal(new Set(items.map((item) => item.index)).size, items.length, "成员端入口编号重复");
});

test("每条入口都有 shortLabel（窄屏标签栏用短标）", () => {
  for (const item of memberNav.flatMap((group) => group.items)) {
    assert.ok(item.shortLabel.length > 0, `${item.href} 缺 shortLabel`);
    assert.ok(item.label.length > 0, `${item.href} 缺 label`);
  }
});

test("窄屏底部标签栏无障碍名来自 memberCopy.shell.tabbarLabel", () => {
  assert.equal(memberCopy.shell.tabbarLabel, "成员快捷导航");
});

test("窄屏底部标签栏：活动与个人资料保留，排行榜从工作台进入", () => {
  assert.deepEqual(memberTabs, [
    { href: "/member", label: "工作台", icon: "home", exact: true },
    { href: "/member/repairs", label: "维修", icon: "fileText" },
    { href: "/member/repairs/new", label: "新增", icon: "plus", primary: true },
    { href: "/member/repair-activities", label: "活动", icon: "calendar" },
    { href: "/member/profile", label: "我的", icon: "user" },
  ]);
  assert.equal(
    memberNav.flatMap((group) => group.items).some((item) => item.href === "/member/rankings"),
    false,
  );
});
