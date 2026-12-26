"use client";

import { useEffect, useState } from "react";

import { formatDurationMinutes, memberCopy } from "@/config/member";
import type { CategoryDistributionItem } from "@/types/contracts";

/**
 * 故障分类分布（SVG 环形图 + 可交互图例 + 可展开明细表）。
 *
 * 不引入图表库：用原生 SVG 绘制扇区，颜色来自站点图表分类色 token
 * （--chart-1…--chart-8），不使用仅靠颜色表意的图形；分类名、次数、时长、
 * 占比同时由图例按钮与明细表给出，图例支持悬停 / 聚焦 / 点击固定。
 *
 * 无分类的历史记录由服务端归入「未分类」桶（`categoryId === null`），
 * 这里只负责原样展示，不做二次归类。
 */

const CHART_SIZE = 240;
const CENTER = CHART_SIZE / 2;
const OUTER_RADIUS = 104;
const INNER_RADIUS = 73;
const ACTIVE_OFFSET = 4;

const CHART_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
  "var(--chart-7)",
  "var(--chart-8)",
] as const;

function formatPercent(count: number, total: number): string {
  if (total <= 0) return "0%";
  const value = (count / total) * 100;
  return `${value.toFixed(1).replace(/\.0$/, "")}%`;
}

function polar(radius: number, angle: number) {
  return [CENTER + Math.cos(angle) * radius, CENTER + Math.sin(angle) * radius] as const;
}

function annularSectorPath(
  startAngle: number,
  endAngle: number,
  outerRadius: number,
  innerRadius: number,
): string {
  const [ox1, oy1] = polar(outerRadius, startAngle);
  const [ox2, oy2] = polar(outerRadius, endAngle);
  const [ix2, iy2] = polar(innerRadius, endAngle);
  const [ix1, iy1] = polar(innerRadius, startAngle);
  const largeArc = endAngle - startAngle > Math.PI ? 1 : 0;
  return [
    `M${ox1.toFixed(2)} ${oy1.toFixed(2)}`,
    `A${outerRadius} ${outerRadius} 0 ${largeArc} 1 ${ox2.toFixed(2)} ${oy2.toFixed(2)}`,
    `L${ix2.toFixed(2)} ${iy2.toFixed(2)}`,
    `A${innerRadius} ${innerRadius} 0 ${largeArc} 0 ${ix1.toFixed(2)} ${iy1.toFixed(2)}`,
    "Z",
  ].join(" ");
}

type Slice = {
  key: string;
  item: CategoryDistributionItem;
  color: string;
  midAngle: number;
  percent: string;
  path: string | null;
};

function itemKey(item: CategoryDistributionItem): string {
  return item.categoryId ?? "uncategorized";
}

