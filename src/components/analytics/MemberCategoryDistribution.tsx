import { formatDurationMinutes, memberCopy } from "@/config/member";
import type { CategoryDistributionItem } from "@/types/contracts";

/**
 * 故障分类分布（环形饼图 + 文字图例 + 可展开明细表）。
 *
 * 不引入图表库：用纯 CSS conic-gradient 画环形，颜色只取强调色同色系深浅
 * （遵循站内单一强调色规则）；分类名、次数、时长、占比都同时以文字给出，
 * 不依赖颜色或图形单独表意，`<details>` 明细表提供完整可读数据。
 *
 * 无分类的历史记录由服务端归入「未分类」桶（`categoryId === null`），
 * 这里只负责原样展示，不做二次归类。
 */

/** 同一强调色的深浅梯度：首项 100%，向后递减到约 30%。 */
function sliceColor(index: number, total: number): string {
  const ratio = total <= 1 ? 0 : index / (total - 1);
  const percent = Math.max(30, Math.round(100 - ratio * 70));
  return `color-mix(in srgb, var(--accent) ${percent}%, var(--surface-2))`;
}

function formatPercent(count: number, total: number): string {
  if (total <= 0) return "0%";
  const value = (count / total) * 100;
  return `${value.toFixed(1).replace(/\.0$/, "")}%`;
}

function donutGradient(items: readonly CategoryDistributionItem[], totalCount: number): string {
  const stops: string[] = [];
  let acc = 0;
  items.forEach((item, index) => {
    const start = acc;
    const slice = (item.approvedCount / totalCount) * 100;
    const end = Math.min(100, acc + slice);
    acc = end;
    const gap = items.length > 1 ? Math.min(0.6, slice / 4) : 0;
    const visibleEnd = Math.max(start, end - gap);
    stops.push(`${sliceColor(index, items.length)} ${start.toFixed(2)}% ${visibleEnd.toFixed(2)}%`);
    if (gap > 0) {
      stops.push(`var(--analytics-surface) ${visibleEnd.toFixed(2)}% ${end.toFixed(2)}%`);
    }
  });
  return stops.length > 0 ? `conic-gradient(${stops.join(", ")})` : "var(--surface-2)";
}

export function MemberCategoryDistribution({
  items,
}: {
  items: readonly CategoryDistributionItem[];
}) {
  const copy = memberCopy.profile;
  const totalCount = items.reduce((sum, item) => sum + item.approvedCount, 0);
  const totalDuration = items.reduce((sum, item) => sum + item.durationMinutes, 0);

  if (items.length === 0 || totalCount <= 0) {
    return <p className="member-section__note">{copy.distributionEmpty}</p>;
  }

  return (
    <div className="analytics-block">
      <div className="analytics-category">
        <div className="analytics-category__chart">
          <div
            className="analytics-donut"
            style={{ background: donutGradient(items, totalCount) }}
            role="img"
            aria-label={`${copy.distributionAriaLabel}，合计 ${totalCount} ${copy.distributionUnitCount}，${formatDurationMinutes(totalDuration)}`}
          >
            <div className="analytics-donut__center">
              <strong>
                {totalCount} {copy.distributionUnitCount}
              </strong>
              <span>{formatDurationMinutes(totalDuration)}</span>
            </div>
          </div>
        </div>
        <ul className="analytics-legend">
          {items.map((item, index) => (
            <li key={item.categoryId ?? "uncategorized"}>
              <span
                className="analytics-swatch"
                style={{ background: sliceColor(index, items.length) }}
                aria-hidden="true"
              />
              <span className="analytics-legend__name">
                {item.categoryName}
                <small>{formatDurationMinutes(item.durationMinutes)}</small>
              </span>
              <span className="analytics-legend__value">
                {item.approvedCount} {copy.distributionUnitCount}
                <small>{formatPercent(item.approvedCount, totalCount)}</small>
              </span>
            </li>
          ))}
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
