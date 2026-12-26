"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";

import { AdminFilterDialogBody } from "@/components/admin/AdminFilterDialog";
import { AdminModal } from "@/components/admin/AdminModal";
import { AdminPopover } from "@/components/admin/AdminPopover";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { adminShared } from "@/config/admin";
import { tableCopy } from "@/config/admin-tables";
import { tableField, tableSortLabel, type TableQueryOptions } from "@/config/table-queries";
import { MAX_FILTER_RULES } from "@/lib/api/list-filter";
import type { TableQueryState } from "@/lib/table/query-state";
import {
  addDraftRow,
  changeDraftField,
  changeDraftOp,
  changeDraftValue,
  draftFromRules,
  draftToRules,
  emptyDraft,
  isDraftComplete,
  removeDraftRow,
  type FilterDraftRow,
} from "@/lib/table/filter-draft";
import {
  applyQuickFields,
  clearFilterConditions,
  removeAdvancedFilter,
  splitQuickFields,
  withFixedValue,
  type QuickField,
  type StatusTabs,
} from "@/lib/table/quick-query";
import type { SortRule, TableGroupSummary } from "@/types/table";

export type TableQuickField = QuickField;
export type TableStatusTabs = StatusTabs;

type ConditionChip = {
  key: string;
  text: string;
  onRemove: () => void;
};

/**
 * 后台列表查询工具栏（方案 D）。
 *
 * 状态页签直接切换最常用的状态字段；搜索框常驻工具栏；筛选入口合并了快捷字段与自定义条件，
 * 排序/分组收进同一面板的折叠区，避免「筛选」和「高级」两个入口语义重叠。
 * 条件 chips 一律来自已提交查询，输入中的草稿不会进入摘要。
 */
