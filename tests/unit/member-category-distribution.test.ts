import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { memberCopy } from "../../src/config/member";
import type { CategoryDistributionItem } from "../../src/types/contracts";

(globalThis as unknown as { React: typeof React }).React = React;

let cached: typeof import("../../src/components/analytics/MemberCategoryDistribution") | null =
  null;

async function load() {
  if (!cached) {
    cached = await import("../../src/components/analytics/MemberCategoryDistribution");
  }
  return cached;
}

const SAMPLE_ITEMS: CategoryDistributionItem[] = [
  {
    categoryId: "history",
    categoryName: "历史导入",
    approvedCount: 31,
    durationMinutes: 18 * 60 + 15,
  },
  {
    categoryId: "hardware-upgrade",
    categoryName: "硬件更换/加装",
    approvedCount: 4,
    durationMinutes: 15 * 60 + 30,
  },
  { categoryId: "cleaning", categoryName: "散热/清灰", approvedCount: 1, durationMinutes: 40 },
  { categoryId: "software", categoryName: "软件问题", approvedCount: 1, durationMinutes: 30 },
  { categoryId: "system", categoryName: "系统问题", approvedCount: 1, durationMinutes: 30 },
  {
    categoryId: "hardware-failure",
    categoryName: "硬件故障",
    approvedCount: 1,
    durationMinutes: 15,
  },
];

async function render(items: CategoryDistributionItem[]): Promise<string> {
  const mod = await load();
  return renderToStaticMarkup(createElement(mod.MemberCategoryDistribution, { items }));
}

function countOccurrences(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

test("空数据返回真实空态，不渲染空图表", async () => {
  const html = await render([]);
  assert.ok(html.includes(memberCopy.profile.distributionEmpty));
  assert.equal(html.includes("analytics-donut"), false);
  assert.equal(html.includes("analytics-legend"), false);
});

test("SVG 环形图按数量生成 6 个扇区并依次使用 --chart-* 分类色", async () => {
  const copy = memberCopy.profile;
  const html = await render(SAMPLE_ITEMS);

  assert.ok(html.includes('class="analytics-donut" role="img"'));
  assert.ok(
    html.includes(
      `aria-label="${copy.distributionAriaLabel}，合计 39 ${copy.distributionUnitCount}，35 小时 40 分钟"`,
    ),
  );
  assert.ok(html.includes('viewBox="0 0 240 240"'));
  assert.equal(countOccurrences(html, 'class="analytics-slice"'), SAMPLE_ITEMS.length);
  for (let index = 1; index <= SAMPLE_ITEMS.length; index += 1) {
    assert.ok(
      html.includes(`fill:var(--chart-${index})`),
      `第 ${index} 个扇区应使用 --chart-${index}`,
    );
  }
  assert.ok(html.includes(copy.distributionTotalLabel));
  assert.ok(html.includes(copy.distributionHint));
});

test("图例按钮带完整文字数据、占位条与初始未固定状态", async () => {
  const copy = memberCopy.profile;
  const html = await render(SAMPLE_ITEMS);

  assert.equal(countOccurrences(html, 'class="analytics-legend__item"'), SAMPLE_ITEMS.length);
  assert.equal(countOccurrences(html, 'aria-pressed="false"'), SAMPLE_ITEMS.length);
  assert.ok(html.includes('aria-label="历史导入，31 次，占比 79.5%，时长 18 小时 15 分钟"'));
  assert.ok(html.includes('aria-label="硬件更换/加装，4 次，占比 10.3%，时长 15 小时 30 分钟"'));
  assert.ok(html.includes('aria-label="软件问题，1 次，占比 2.6%，时长 30 分钟"'));
  assert.ok(html.includes("inline-size:79.5%;background:var(--chart-1)"));
  assert.ok(html.includes(copy.distributionHint));
});

test("可展开明细表保留完整条目与合计行", async () => {
  const copy = memberCopy.profile;
  const html = await render(SAMPLE_ITEMS);

  assert.ok(html.includes('<details class="analytics-details">'));
  assert.ok(html.includes(`<summary>${copy.distributionDetails}</summary>`));
  assert.equal(countOccurrences(html, '<th scope="row">'), SAMPLE_ITEMS.length + 1);
  assert.ok(html.includes("79.5%"));
  assert.ok(html.includes("10.3%"));
  assert.ok(html.includes("35 小时 40 分钟"));
  assert.ok(html.includes("<tfoot>"));
  assert.ok(html.includes("100%"));
});

test("单一分类渲染整环，不生成退化的零度扇区", async () => {
  const html = await render([
    { categoryId: "only", categoryName: "唯一分类", approvedCount: 48, durationMinutes: 120 },
  ]);
  assert.equal(countOccurrences(html, 'class="analytics-slice"'), 1);
  assert.ok(html.includes('<circle class="analytics-slice"'));
  assert.ok(html.includes("stroke:var(--chart-1)"));
  assert.ok(html.includes("100%"));
  assert.ok(html.includes("合计 48 次，2 小时"));
});

test("多分类极端偏斜时仍按扇区绘制，不会误画成整环", async () => {
  const html = await render([
    { categoryId: "big", categoryName: "大分类", approvedCount: 10000, durationMinutes: 1000 },
    { categoryId: "small", categoryName: "小分类", approvedCount: 1, durationMinutes: 5 },
  ]);
  assert.equal(countOccurrences(html, 'class="analytics-slice"'), 2);
  assert.equal(countOccurrences(html, '<circle class="analytics-slice"'), 0);
  assert.ok(html.includes("fill:var(--chart-1)"));
  assert.ok(html.includes("fill:var(--chart-2)"));
});

test("超过 8 个分类时色板循环，未分类条目正常展示", async () => {
  const items: CategoryDistributionItem[] = Array.from({ length: 9 }, (_, index) => ({
    categoryId: index === 0 ? null : `c-${index}`,
    categoryName: index === 0 ? "未分类" : `分类 ${index + 1}`,
    approvedCount: 1,
    durationMinutes: 10,
  }));
  const html = await render(items);
  assert.equal(countOccurrences(html, 'class="analytics-slice"'), 9);
  assert.equal(countOccurrences(html, "fill:var(--chart-1)"), 2);
  assert.equal(countOccurrences(html, "fill:var(--chart-8)"), 1);
  assert.ok(html.includes("未分类，1 次，占比 11.1%"));
});

test("globals.css 双主题声明 8 个图表分类色，并注册主题过渡", () => {
  const css = readFileSync("src/app/globals.css", "utf8");
  const rootStart = css.indexOf("\n:root {");
  const darkStart = css.indexOf('\nhtml[data-theme="black-yellow"] {');
  assert.ok(rootStart > -1 && darkStart > rootStart, "找不到双主题块");
  const darkEnd = css.indexOf("\n}", darkStart);
  const lightBlock = css.slice(rootStart, darkStart);
  const darkBlock = css.slice(darkStart, darkEnd);
  for (let index = 1; index <= 8; index += 1) {
    assert.ok(lightBlock.includes(`--chart-${index}:`), `正常主题缺少 --chart-${index}`);
    assert.ok(darkBlock.includes(`--chart-${index}:`), `深色主题缺少 --chart-${index}`);
    assert.ok(css.includes(`@property --chart-${index} {`), `--chart-${index} 缺少 @property 注册`);
    assert.ok(
      css.includes(`--chart-${index} var(--d-theme) var(--ease-quart),`),
      `--chart-${index} 应参与 html 主题过渡`,
    );
  }
});
