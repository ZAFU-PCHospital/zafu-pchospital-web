import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/**
 * 成员工作台与个人资料页改版的接线契约。
 *
 * UI 细节由浏览器回归覆盖，这里锁住容易在后续调整中被悄悄改坏的结构：
 * 图表位置、资料页去重、骨架顺序与触控高度。
 */

const dashboardSource = readFileSync("src/components/member/MemberDashboard.tsx", "utf8");
const profileSource = readFileSync("src/components/member/MemberProfileView.tsx", "utf8");
const rankingServiceSource = readFileSync("src/features/analytics/ranking-service.ts", "utf8");
const publicHomeServiceSource = readFileSync(
  "src/features/analytics/public-home-service.ts",
  "utf8",
);
const css = readFileSync("src/app/globals.css", "utf8");

test("图表只挂在成员工作台，个人资料页不重复统计与记录", () => {
  assert.ok(dashboardSource.includes("<MemberAnalytics />"));
  assert.equal(profileSource.includes("MemberAnalytics"), false);
  assert.equal(profileSource.includes("MemberMetrics"), false);
  assert.equal(profileSource.includes("MemberRecentRepairs"), false);
});

test("工作台骨架按就绪结构排序，指标条位于双栏之前", () => {
  const skeleton = dashboardSource.slice(dashboardSource.indexOf("function DashboardSkeleton"));
  assert.ok(skeleton.includes("wd-skeleton__bar--todo"));
  assert.ok(skeleton.includes("wd-skeleton__bar--quick"));
  assert.ok(skeleton.includes("wd-skeleton__bar--metrics"));
  assert.ok(skeleton.includes("wd-skeleton__bar--recent"));
  assert.ok(
    skeleton.indexOf("wd-skeleton__bar--metrics") < skeleton.indexOf("wd-skeleton__layout"),
  );
});

test("工作台双栏启用 1200px 断点并支持两侧等高", () => {
  const layoutRule = css.slice(
    css.indexOf("/* 双栏要等 1200px 才启用"),
    css.indexOf(".wd-panel,", css.indexOf("/* 双栏要等 1200px 才启用")),
  );
  assert.ok(layoutRule.includes("align-items: stretch"));
  assert.ok(layoutRule.includes(".wd-layout__main,"));
  assert.ok(layoutRule.includes(".wd-layout__aside"));
  assert.ok(layoutRule.includes("grid-template-rows: minmax(0, 1fr)"));
});

test("工作台统计图表保持单列全宽，骨架不再分两列", () => {
  const skeletonCss = css.slice(
    css.indexOf("/* 加载骨架：工作台 */"),
    css.indexOf("/* ------------------------------------------------------------ 个人资料 */"),
  );
  assert.equal(skeletonCss.includes("grid-template-columns: repeat(2"), false);
  const gridCss = css.slice(
    css.indexOf(".member-analytics-grid {"),
    css.indexOf("}", css.indexOf(".member-analytics-grid {")),
  );
  assert.equal(gridCss.includes("grid-template-columns"), false);
});

test("触控设备为工作台与资料页按钮保留 46px 点击高度", () => {
  const coarseBlocks = css.split("@media (pointer: coarse)").slice(1);
  assert.ok(coarseBlocks.length > 0, "缺少 pointer: coarse 触控规则");
  for (const selector of [
    ".wd-head__actions .btn",
    ".member-profile-head__actions .btn",
    ".member-profile-card--basic .member-section__action .btn",
    ".wd-quick-strip__links a",
  ]) {
    assert.ok(
      coarseBlocks.some((block) => block.includes(selector)),
      `触控规则缺少 ${selector}`,
    );
  }
  assert.ok(coarseBlocks.some((block) => block.includes("min-height: 46px")));
  assert.ok(coarseBlocks.some((block) => block.includes("min-block-size: 46px")));
});

test("成员工作台排行预览使用独立的条数上限，不影响公开首页", () => {
  assert.ok(rankingServiceSource.includes("MEMBER_RANKING_PREVIEW_LIMIT"));
  assert.ok(rankingServiceSource.includes("pageSize: MEMBER_RANKING_PREVIEW_LIMIT"));
  assert.ok(publicHomeServiceSource.includes("RANKING_PREVIEW_LIMIT"));
  assert.equal(publicHomeServiceSource.includes("MEMBER_RANKING_PREVIEW_LIMIT"), false);
});