export function AdminTableQuery<F extends Record<string, string>>({
  value,
  options,
  quick,
  statusTabs,
  onChange,
  onClear,
  summary,
  refreshing,
  onResetColumns,
  ready = true,
  problem,
}: {
  value: TableQueryState<F>;
  options: TableQueryOptions;
  quick: readonly QuickField[];
  statusTabs?: TableStatusTabs;
  onChange: (value: TableQueryState<F>) => void;
  onClear: () => void;
  summary?: TableGroupSummary;
  refreshing: boolean;
  onResetColumns?: () => void;
  ready?: boolean;
  problem?: string;
}) {
  const { search, fields: moreFields } = splitQuickFields(quick, statusTabs?.key);
  const [filterOpen, setFilterOpen] = useState(false);
  const [showAllConditions, setShowAllConditions] = useState(false);
  const [condition, setCondition] = useState<ConditionChip | null>(null);
  const [searchDraft, setSearchDraft] = useState(() =>
    search ? (value.fixed[search.key] ?? "") : "",
  );
  const composing = useRef(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  const filterAnchorRef = useRef<HTMLSpanElement>(null);
  const filterPanelId = useId();
  const committedSearch = search ? (value.fixed[search.key] ?? "") : "";
  const committedSearchRef = useRef(committedSearch);

  useEffect(() => {
    if (committedSearchRef.current === committedSearch) return;
    committedSearchRef.current = committedSearch;
    setSearchDraft(committedSearch);
  }, [committedSearch]);

  const quickChips: ConditionChip[] = quick.flatMap((field) => {
    const raw = value.fixed[field.key];
    if (!raw) return [];
    const label = field.key === "query" ? tableField(options.id, "query").label : field.label;
    const shown = field.options?.find((option) => option.value === raw)?.label ?? raw;
    return [
      {
        key: `quick:${field.key}`,
        text: `${label}：${shown}`,
        onRemove: () => onChange(withFixedValue(value, field.key, "")),
      },
    ];
  });
  // 深链可能带回未出现在快捷字段里的枚举（如维修结果），也要在摘要里可见、可移除。
  const quickKeys = new Set(quick.map((field) => field.key));
  const extraChips: ConditionChip[] = Object.entries(value.fixed).flatMap(([key, raw]) => {
    if (!raw || quickKeys.has(key)) return [];
    const field = tableField(options.id, key);
    return [
      {
        key: `fixed:${key}`,
        text: `${field.label}：${field.labels?.[raw] ?? raw}`,
        onRemove: () => onChange(withFixedValue(value, key, "")),
      },
    ];
  });
  const filterChips: ConditionChip[] = value.filters.map((rule, index) => {
    const field = tableField(options.id, rule.field);
    return {
      key: `filter:${index}:${rule.field}`,
      text: `${field.label} ${adminShared.filters.ops[rule.op]} ${
        field.labels?.[rule.value] ?? rule.value
      }`,
      onRemove: () => onChange(removeAdvancedFilter(value, index)),
    };
  });
  const conditions = [...quickChips, ...extraChips, ...filterChips];
  const hiddenCount = conditions.length - 3;
  const visibleConditions = showAllConditions ? conditions : conditions.slice(0, 3);
  const hasMeta = conditions.length > 0 || value.sort.length > 0 || Boolean(value.groupBy);

  const statusValue = statusTabs ? (value.fixed[statusTabs.key] ?? "") : "";
  // 深链可能带回未知的状态值：临时补出当前值，避免页签/窄屏选择器显示空白。
  const legacyStatus =
    statusTabs && statusValue && !statusTabs.options.some((option) => option.value === statusValue)
      ? {
          value: statusValue,
          label: tableField(options.id, statusTabs.key).labels?.[statusValue] ?? statusValue,
        }
      : null;
  const statusOptions = statusTabs
    ? legacyStatus
      ? [...statusTabs.options, legacyStatus]
      : statusTabs.options
    : [];

  function removeCondition() {
    if (!condition) return;
    condition.onRemove();
    setCondition(null);
    // 条件 chip 会随移除消失，不能把焦点还给已卸载的触发元素。
    if (typeof window !== "undefined") {
      window.requestAnimationFrame(() => {
        actionsRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
      });
    }
  }

  const activeFilterCount =
    moreFields.filter((field) => Boolean(value.fixed[field.key])).length + value.filters.length;

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!search || composing.current) return;
    const next = searchDraft.trim();
    setSearchDraft(next);
    if (next === committedSearch) return;
    onChange(withFixedValue(value, search.key, next));
  }

  return (
    <div className="admin-query">
      <form
        method="post"
        className="admin-query__form"
        aria-label={tableCopy.query}
        onSubmit={submitSearch}
      >
        <fieldset className="admin-query__fieldset" disabled={!ready}>
          <div className="admin-query__toolbar">
            {statusTabs ? (
              <>
                <div className="admin-query__tabs" role="group" aria-label={statusTabs.label}>
                  {[{ value: "", label: tableCopy.all }, ...statusOptions].map((tab) => (
                    <button
                      key={tab.value || "all"}
                      type="button"
                      className="admin-query__tab"
                      aria-pressed={statusValue === tab.value}
                      onClick={() => onChange(withFixedValue(value, statusTabs.key, tab.value))}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <label className="field admin-query__status">
                  <span className="field__label">{statusTabs.label}</span>
                  <select
                    className="field__input"
                    value={statusValue}
                    onChange={(event) =>
                      onChange(withFixedValue(value, statusTabs.key, event.target.value))
                    }
                  >
                    <option value="">{tableCopy.all}</option>
                    {statusOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : null}

            {search ? (
              <div className="admin-query__searchbox">
                <Icon name="search" />
                <input
                  className="admin-query__searchinput"
                  name={search.key}
                  value={searchDraft}
                  maxLength={search.maxLength ?? 64}
                  placeholder={search.placeholder ?? search.label}
                  aria-label={search.label}
                  autoComplete="off"
                  onChange={(event) => setSearchDraft(event.target.value)}
                  onCompositionStart={() => {
                    composing.current = true;
                  }}
                  onCompositionEnd={() => {
                    composing.current = false;
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      (composing.current || event.nativeEvent.isComposing)
                    ) {
                      event.preventDefault();
                    }
                  }}
                />
                <button type="submit" className="admin-query__searchbtn">
                  {tableCopy.search}
                </button>
              </div>
            ) : null}

            <div className="admin-query__actions" ref={actionsRef}>
              <span ref={filterAnchorRef} className="admin-query__filter-anchor">
                <Button
                  variant="outline"
                  icon="filter"
                  aria-haspopup="dialog"
                  aria-expanded={filterOpen}
                  aria-controls={filterOpen ? filterPanelId : undefined}
                  onClick={() => setFilterOpen((open) => !open)}
                >
                  {tableCopy.filter}
                  {activeFilterCount > 0 ? (
                    <span className="admin-query__badge" aria-hidden="true">
                      {activeFilterCount}
                    </span>
                  ) : null}
                </Button>
              </span>
            </div>
          </div>
        </fieldset>
      </form>

      {conditions.length > 0 ? (
        <div className="admin-query__chips" role="group" aria-label={tableCopy.activeConditions}>
          {visibleConditions.map((chip) => (
            <span className="admin-query__chip" key={chip.key}>
              <button
                type="button"
                className="admin-query__chip-value"
                aria-label={`${tableCopy.viewCondition} ${chip.text}`}
                onClick={() => setCondition(chip)}
              >
                {chip.text}
              </button>
              <button
                type="button"
                className="admin-query__chip-remove"
                aria-label={`${tableCopy.remove} ${chip.text}`}
                onClick={chip.onRemove}
              >
                ×
              </button>
            </span>
          ))}
          {hiddenCount > 0 ? (
            <Button variant="ghost" onClick={() => setShowAllConditions(!showAllConditions)}>
              {showAllConditions
                ? tableCopy.collapseConditions
                : tableCopy.moreConditions.replace("{count}", String(hiddenCount))}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            className="admin-query__clearfilters"
            onClick={() => onChange(clearFilterConditions(value))}
          >
            {tableCopy.clearFilters}
          </Button>
        </div>
      ) : null}

      {hasMeta ? (
        <div className="admin-query__meta">
          {value.sort.length > 0 ? (
            <>
              <span>{tableCopy.sort}：</span>
              {value.sort.map((rule, index) => (
                <Button
                  key={rule.field}
                  variant="ghost"
                  aria-label={`${tableCopy.remove} ${tableSortLabel(
                    options.id,
                    rule.field,
                  )} ${tableCopy.sort}`}
                  onClick={() =>
                    onChange({
                      ...value,
                      sort: value.sort.filter((_, current) => current !== index),
                    })
                  }
                >
                  {index + 1}. {tableSortLabel(options.id, rule.field)}{" "}
                  {rule.direction === "asc" ? "↑" : "↓"} ×
                </Button>
              ))}
            </>
          ) : null}
          {value.groupBy ? (
            <Button variant="ghost" onClick={() => setFilterOpen(true)}>
              {tableCopy.group}：{tableField(options.id, value.groupBy).label}
            </Button>
          ) : null}
          <Button variant="ghost" className="admin-query__reset" onClick={onClear}>
            {tableCopy.clear}
          </Button>
        </div>
      ) : null}

      {filterOpen ? (
        <TableFilterPanel
          quickFields={moreFields}
          value={value}
          options={options}
          summary={summary}
          refreshing={refreshing}
          problem={problem}
          anchorRef={filterAnchorRef}
          panelId={filterPanelId}
          onApply={(next) => {
            onChange(next);
            setFilterOpen(false);
          }}
          onClose={() => setFilterOpen(false)}
          onResetColumns={onResetColumns}
        />
      ) : null}

      {condition !== null ? (
        <AdminModal
          title={tableCopy.conditionTitle}
          size="compact"
          onClose={() => setCondition(null)}
        >
          <div className="admin-query__editor">
            <p className="admin-query__condition">{condition.text}</p>
            <div className="admin-query__condition-actions">
              <Button variant="ghost" onClick={removeCondition}>
                {tableCopy.removeCondition}
              </Button>
            </div>
          </div>
        </AdminModal>
      ) : null}
    </div>
  );
}

function TableFilterPanel<F extends Record<string, string>>({
  quickFields,
  value,
  options,
  summary,
  refreshing,
  problem,
  anchorRef,
  panelId,
  onApply,
  onClose,
  onResetColumns,
}: {
  quickFields: readonly QuickField[];
  value: TableQueryState<F>;
  options: TableQueryOptions;
  summary?: TableGroupSummary;
  refreshing: boolean;
  problem?: string;
  anchorRef: RefObject<HTMLSpanElement | null>;
  panelId: string;
  onApply: (next: TableQueryState<F>) => void;
  onClose: () => void;
  onResetColumns?: () => void;
}) {
  const [quickDraft, setQuickDraft] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const field of quickFields) initial[field.key] = value.fixed[field.key] ?? "";
    return initial;
  });
  const [draft, setDraft] = useState<FilterDraftRow[]>(() => draftFromRules(value.filters));
  const [sort, setSort] = useState<SortRule[]>(value.sort);
  const [groupBy, setGroupBy] = useState(value.groupBy);
  const [advancedOpen, setAdvancedOpen] = useState(value.sort.length > 0 || Boolean(value.groupBy));
  const complete = isDraftComplete(draft);
  const advancedCount = sort.length + (groupBy ? 1 : 0);
  const hasDraftFilters =
    quickFields.some((field) => (quickDraft[field.key] ?? "") !== "") || draft.length > 0;

  function apply() {
    if (!complete) return;
    let next = value;
    if (quickFields.length > 0) next = applyQuickFields(next, quickFields, quickDraft);
    onApply({ ...next, filters: draftToRules(draft), sort, groupBy });
  }

  function clearDraft() {
    const emptyQuick: Record<string, string> = {};
    for (const field of quickFields) emptyQuick[field.key] = "";
    setQuickDraft(emptyQuick);
    setDraft(emptyDraft());
  }

  const panel = (
    <div className="admin-filter-panel">
      {quickFields.length > 0 ? (
        <section className="admin-query__section" aria-label={tableCopy.quickFilterSection}>
          <h3>{tableCopy.quickFilterSection}</h3>
          <div className="admin-filter-quickgrid">
            {quickFields.map((field) => (
              <label className="field" key={field.key}>
                <span className="field__label">{field.label}</span>
                {field.options ? (
                  <select
                    className="field__input"
                    value={quickDraft[field.key] ?? ""}
                    onChange={(event) =>
                      setQuickDraft((current) => ({
                        ...current,
                        [field.key]: event.target.value,
                      }))
                    }
                  >
                    <option value="">{tableCopy.all}</option>
                    {field.options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    className="field__input"
                    value={quickDraft[field.key] ?? ""}
                    maxLength={field.maxLength ?? 64}
                    placeholder={field.placeholder}
                    onChange={(event) =>
                      setQuickDraft((current) => ({
                        ...current,
                        [field.key]: event.target.value,
                      }))
                    }
                  />
                )}
              </label>
            ))}
          </div>
        </section>
      ) : null}

      <section className="admin-query__section" aria-label={tableCopy.conditionsSection}>
        <h3>{tableCopy.conditionsSection}</h3>
        <AdminFilterDialogBody
          fields={options.filters}
          draft={draft}
          atLimit={draft.length >= MAX_FILTER_RULES}
          onAdd={() => setDraft((current) => addDraftRow(current, options.filters))}
          onRemove={(index) => setDraft((current) => removeDraftRow(current, index))}
          onChangeField={(index, fieldKey) =>
            setDraft((current) => changeDraftField(current, index, fieldKey, options.filters))
          }
          onChangeOp={(index, op) => setDraft((current) => changeDraftOp(current, index, op))}
          onChangeValue={(index, next) =>
            setDraft((current) => changeDraftValue(current, index, next))
          }
        />
      </section>

      <details
        className="admin-filter-advanced"
        open={advancedOpen}
        onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
      >
        <summary>
          {tableCopy.sortAndGroup}
          {advancedCount > 0 ? ` · ${advancedCount}` : ""}
        </summary>
        <div className="admin-filter-advanced__body">
          <section className="admin-query__section" aria-label={tableCopy.sort}>
            <h3>{tableCopy.sort}</h3>
            <p className="admin-conditions__hint">{tableCopy.sortHint}</p>
            {sort.map((rule, index) => (
              <div className="admin-query__sortrow" key={index}>
                <label className="field">
                  <span className="field__label">
                    {index + 1}. {adminShared.filters.field}
                  </span>
                  <select
                    className="field__input"
                    value={rule.field}
                    onChange={(event) =>
                      setSort(
                        sort.map((entry, i) =>
                          i === index ? { ...entry, field: event.target.value } : entry,
                        ),
                      )
                    }
                  >
                    {options.sortable.map((field) => (
                      <option
                        key={field}
                        value={field}
                        disabled={
                          field !== rule.field && sort.some((entry) => entry.field === field)
                        }
                      >
                        {tableSortLabel(options.id, field)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">{tableCopy.sort}</span>
                  <select
                    className="field__input"
                    value={rule.direction}
                    onChange={(event) =>
                      setSort(
                        sort.map((entry, i) =>
                          i === index
                            ? { ...entry, direction: event.target.value as SortRule["direction"] }
                            : entry,
                        ),
                      )
                    }
                  >
                    <option value="asc">{tableCopy.sortAsc}</option>
                    <option value="desc">{tableCopy.sortDesc}</option>
                  </select>
                </label>
                <Button variant="ghost" onClick={() => setSort(sort.filter((_, i) => i !== index))}>
                  {tableCopy.remove}
                </Button>
              </div>
            ))}
            <Button
              disabled={sort.length >= 3 || sort.length >= options.sortable.length}
              onClick={() => {
                const field = options.sortable.find(
                  (field) => !sort.some((rule) => rule.field === field),
                );
                if (field) setSort([...sort, { field, direction: "asc" }]);
              }}
            >
              {adminShared.filters.add}
            </Button>
            {onResetColumns ? (
              <Button variant="ghost" onClick={onResetColumns}>
                {tableCopy.restoreColumns}
              </Button>
            ) : null}
          </section>

          <section className="admin-query__section" aria-label={tableCopy.group}>
            <label className="field">
              <span className="field__label">{tableCopy.group}</span>
              <select
                className="field__input"
                value={groupBy}
                onChange={(event) => setGroupBy(event.target.value)}
              >
                <option value="">{tableCopy.groupNone}</option>
                {options.groups.map((field) => (
                  <option key={field} value={field}>
                    {tableField(options.id, field).label}
                  </option>
                ))}
              </select>
            </label>
            <p className="admin-conditions__hint">{tableCopy.groupHint}</p>
            {problem ? (
              <p className="admin-status admin-status--error" role="alert">
                {problem}
              </p>
            ) : refreshing ? (
              <p role="status">{tableCopy.updating}</p>
            ) : groupBy && summary?.field === groupBy ? (
              <dl className="admin-query__groups" aria-busy={refreshing}>
                {summary.counts.map((entry) => (
                  <div key={entry.value ?? "null"}>
                    <dt>
                      {entry.value === null
                        ? adminShared.none
                        : (tableField(options.id, groupBy).labels?.[entry.value] ?? entry.value)}
                    </dt>
                    <dd>{entry.count}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </section>
        </div>
      </details>

      <div className="admin-actions admin-conditions__actions">
        <Button variant="solid" icon="check" disabled={!complete} onClick={apply}>
          {adminShared.filters.apply}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          {adminShared.cancel}
        </Button>
        <Button variant="ghost" disabled={!hasDraftFilters} onClick={clearDraft}>
          {adminShared.filters.reset}
        </Button>
        {complete ? null : (
          <p className="admin-conditions__hint" role="status">
            {adminShared.filters.incomplete}
          </p>
        )}
      </div>
    </div>
  );

  return (
    <AdminPopover
      anchorRef={anchorRef}
      id={panelId}
      title={tableCopy.filter}
      subtitle={adminShared.filters.lead}
      wide
      onClose={onClose}
    >
      {panel}
    </AdminPopover>
  );
}
