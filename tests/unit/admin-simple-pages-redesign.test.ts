import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { adminCopy } from "../../src/config/admin";

/**
 * 邀请码 / 故障分类 / 维修活动三页改版的接线契约：
 * 创建表单收进页头主按钮打开的 AdminModal，列表回到首屏并复用统一列表容器与计数文案。
 * 这些改动大多在组件结构上，源码断言能挡住 copy 键丢失、表单又回到卡片里或错误不进弹层。
 */

const sources = {
  inviteCodes: readFileSync("src/components/admin/InviteCodeAdminPanel.tsx", "utf8"),
  categories: readFileSync("src/components/admin/CategoryAdminPanel.tsx", "utf8"),
  repairActivities: readFileSync("src/components/admin/RepairActivityAdminPanel.tsx", "utf8"),
} as const;

for (const [name, source] of Object.entries(sources)) {
  test(`${name}：页头 lead + 主操作按钮，列表使用统一容器与自定义计数`, () => {
    assert.match(source, /className="admin-workspace__content admin-simple-page"/);
    assert.match(source, /className="admin-workspace__lead">\{copy\.lead\}/);
    assert.match(source, /className="admin-workspace__actions"/);
    assert.match(source, /<AdminModal/);
    assert.match(source, /onSubmit=\{create\}/);
    assert.match(source, /countLabel=\{copy\.count\}/);
    assert.match(source, /countShortLabel=\{copy\.countShort\}/);
    assert.doesNotMatch(
      source,
      /<Card className="admin-panel">\s*<form/,
      "创建表单不应再作为首屏卡片内联渲染",
    );
    assert.match(source, /setCreateProblem\(/, "创建失败应留在弹层内展示");
    assert.match(source, /setCreateOpen\(false\)/, "创建成功应关闭弹层");
  });
}

test("邀请码：成功后的完整邀请码保留在列表上方的内联结果面板", () => {
  const source = sources.inviteCodes;
  assert.match(source, /setPlainCode\(result\.data\.plainCode\)/);
  assert.match(source, /admin-code-panel__code/);
  assert.match(source, /copy\.create\.plainCodeNote/);
  assert.match(source, /admin-form__grid--invite/);
});

test("维修活动：创建弹层保留结束时间联动 refs 的打开/关闭/成功重置", () => {
  const source = sources.repairActivities;
  assert.match(source, /function openCreate\(\)[\s\S]*?createEndsAtTouchedRef\.current = false;/);
  assert.match(source, /function closeCreate\(\)[\s\S]*?createEndsAtTouchedRef\.current = false;/);
  assert.match(source, /fillSuggestedEnd\([\s\S]*?createEndsAtRef[\s\S]*?createEndsAtTouchedRef/);
  assert.match(source, /admin-form__grid--activity/);
  assert.match(source, /copy\.create\.basicGroup/);
  assert.match(source, /copy\.create\.timeGroup/);
});

test("三页配置具备 lead、完整/短计数与弹层分组文案", () => {
  const { inviteCodes, categories, repairActivities } = adminCopy;
  for (const [name, copy] of Object.entries({ inviteCodes, categories, repairActivities })) {
    assert.ok(copy.lead.length > 0, `${name} 缺少 lead`);
    assert.ok(copy.count.includes("{count}"), `${name}.count 缺少计数占位`);
    assert.ok(copy.countShort.includes("{count}"), `${name}.countShort 缺少计数占位`);
  }
  assert.ok(inviteCodes.create.subtitle.length > 0);
  assert.ok(inviteCodes.create.timeGroup.length > 0);
  assert.ok(inviteCodes.create.bindingGroup.length > 0);
  assert.ok(categories.lead.includes("只能停用"));
  assert.ok(categories.lead.includes("调整顺序"));
  assert.equal("usageNote" in categories, false, "原表格上方说明已并入 lead，配置不再保留死字段");
  assert.equal("orderNote" in categories, false);
  assert.ok(repairActivities.create.subtitle.length > 0);
  assert.ok(repairActivities.create.basicGroup.length > 0);
  assert.ok(repairActivities.create.timeGroup.length > 0);
});
