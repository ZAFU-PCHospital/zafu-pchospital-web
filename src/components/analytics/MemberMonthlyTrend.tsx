"use client";

import { useEffect, useRef, useState } from "react";

import { formatDurationMinutes, memberCopy } from "@/config/member";
import type { MonthlyTrendPoint } from "@/types/contracts";

/**
 * 最近 12 个月维修趋势（纯 SVG 折线图）。
 *
 * 不引入图表库：
 * - 依赖容器宽度渲染实际像素坐标，保证手机上坐标文字仍可读；
 * - 次数 / 时长两个指标共享同一份月度数据，可切换查看；
 * - 只有有记录的月份标注数值，零月份只保留基线点，避免稀疏数据淹没重点；
 * - SVG 带完整 aria-label（有记录月份 + 合计），不依赖图形/颜色单独表意。
 */

type Metric = "count" | "duration";

const CHART_PADDING = { top: 24, right: 14, bottom: 28 };

function formatShortDuration(minutes: number): string {
  if (minutes <= 0) return "0m";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest}m`;
  if (rest === 0) return `${hours}h`;
  return `${hours}h${String(rest).padStart(2, "0")}m`;
}

function niceCountStep(rough: number): number {
  for (const step of [1, 2, 5, 10, 20, 50, 100, 200]) {
    if (step >= rough) return step;
  }
  return Math.ceil(rough / 100) * 100;
}

function niceHourStep(rough: number): number {
  for (const step of [0.5, 1, 2, 3, 4, 6, 12, 24, 48, 96]) {
    if (step >= rough) return step;
  }
  return Math.ceil(rough / 96) * 96;
}

export function MemberMonthlyTrend({ points }: { points: readonly MonthlyTrendPoint[] }) {
  const copy = memberCopy.profile;
  const [metric, setMetric] = useState<Metric>("count");
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);

  useEffect(() => {
    const element = wrapRef.current;
    if (!element) return;
    const update = () => setWidth(Math.max(280, Math.floor(element.clientWidth)));
    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [points]);

  const totalCount = points.reduce((sum, point) => sum + point.approvedCount, 0);
  const totalDuration = points.reduce((sum, point) => sum + point.durationMinutes, 0);

  if (points.length === 0 || (totalCount === 0 && totalDuration === 0)) {
    return <p className="member-section__note">{copy.trendEmpty}</p>;
  }

  const valueOf = (point: MonthlyTrendPoint) =>
    metric === "duration" ? point.durationMinutes : point.approvedCount;
  const metricLabel = metric === "duration" ? copy.trendMetricDuration : copy.trendMetricCount;

  const maxValue = Math.max(0, ...points.map(valueOf));
  let ticks: { value: number; label: string }[];
  let yMax: number;
  if (metric === "duration") {
    const maxHours = Math.max(maxValue / 60, 1);
    const hourStep = niceHourStep(maxHours / 4);
    const topHours = Math.max(hourStep, Math.ceil(maxHours / hourStep) * hourStep);
    ticks = [];
    for (let hours = 0; hours <= topHours + 1e-9; hours += hourStep) {
      ticks.push({ value: hours * 60, label: `${Number(hours.toFixed(2))}h` });
    }
    yMax = topHours * 60;
  } else {
    const step = niceCountStep(Math.max(maxValue, 1) / 4);
    const top = Math.max(step, Math.ceil(maxValue / step) * step);
    ticks = [];
    for (let value = 0; value <= top + 1e-9; value += step) {
      ticks.push({ value, label: String(value) });
    }
    yMax = top;
  }

  const height = width < 460 ? 190 : 220;
  const left = metric === "duration" ? 40 : 30;
  const padding = { ...CHART_PADDING, left };
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;
  const xAt = (index: number) =>
    padding.left + (plotWidth * index) / Math.max(1, points.length - 1);
  const yAt = (value: number) => padding.top + plotHeight - (value / yMax) * plotHeight;
  const baseY = yAt(0);

  const coordinates = points.map((point, index) => ({
    x: xAt(index),
    y: yAt(valueOf(point)),
    point,
    value: valueOf(point),
  }));
  const linePath = coordinates
    .map((entry, index) => `${index === 0 ? "M" : "L"}${entry.x.toFixed(1)},${entry.y.toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L${coordinates[coordinates.length - 1]!.x.toFixed(1)},${baseY} L${coordinates[0]!.x.toFixed(1)},${baseY} Z`;

  const activePoints = points.filter((point) => point.approvedCount > 0);
  const zeroMonths = points.length - activePoints.length;
  const ariaLabel = `${copy.trendAriaLabel}（按${metricLabel}）：${
    activePoints.length > 0
      ? activePoints
          .map(
            (point) =>
              `${point.month} ${point.approvedCount} ${copy.distributionUnitCount}、${formatDurationMinutes(point.durationMinutes)}`,
          )
          .join("，")
      : "无记录月份"
  }${zeroMonths > 0 ? `；其余 ${zeroMonths} 个月无记录` : ""}；合计 ${totalCount} ${copy.distributionUnitCount}，${formatDurationMinutes(totalDuration)}`;

  return (
    <div className="analytics-trend">
      <div className="analytics-trend__head">
        <div className="analytics-trend__summary">
          <span className="analytics-trend__total">
            <strong>{totalCount}</strong> {copy.distributionUnitCount}
          </span>
          <span className="analytics-trend__total">{formatDurationMinutes(totalDuration)}</span>
        </div>
        <div className="analytics-switch" role="group" aria-label={copy.trendMetricLabel}>
          <button
            type="button"
            className="analytics-switch__btn"
            aria-pressed={metric === "count"}
            onClick={() => setMetric("count")}
          >
            {copy.trendMetricCount}
          </button>
          <button
            type="button"
            className="analytics-switch__btn"
            aria-pressed={metric === "duration"}
            onClick={() => setMetric("duration")}
          >
            {copy.trendMetricDuration}
          </button>
        </div>
      </div>

      <div className="analytics-line" ref={wrapRef}>
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={ariaLabel}
        >
          {ticks.map((tick) => {
            const y = yAt(tick.value);
            return (
              <g key={tick.value}>
                <line
                  className="analytics-line__grid"
                  x1={padding.left}
                  y1={y}
                  x2={width - padding.right}
                  y2={y}
                />
                <text
                  className="analytics-line__axis"
                  x={padding.left - 7}
                  y={y + 3.5}
                  textAnchor="end"
                >
                  {tick.label}
                </text>
              </g>
            );
          })}

          {coordinates.map((entry) => (
            <text
              key={entry.point.month}
              className={
                entry.value > 0
                  ? "analytics-line__axis analytics-line__axis--x is-active"
                  : "analytics-line__axis analytics-line__axis--x"
              }
              x={entry.x}
              y={height - 8}
              textAnchor="middle"
            >
              {entry.point.month.slice(5)}
            </text>
          ))}

          <path className="analytics-line__area" d={areaPath} />
          <path className="analytics-line__path" d={linePath} />

          {coordinates.map((entry, index) => {
            const isZero = entry.value === 0;
            // 连续有记录的月份标签上下错开，避免窄屏下相邻数值互相覆盖
            const activeIndex = coordinates.slice(0, index).filter((item) => item.value > 0).length;
            const label = isZero
              ? null
              : metric === "duration"
                ? formatShortDuration(entry.point.durationMinutes)
                : `${entry.point.approvedCount} ${copy.distributionUnitCount}`;
            const textAnchor =
              index === 0 ? "start" : index === coordinates.length - 1 ? "end" : "middle";
            return (
              <g key={entry.point.month}>
                <title>
                  {entry.point.month}：{entry.point.approvedCount} {copy.distributionUnitCount}，
                  {formatDurationMinutes(entry.point.durationMinutes)}
                </title>
                <circle
                  className={isZero ? "analytics-line__dot is-zero" : "analytics-line__dot"}
                  cx={entry.x}
                  cy={entry.y}
                  r={isZero ? 2 : 4}
                />
                {label ? (
                  <text
                    className="analytics-line__label"
                    x={entry.x}
                    y={entry.y - (activeIndex % 2 === 0 ? 9 : 20)}
                    textAnchor={textAnchor}
                  >
                    {label}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