export function MemberCategoryDistribution({
  items,
}: {
  items: readonly CategoryDistributionItem[];
}) {
  const copy = memberCopy.profile;
  const [pinnedKey, setPinnedKey] = useState<string | null>(null);
  const [hoverKey, setHoverKey] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setPinnedKey(null);
      setHoverKey(null);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const totalCount = items.reduce((sum, item) => sum + item.approvedCount, 0);
  const totalDuration = items.reduce((sum, item) => sum + item.durationMinutes, 0);

  if (items.length === 0 || totalCount <= 0) {
    return <p className="member-section__note">{copy.distributionEmpty}</p>;
  }

  const slices: Slice[] = [];
  let cursor = -Math.PI / 2;
  items.forEach((item, index) => {
    const span = (item.approvedCount / totalCount) * Math.PI * 2;
    const start = cursor;
    const end = cursor + span;
    cursor = end;
    const inset = items.length > 1 ? Math.min(0.045, span * 0.24) : 0;
    slices.push({
      key: itemKey(item),
      item,
      color: CHART_COLORS[index % CHART_COLORS.length]!,
      midAngle: start + span / 2,
      percent: formatPercent(item.approvedCount, totalCount),
      path:
        items.length === 1
          ? null
          : annularSectorPath(start + inset / 2, end - inset / 2, OUTER_RADIUS, INNER_RADIUS),
    });
  });

  const activeSlice =
    (hoverKey !== null ? slices.find((slice) => slice.key === hoverKey) : undefined) ??
    (pinnedKey !== null ? slices.find((slice) => slice.key === pinnedKey) : undefined);
  const activeItem = activeSlice?.item;

  const togglePinned = (key: string) => {
    setPinnedKey((current) => (current === key ? null : key));
  };

  const chartLabel = `${copy.distributionAriaLabel}，合计 ${totalCount} ${copy.distributionUnitCount}，${formatDurationMinutes(totalDuration)}`;

  return (
    <div className="analytics-block">
      <div className="analytics-category">
        <div className="analytics-category__chart">
          <div
            className="analytics-donut"
            role="img"
            aria-label={chartLabel}
            onPointerLeave={() => setHoverKey(null)}
          >
            <svg
              className="analytics-donut__svg"
              viewBox={`0 0 ${CHART_SIZE} ${CHART_SIZE}`}
              aria-hidden="true"
            >
              {slices.map((slice) => {
                const isActive = activeSlice?.key === slice.key;
                const hasActive = activeSlice !== undefined;
                const shift = isActive && slices.length > 1 ? ACTIVE_OFFSET : 0;
                const transform = `translate(${(Math.cos(slice.midAngle) * shift).toFixed(2)}px, ${(Math.sin(slice.midAngle) * shift).toFixed(2)}px)`;
                const className = `analytics-slice${isActive ? " is-active" : ""}${
                  hasActive && !isActive ? " is-dimmed" : ""
                }`;
                const handleEnter = () => setHoverKey(slice.key);
                const handleSelect = () => togglePinned(slice.key);

                if (slice.path === null) {
                  return (
                    <circle
                      key={slice.key}
                      className={className}
                      cx={CENTER}
                      cy={CENTER}
                      r={(OUTER_RADIUS + INNER_RADIUS) / 2}
                      fill="none"
                      strokeWidth={OUTER_RADIUS - INNER_RADIUS}
                      style={{ stroke: slice.color }}
                      onPointerEnter={handleEnter}
                      onClick={handleSelect}
                    />
                  );
                }
                return (
                  <path
                    key={slice.key}
                    className={className}
                    d={slice.path}
                    style={{ fill: slice.color, transform }}
                    onPointerEnter={handleEnter}
                    onClick={handleSelect}
                  />
                );
              })}
            </svg>

            <div className="analytics-donut__center" aria-hidden="true">
              {activeItem ? (
                <>
                  <span className="analytics-donut__eyebrow">{activeItem.categoryName}</span>
                  <strong>{formatPercent(activeItem.approvedCount, totalCount)}</strong>
                  <span className="analytics-donut__detail">
                    {activeItem.approvedCount} {copy.distributionUnitCount} ·{" "}
                    {formatDurationMinutes(activeItem.durationMinutes)}
                  </span>
                </>
              ) : (
                <>
                  <span className="analytics-donut__eyebrow">{copy.distributionTotalLabel}</span>
                  <strong>
                    {totalCount}
                    <small> {copy.distributionUnitCount}</small>
                  </strong>
                  <span>{formatDurationMinutes(totalDuration)}</span>
                </>
              )}
            </div>
          </div>
          <p className="analytics-donut__hint">{copy.distributionHint}</p>
        </div>

        <ul className="analytics-legend">
          {slices.map((slice) => {
            const isActive = activeSlice?.key === slice.key;
            const isPinned = pinnedKey === slice.key;
            return (
              <li key={slice.key}>
                <button
                  type="button"
                  className={`analytics-legend__item${isActive ? "is-active" : ""}`}
                  aria-pressed={isPinned}
                  aria-label={`${slice.item.categoryName}，${slice.item.approvedCount} ${copy.distributionUnitCount}，占比 ${slice.percent}，时长 ${formatDurationMinutes(slice.item.durationMinutes)}`}
                  onPointerEnter={() => setHoverKey(slice.key)}
                  onPointerLeave={() => setHoverKey(null)}
                  onFocus={() => setHoverKey(slice.key)}
                  onBlur={() => setHoverKey(null)}
                  onClick={() => togglePinned(slice.key)}
                >
                  <span
                    className="analytics-swatch"
                    style={{ background: slice.color }}
                    aria-hidden="true"
                  />
                  <span className="analytics-legend__body">
                    <span className="analytics-legend__top">
                      <span className="analytics-legend__name">{slice.item.categoryName}</span>
                      <span className="analytics-legend__value">
                        <strong>{slice.item.approvedCount}</strong> {copy.distributionUnitCount}
                        <small>{slice.percent}</small>
                      </span>
                    </span>
                    <span className="analytics-legend__meta">
                      <span>{formatDurationMinutes(slice.item.durationMinutes)}</span>
                      <span className="analytics-legend__bar" aria-hidden="true">
                        <span style={{ inlineSize: slice.percent, background: slice.color }} />
                      </span>
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      <details className="analytics-details">
        <summary>{copy.distributionDetails}</summary>
        <table className="analytics-table">
          <caption className="sr-only">{copy.distributionTableCaption}</caption>
          <thead>
            <tr>
              <th scope="col">{copy.columnCategory}</th>
              <th scope="col">{copy.columnCount}</th>
              <th scope="col">{copy.columnDuration}</th>
              <th scope="col">{copy.columnPercent}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.categoryId ?? "uncategorized"}>
                <th scope="row">{item.categoryName}</th>
                <td>
                  <span className="analytics-table__num">{item.approvedCount}</span>{" "}
                  {copy.distributionUnitCount}
                </td>
                <td>{formatDurationMinutes(item.durationMinutes)}</td>
                <td>{formatPercent(item.approvedCount, totalCount)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">{copy.columnTotal}</th>
              <td>
                <span className="analytics-table__num">{totalCount}</span>{" "}
                {copy.distributionUnitCount}
              </td>
              <td>{formatDurationMinutes(totalDuration)}</td>
              <td>100%</td>
            </tr>
          </tfoot>
        </table>
      </details>
    </div>
  );
}
