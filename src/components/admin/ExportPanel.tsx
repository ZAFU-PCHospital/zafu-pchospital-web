"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { AdminToast } from "@/components/admin/AdminToast";
import type { AdminToastMessage } from "@/components/admin/AdminToast";
import { repairActivityStatusBadgeClass } from "@/components/repair-activities/activity-status-badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { adminCopy } from "@/config/admin";
import { repairResultLabels, repairStatusLabels } from "@/config/repairs";
import { adminFetch } from "@/features/admin/admin-client";
import type { RepairActivityAdminView } from "@/features/repair-activities/repair-activity-service";
import { repairActivityStatusShortLabels } from "@/features/repair-activities/repair-activity-validation";
import { formatShanghaiDate, formatShanghaiDateTime } from "@/lib/shanghai-date";
import { cn } from "@/lib/utils";
import { ATTENDANCE_EXPORT_MAX_ACTIVITIES, RepairResult, RepairStatus } from "@/types/contracts";
import type { RepairCategoryView, RepairStatus as RepairStatusValue } from "@/types/contracts";

const copy = adminCopy.export;

type ExportType = "detail" | "stats" | "attendance";
const EXPORT_TYPES: readonly ExportType[] = ["detail", "stats", "attendance"];

/** 与导出接口共用的筛选字段；顺序即界面顺序。 */
const FILTER_KEYS = [
  "query",
  "status",
  "result",
  "categoryId",
  "repairDateFrom",
  "repairDateTo",
] as const;

/** 明细导出预设列顺序（与服务端 RepairExportField 一致）；昵称列为可选列。 */
const DETAIL_FIELDS = [
  "repairDate",
  "memberName",
  "memberNickname",
  "participantNames",
  "participantNicknames",
  "ownerName",
  "ownerPhone",
  "categoryName",
  "result",
  "durationMinutes",
  "status",
  "createdAt",
  "repairRecordId",
  "photoUrls",
] as const;
const DETAIL_DEFAULT_FIELDS = DETAIL_FIELDS.filter(
  (key) => key !== "memberNickname" && key !== "participantNicknames",
);
const DETAIL_OPTIONAL_FIELDS = ["memberNickname", "participantNicknames"] as const;
const STATS_DIMS = [
  "realName",
  "nickname",
  "studentId",
  "className",
  "department",
  "memberId",
] as const;
const STATS_METRICS = ["repairCount", "repairMinutes", "attendanceCount"] as const;
const SHEET1_FIELDS = [
  "memberName",
  "memberNickname",
  "memberId",
  "attendanceCount",
  "activityIds",
] as const;
const SHEET2_FIELDS = [
  "activityId",
  "activityTitle",
  "activityAt",
  "attendanceCount",
  "attendanceMemberIds",
  "attendanceMemberNames",
  "attendanceMemberNicknames",
] as const;

/**
 * 数据导出（M6 §67 / 需求 §34；重构见 docs/contracts/data-contract.md「数据导出重构」）。
 *
 * 三种导出类型平级页签切换；切换只隐藏面板、不卸载表单，各类型已填参数保留。
 * 下载仍走 `fetch` + Blob：失败时读 JSON 信封里的稳定错误码（例如超限的
 * `EXPORT_ROW_LIMIT_EXCEEDED`）以界面文案呈现；0 行不下发空文件，
 * 并把当时生效的筛选条件摊开给管理员看。
 */
export function ExportPanel() {
  const [type, setType] = useState<ExportType>("detail");
  return (
    <div className="admin-workspace__content">
      <div className="admin-workspace__header">
        <div>
          <h1 className="admin-workspace__title" id="admin-export-title">
            {copy.title}
          </h1>
          <p className="admin-workspace__lead">{copy.lead}</p>
        </div>
      </div>

      <div className="export-type-tabs" role="group" aria-label={copy.title}>
        {EXPORT_TYPES.map((item) => (
          <button
            key={item}
            type="button"
            className="admin-query__tab"
            aria-pressed={type === item}
            onClick={() => setType(item)}
          >
            {copy.types[item].label}
          </button>
        ))}
      </div>
      <p className="admin-note">{copy.types[type].desc}</p>

      <div hidden={type !== "detail"}>
        <DetailExportForm />
      </div>
      <div hidden={type !== "stats"}>
        <MemberStatsExportForm />
      </div>
      <div hidden={type !== "attendance"}>
        <AttendanceExportForm />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ 共用构件 */

type FieldOption = { key: string; label: string };

function optionsOf<K extends string>(keys: readonly K[], labels: Record<K, string>): FieldOption[] {
  return keys.map((key) => ({ key, label: labels[key] }));
}

/** 字段复选组：标题 + 计数 + 全选/清空（可选恢复默认）+ 复选网格。 */
function CheckGroup({
  title,
  sub,
  options,
  selected,
  onChange,
  onRestore,
  total,
  allKeys,
}: {
  title: string;
  sub?: string;
  options: readonly FieldOption[];
  selected: ReadonlySet<string>;
  onChange: (next: ReadonlySet<string>) => void;
  onRestore?: () => void;
  /** 计数分母：明细的主组与可选昵称组合计 14 列，主组单独显示时会少算。 */
  total?: number;
  /** 「全选」的目标键集合；缺省为本组选项。明细用它把独立分组的昵称列一起纳入。 */
  allKeys?: readonly string[];
}) {
  return (
    <div className="admin-section">
      <div className="export-group-head">
        <h2 className="field__label">{title}</h2>
        <span className="export-count">
          {copy.fields.selected
            .replace("{count}", String(selected.size))
            .replace("{total}", String(total ?? options.length))}
        </span>
        <span className="export-group-head__actions">
          <Button
            variant="ghost"
            type="button"
            onClick={() => onChange(new Set(allKeys ?? options.map((option) => option.key)))}
          >
            {copy.fields.all}
          </Button>
          <Button variant="ghost" type="button" onClick={() => onChange(new Set())}>
            {copy.fields.none}
          </Button>
          {onRestore ? (
            <Button variant="ghost" type="button" onClick={onRestore}>
              {copy.fields.restore}
            </Button>
          ) : null}
        </span>
      </div>
      {sub ? <p className="export-sheet__sub">{sub}</p> : null}
      <div className="export-checks">
        {options.map((option) => (
          <label key={option.key}>
            <input
              className="admin-check"
              type="checkbox"
              checked={selected.has(option.key)}
              onChange={() => {
                const next = new Set(selected);
                if (next.has(option.key)) next.delete(option.key);
                else next.add(option.key);
                onChange(next);
              }}
            />
            {option.label}
          </label>
        ))}
      </div>
    </div>
  );
}

/** 列顺序预览：按预设顺序展示将导出的列，勾选即所见。 */
function ColumnPreview({
  label,
  chips,
}: {
  label: string;
  chips: { key: string; label: string; kind?: "opt" | "metric" }[];
}) {
  return (
    <div className="export-preview">
      <span className="export-preview__label">{label}</span>
      {chips.length > 0 ? (
        <div className="export-chips">
          {chips.map((chip) => (
            <span
              key={chip.key}
              className={cn(
                "export-chip",
                chip.kind === "opt" && "export-chip--opt",
                chip.kind === "metric" && "export-chip--metric",
              )}
            >
              {chip.label}
            </span>
          ))}
        </div>
      ) : (
        <span className="export-chips__empty">{copy.fields.previewEmpty}</span>
      )}
    </div>
  );
}

function ProblemBanner({ problem }: { problem: string }) {
  if (!problem) return null;
  return (
    <p className="admin-status admin-status--error" role="alert">
      {problem}
    </p>
  );
}

/** 服务端以稳定错误码拒绝导出时抛出；网络层失败（fetch 的 TypeError）不属于此类。 */
class ExportRequestError extends Error {}

/** 下载型响应：失败读信封错误码；0 行不触发下载；成功回收 ObjectURL 推迟一拍。 */
async function downloadExport(
  url: string,
  fallbackName: string,
  init?: RequestInit,
): Promise<{ rowCount: number; sheet1: number | null; sheet2: number | null }> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const json = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    throw new ExportRequestError(json?.error?.message ?? "导出失败，请稍后重试");
  }
  const rowCount = Number(response.headers.get("X-Export-Row-Count") ?? "0");
  const sheet1 = response.headers.get("X-Export-Sheet1-Row-Count");
  const sheet2 = response.headers.get("X-Export-Sheet2-Row-Count");
  if (rowCount > 0) {
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = fileNameFrom(response.headers.get("Content-Disposition"), fallbackName);
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    // 立刻回收会让部分浏览器把刚开始的下载掐断（表现为 0 字节文件），推迟一拍再释放。
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
  return {
    rowCount,
    sheet1: sheet1 === null ? null : Number(sheet1),
    sheet2: sheet2 === null ? null : Number(sheet2),
  };
}

/** 从 `Content-Disposition` 里取文件名；拿不到就用本地兜底名。 */
function fileNameFrom(header: string | null, fallback: string): string {
  const utf8 = header?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (utf8) return decodeURIComponent(utf8);
  const plain = header?.match(/filename="([^"]+)"/i)?.[1];
  if (plain) return plain;
  return fallback;
}

function useToast() {
  const [toast, setToast] = useState<AdminToastMessage | null>(null);
  return { toast, setToast, dismiss: () => setToast(null) };
}

/* ---------------------------------------------------- 类型一：维修记录明细 */

function DetailExportForm() {
  const [categories, setCategories] = useState<RepairCategoryView[]>([]);
  const [format, setFormat] = useState("CSV");
  const [fields, setFields] = useState<ReadonlySet<string>>(new Set(DETAIL_DEFAULT_FIELDS));
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const { toast, setToast, dismiss } = useToast();
  const [problem, setProblem] = useState("");
  const [preview, setPreview] = useState<{ state: "idle" | "loading" | "ready"; total: number }>({
    state: "loading",
    total: 0,
  });
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await adminFetch<RepairCategoryView[]>("/api/v1/repair-categories");
      if (!cancelled && result.ok) setCategories(result.data);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /** 统计当前筛选条件命中的条数。列表接口 `pageSize=1`，只取 `total`。 */
  const countMatches = useCallback(async (form: HTMLFormElement) => {
    const params = filterParams(form);
    params.set("page", "1");
    params.set("pageSize", "1");
    setPreview((current) => ({ ...current, state: "loading" }));
    const result = await adminFetch<unknown>(`/api/v1/admin/repairs?${params}`);
    setPreview({ state: "ready", total: result.ok ? (result.pagination?.total ?? 0) : 0 });
    if (!result.ok) setProblem(copy.preview.failed.replace("{message}", result.message));
  }, []);

  /** 输入停顿 400ms 再统计，避免每敲一个字都打一次接口。 */
  function schedulePreview(form: HTMLFormElement) {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void countMatches(form), 400);
  }

  useEffect(
    () => () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    },
    [],
  );

  /* 进页面先统计一次「不带筛选」的总条数，让管理员立刻知道库里到底有多少可导出数据。 */
  useEffect(() => {
    if (formRef.current) void countMatches(formRef.current);
  }, [countMatches]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const form = event.currentTarget;
    setBusy(true);
    setToast(null);
    setProblem("");
    const params = filterParams(form);
    params.set("format", format.toLowerCase());
    for (const key of DETAIL_FIELDS) if (fields.has(key)) params.append("fields", key);
    const filters = describeFilters(new FormData(form), categories, copy.filter);
    try {
      const result = await downloadExport(
        `/api/v1/admin/repairs/export?${params}`,
        `repair-records.${format === "XLSX" ? "xlsx" : "csv"}`,
      );
      if (result.rowCount === 0) {
        // 不落空文件：先告诉管理员「为什么是空的」，比给他一个只有表头的表格有用。
        setPreview({ state: "ready", total: 0 });
        setProblem(filters ? copy.emptyFiltered.replace("{filters}", filters) : copy.emptyNoFilter);
        return;
      }
      setPreview({ state: "ready", total: result.rowCount });
      setToast({ text: copy.done.replace("{count}", String(result.rowCount)), tone: "success" });
    } catch (error) {
      setProblem(
        error instanceof ExportRequestError ? error.message : "网络异常，请检查连接后重试",
      );
    } finally {
      setBusy(false);
    }
  }

  const selectedCount = fields.size;
  const chips = DETAIL_FIELDS.filter((key) => fields.has(key)).map((key) => ({
    key,
    label: copy.fields.labels[key],
    kind: (DETAIL_OPTIONAL_FIELDS as readonly string[]).includes(key)
      ? ("opt" as const)
      : undefined,
  }));

  return (
    <>
      <AdminToast toast={toast} onDismiss={dismiss} />
      <ProblemBanner problem={problem} />
      <Card className="admin-panel">
        <form
          ref={formRef}
          method="post"
          className="admin-form"
          onSubmit={submit}
          onChange={(event) => schedulePreview(event.currentTarget)}
          aria-label={copy.types.detail.label}
        >
          <div className="admin-filters__group">
            <div className="admin-filters__row">
              <label className="field">
                <span className="field__label">{copy.filter.query}</span>
                <input className="field__input" name="query" maxLength={64} />
              </label>
              <label className="field">
                <span className="field__label">{copy.filter.status}</span>
                <select className="field__input" name="status" defaultValue="">
                  <option value="">{copy.filter.all}</option>
                  {RepairStatus.map((status) => (
                    <option key={status} value={status}>
                      {repairStatusLabels[status]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field__label">{copy.filter.result}</span>
                <select className="field__input" name="result" defaultValue="">
                  <option value="">{copy.filter.all}</option>
                  {RepairResult.map((result) => (
                    <option key={result} value={result}>
                      {repairResultLabels[result]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field__label">{copy.filter.category}</span>
                <select className="field__input" name="categoryId" defaultValue="">
                  <option value="">{copy.filter.all}</option>
                  {categories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field__label">{copy.filter.dateFrom}</span>
                <input className="field__input" type="date" name="repairDateFrom" />
              </label>
              <label className="field">
                <span className="field__label">{copy.filter.dateTo}</span>
                <input className="field__input" type="date" name="repairDateTo" />
              </label>
            </div>
            {/* 查询说明：常驻一行（不是展开才有），既不会被忽略也不会让下方的内容跳一下。 */}
            <p className="admin-filters__hint">{copy.filter.hint}</p>
          </div>

          <CheckGroup
            title={copy.fields.label}
            options={optionsOf(DETAIL_DEFAULT_FIELDS, copy.fields.labels)}
            selected={fields}
            onChange={(next) => {
              setTouched(true);
              setFields(next);
            }}
            onRestore={() => setFields(new Set(DETAIL_DEFAULT_FIELDS))}
            total={DETAIL_FIELDS.length}
            allKeys={DETAIL_FIELDS}
          />
          <div className="export-subgroup">
            <span className="export-subgroup__label">{copy.fields.optionalGroup}</span>
            <div className="export-checks">
              {DETAIL_OPTIONAL_FIELDS.map((key) => (
                <label key={key}>
                  <input
                    className="admin-check"
                    type="checkbox"
                    checked={fields.has(key)}
                    onChange={() => {
                      const next = new Set(fields);
                      if (next.has(key)) next.delete(key);
                      else next.add(key);
                      setTouched(true);
                      setFields(next);
                    }}
                  />
                  {copy.fields.labels[key]}
                </label>
              ))}
            </div>
          </div>
          <p className="admin-filters__hint">{copy.fields.hint}</p>

          <ColumnPreview label={copy.fields.preview} chips={chips} />

          <fieldset className="repair-filters__checks">
            <legend className="field__label">{copy.format.label}</legend>
            <label>
              <input
                className="admin-check"
                type="radio"
                name="format"
                checked={format === "CSV"}
                onChange={() => setFormat("CSV")}
              />
              {copy.format.csv}
            </label>
            <label>
              <input
                className="admin-check"
                type="radio"
                name="format"
                checked={format === "XLSX"}
                onChange={() => setFormat("XLSX")}
              />
              {copy.format.xlsx}
            </label>
          </fieldset>

          <p className="admin-note">{copy.note}</p>

          <div className="signup__actions">
            <Button
              type="submit"
              variant="solid"
              icon="download"
              disabled={busy || selectedCount === 0}
            >
              {busy ? "正在生成…" : copy.submit}
            </Button>
            {/* 结果条数直接挂在按钮旁边：它决定按钮按下去有没有意义。 */}
            <span
              className={
                preview.state === "ready" && preview.total === 0
                  ? "admin-status admin-status--error"
                  : "admin-status"
              }
              role="status"
              aria-live="polite"
            >
              {previewLabel(preview, copy.preview)}
            </span>
            {touched && selectedCount === 0 ? (
              <p className="admin-status admin-status--error">{copy.fields.minOne}</p>
            ) : null}
          </div>
        </form>
      </Card>
    </>
  );
}

/* ---------------------------------------------------- 类型二：成员维修统计 */

function MemberStatsExportForm() {
  const [format, setFormat] = useState("CSV");
  const [dims, setDims] = useState<ReadonlySet<string>>(new Set(STATS_DIMS));
  const [metrics, setMetrics] = useState<ReadonlySet<string>>(new Set(STATS_METRICS));
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const { toast, setToast, dismiss } = useToast();
  const [problem, setProblem] = useState("");
  const [memberTotal, setMemberTotal] = useState<number | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  /* 成员范围是全部未删除档案，与日期无关：进页面统计一次即可。 */
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await adminFetch<{ total: number }>("/api/v1/admin/members/repair-stats");
      if (cancelled) return;
      if (result.ok) setMemberTotal(result.data.total);
      else setProblem(copy.stats.countFailed.replace("{message}", result.message));
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const valid = dims.size + metrics.size >= 1;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setToast(null);
    setProblem("");
    const params = new URLSearchParams();
    params.set("format", format.toLowerCase());
    const from = data.get("repairDateFrom");
    const to = data.get("repairDateTo");
    if (typeof from === "string" && from) params.set("repairDateFrom", from);
    if (typeof to === "string" && to) params.set("repairDateTo", to);
    for (const key of STATS_DIMS) if (dims.has(key)) params.append("fields", key);
    for (const key of STATS_METRICS) if (metrics.has(key)) params.append("fields", key);
    try {
      const result = await downloadExport(
        `/api/v1/admin/members/repair-stats/export?${params}`,
        `member-repair-stats.${format === "XLSX" ? "xlsx" : "csv"}`,
      );
      if (result.rowCount === 0) {
        setProblem(copy.stats.empty);
        return;
      }
      setMemberTotal(result.rowCount);
      setToast({ text: copy.done.replace("{count}", String(result.rowCount)), tone: "success" });
    } catch (error) {
      setProblem(
        error instanceof ExportRequestError ? error.message : "网络异常，请检查连接后重试",
      );
    } finally {
      setBusy(false);
    }
  }

  const chips = [
    ...STATS_DIMS.filter((key) => dims.has(key)).map((key) => ({
      key,
      label: copy.stats.dims[key],
    })),
    ...STATS_METRICS.filter((key) => metrics.has(key)).map((key) => ({
      key,
      label: copy.stats.metrics[key],
      kind: "metric" as const,
    })),
  ];

  return (
    <>
      <AdminToast toast={toast} onDismiss={dismiss} />
      <ProblemBanner problem={problem} />
      <Card className="admin-panel">
        <form
          ref={formRef}
          method="post"
          className="admin-form"
          onSubmit={submit}
          aria-label={copy.types.stats.label}
        >
          <div className="admin-filters__group">
            <div className="admin-filters__row">
              <label className="field">
                <span className="field__label">{copy.stats.dateFrom}</span>
                <input className="field__input" type="date" name="repairDateFrom" />
              </label>
              <label className="field">
                <span className="field__label">{copy.stats.dateTo}</span>
                <input className="field__input" type="date" name="repairDateTo" />
              </label>
            </div>
            <p className="admin-filters__hint">{copy.stats.rangeHint}</p>
          </div>

          <CheckGroup
            title={copy.stats.dimsLabel}
            options={optionsOf(STATS_DIMS, copy.stats.dims)}
            selected={dims}
            onChange={(next) => {
              setTouched(true);
              setDims(next);
            }}
          />
          <CheckGroup
            title={copy.stats.metricsLabel}
            options={optionsOf(STATS_METRICS, copy.stats.metrics)}
            selected={metrics}
            onChange={(next) => {
              setTouched(true);
              setMetrics(next);
            }}
          />
          <p className="admin-filters__hint">{copy.stats.metricsHint}</p>

          <ColumnPreview label={copy.stats.preview} chips={chips} />

          <fieldset className="repair-filters__checks">
            <legend className="field__label">{copy.format.label}</legend>
            <label>
              <input
                className="admin-check"
                type="radio"
                name="format"
                checked={format === "CSV"}
                onChange={() => setFormat("CSV")}
              />
              {copy.format.csv}
            </label>
            <label>
              <input
                className="admin-check"
                type="radio"
                name="format"
                checked={format === "XLSX"}
                onChange={() => setFormat("XLSX")}
              />
              {copy.format.xlsx}
            </label>
          </fieldset>

          <p className="admin-note">{copy.stats.note}</p>

          <div className="signup__actions">
            <Button type="submit" variant="solid" icon="download" disabled={busy || !valid}>
              {busy ? "正在生成…" : copy.submit}
            </Button>
            <span className="admin-status" role="status" aria-live="polite">
              {memberTotal === null
                ? copy.preview.loading
                : copy.stats.count.replace("{count}", String(memberTotal))}
            </span>
            {touched && !valid ? (
              <p className="admin-status admin-status--error">{copy.stats.minOne}</p>
            ) : null}
          </div>
        </form>
      </Card>
    </>
  );
}

/* ---------------------------------------------------- 类型三：活动出勤统计 */

function AttendanceExportForm() {
  const [activities, setActivities] = useState<RepairActivityAdminView[]>([]);
  const [listState, setListState] = useState<"loading" | "ready" | "error">("loading");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [sheet1, setSheet1] = useState<ReadonlySet<string>>(new Set(SHEET1_FIELDS));
  const [sheet2, setSheet2] = useState<ReadonlySet<string>>(new Set(SHEET2_FIELDS));
  const [search, setSearch] = useState("");
  const [rangeFrom, setRangeFrom] = useState("");
  const [rangeTo, setRangeTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const { toast, setToast, dismiss } = useToast();
  const [problem, setProblem] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await adminFetch<RepairActivityAdminView[]>("/api/v1/admin/repair-activities");
      if (cancelled) return;
      if (result.ok) {
        setActivities(result.data);
        setListState("ready");
      } else {
        setListState("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const query = search.trim().toLowerCase();
  const visible = query
    ? activities.filter((activity) => activity.title.toLowerCase().includes(query))
    : activities;

  function atLimit(): boolean {
    if (selected.size < ATTENDANCE_EXPORT_MAX_ACTIVITIES) return false;
    setToast({ text: copy.attendance.maxSelected, tone: "neutral" });
    return true;
  }

  function toggleActivity(id: string) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else {
      if (atLimit()) return;
      next.add(id);
    }
    setTouched(true);
    setSelected(next);
  }

  function selectVisible() {
    const next = new Set(selected);
    let capped = false;
    for (const activity of visible) {
      if (next.has(activity.id)) continue;
      if (next.size >= ATTENDANCE_EXPORT_MAX_ACTIVITIES) {
        capped = true;
        break;
      }
      next.add(activity.id);
    }
    setTouched(true);
    setSelected(next);
    if (capped) setToast({ text: copy.attendance.maxSelected, tone: "neutral" });
  }

  /** 范围快勾：只勾选当前可见列表中落在区间内的活动，不取消已勾选。 */
  function applyRange() {
    let count = 0;
    let capped = false;
    const next = new Set(selected);
    for (const activity of visible) {
      const day = formatShanghaiDate(activity.activityAt);
      if ((!rangeFrom || day >= rangeFrom) && (!rangeTo || day <= rangeTo)) {
        count += 1;
        if (next.has(activity.id)) continue;
        if (next.size >= ATTENDANCE_EXPORT_MAX_ACTIVITIES) {
          capped = true;
          continue;
        }
        next.add(activity.id);
      }
    }
    setSelected(next);
    setTouched(true);
    if (capped) {
      setToast({ text: copy.attendance.maxSelected, tone: "neutral" });
      return;
    }
    setToast({
      text: count
        ? copy.attendance.rangeDone.replace("{count}", String(count))
        : copy.attendance.rangeNone,
      tone: count ? "success" : "neutral",
    });
  }

  const valid =
    selected.size >= 1 &&
    selected.size <= ATTENDANCE_EXPORT_MAX_ACTIVITIES &&
    sheet1.size >= 1 &&
    sheet2.size >= 1;
  const selectedActivities = activities.filter((activity) => selected.has(activity.id));
  const estimateSheet1 = selectedActivities.reduce(
    (sum, activity) => sum + activity.attendedCount,
    0,
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setToast(null);
    setProblem("");
    try {
      const result = await downloadExport(
        "/api/v1/admin/repair-activities/attendance-export",
        "repair-activity-attendance.xlsx",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            activityIds: [...selected],
            sheet1Fields: SHEET1_FIELDS.filter((key) => sheet1.has(key)),
            sheet2Fields: SHEET2_FIELDS.filter((key) => sheet2.has(key)),
          }),
        },
      );
      setToast({
        text: copy.attendance.done
          .replace("{s1}", String(result.sheet1 ?? 0))
          .replace("{s2}", String(result.sheet2 ?? 0)),
        tone: "success",
      });
    } catch (error) {
      setProblem(
        error instanceof ExportRequestError ? error.message : "网络异常，请检查连接后重试",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <AdminToast toast={toast} onDismiss={dismiss} />
      <ProblemBanner problem={problem} />
      <Card className="admin-panel">
        <div className="admin-section">
          <div className="export-group-head">
            <h2 className="field__label">{copy.attendance.listLabel}</h2>
            <span className="export-count">
              {copy.fields.selected
                .replace("{count}", String(selected.size))
                .replace("{total}", String(activities.length))}
            </span>
            <span className="export-group-head__actions">
              <Button variant="ghost" type="button" onClick={selectVisible}>
                {copy.fields.all}
              </Button>
              <Button
                variant="ghost"
                type="button"
                onClick={() => {
                  const next = new Set(selected);
                  for (const activity of visible) next.delete(activity.id);
                  setTouched(true);
                  setSelected(next);
                }}
              >
                {copy.fields.none}
              </Button>
            </span>
          </div>
          <div className="admin-filters__row">
            <label className="field">
              <span className="field__label">{copy.attendance.searchLabel}</span>
              <input
                className="field__input"
                value={search}
                maxLength={64}
                placeholder={copy.attendance.searchPlaceholder}
                onChange={(event) => setSearch(event.currentTarget.value)}
              />
            </label>
            <label className="field">
              <span className="field__label">{copy.attendance.rangeFrom}</span>
              <input
                className="field__input"
                type="date"
                value={rangeFrom}
                onChange={(event) => setRangeFrom(event.currentTarget.value)}
              />
            </label>
            <label className="field">
              <span className="field__label">{copy.attendance.rangeTo}</span>
              <input
                className="field__input"
                type="date"
                value={rangeTo}
                onChange={(event) => setRangeTo(event.currentTarget.value)}
              />
            </label>
            <Button type="button" onClick={applyRange}>
              {copy.attendance.rangeApply}
            </Button>
          </div>
          <div
            className="export-acts"
            ref={listRef}
            role="group"
            aria-label={copy.attendance.listLabel}
          >
            {listState === "loading" ? (
              <div className="export-act-empty">
                <span>{copy.attendance.loading}</span>
              </div>
            ) : listState === "error" ? (
              <div className="export-act-empty" role="alert">
                <span>{copy.attendance.loadFailed}</span>
              </div>
            ) : visible.length === 0 ? (
              <div className="export-act-empty">
                {query ? (
                  <>
                    <span>{copy.attendance.emptySearch.replace("{query}", search.trim())}</span>
                    <Button variant="ghost" type="button" onClick={() => setSearch("")}>
                      {copy.attendance.clearSearch}
                    </Button>
                  </>
                ) : (
                  <span>{copy.attendance.empty}</span>
                )}
              </div>
            ) : (
              visible.map((activity) => (
                <label key={activity.id} className="export-act">
                  <input
                    className="admin-check"
                    type="checkbox"
                    checked={selected.has(activity.id)}
                    onChange={() => toggleActivity(activity.id)}
                  />
                  <span className="export-act__main">
                    <span className="export-act__title">{activity.title}</span>
                    <span className="export-act__meta">
                      {formatShanghaiDateTime(activity.activityAt)}
                    </span>
                  </span>
                  <span className="export-act__side">
                    <span className={repairActivityStatusBadgeClass(activity.status)}>
                      {repairActivityStatusShortLabels[activity.status]}
                    </span>
                    <span className="export-act__att">
                      {copy.attendance.attended.replace("{count}", String(activity.attendedCount))}
                    </span>
                  </span>
                </label>
              ))
            )}
          </div>
          <p className="admin-filters__hint">
            {query
              ? copy.attendance.hintSearching.replace("{count}", String(visible.length))
              : copy.attendance.hint}
          </p>
        </div>

        <form
          method="post"
          className="admin-form"
          onSubmit={submit}
          aria-label={copy.types.attendance.label}
        >
          <div className="admin-section">
            <span className="export-format-fixed">{copy.format.attendanceFixed}</span>
            <p className="admin-note">{copy.format.attendanceNote}</p>
          </div>

          <div className="export-sheet">
            <CheckGroup
              title={copy.attendance.sheet1Title}
              sub={copy.attendance.sheet1Sub}
              options={optionsOf(SHEET1_FIELDS, copy.attendance.fields1)}
              selected={sheet1}
              onChange={(next) => {
                setTouched(true);
                setSheet1(next);
              }}
            />
          </div>
          <div className="export-sheet">
            <CheckGroup
              title={copy.attendance.sheet2Title}
              sub={copy.attendance.sheet2Sub}
              options={optionsOf(SHEET2_FIELDS, copy.attendance.fields2)}
              selected={sheet2}
              onChange={(next) => {
                setTouched(true);
                setSheet2(next);
              }}
            />
          </div>

          <div className="signup__actions">
            <Button type="submit" variant="solid" icon="download" disabled={busy || !valid}>
              {busy ? "正在生成…" : copy.submit}
            </Button>
            <span className="admin-status" role="status" aria-live="polite">
              {selected.size === 0
                ? copy.attendance.none
                : copy.attendance.count
                    .replace("{count}", String(selected.size))
                    .replace("{s1}", String(estimateSheet1))
                    .replace("{s2}", String(selected.size))}
            </span>
            {touched && !valid ? (
              <p className="admin-status admin-status--error">{copy.attendance.minOne}</p>
            ) : null}
          </div>
        </form>
      </Card>
    </>
  );
}

/* ------------------------------------------------------------------ 工具 */

/** 把表单里的筛选字段转成查询串；空值一律不带上，与服务端「未填即不过滤」一致。 */
function filterParams(form: HTMLFormElement): URLSearchParams {
  const data = new FormData(form);
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = data.get(key);
    if (typeof value === "string" && value) params.set(key, value);
  }
  return params;
}

function previewLabel(
  preview: { state: "idle" | "loading" | "ready"; total: number },
  previewCopy: typeof adminCopy.export.preview,
): string {
  if (preview.state !== "ready") return previewCopy.loading;
  return (preview.total === 0 ? previewCopy.zero : previewCopy.count).replace(
    "{count}",
    String(preview.total),
  );
}

/** 把生效的筛选条件拼成一句人话；全部为空时返回空串（表示「没有任何筛选」）。 */
function describeFilters(
  data: FormData,
  categories: RepairCategoryView[],
  labels: typeof adminCopy.export.filter,
): string {
  const parts: string[] = [];
  const query = data.get("query");
  const status = data.get("status");
  const result = data.get("result");
  const categoryId = data.get("categoryId");
  const from = data.get("repairDateFrom");
  const to = data.get("repairDateTo");
  if (typeof query === "string" && query) parts.push(`${labels.query}「${query}」`);
  if (typeof status === "string" && status)
    parts.push(`${labels.status}「${repairStatusLabels[status as RepairStatusValue]}」`);
  if (typeof result === "string" && result)
    parts.push(`${labels.result}「${repairResultLabels[result as RepairResult]}」`);
  if (typeof categoryId === "string" && categoryId) {
    const name = categories.find((item) => item.id === categoryId)?.name ?? categoryId;
    parts.push(`${labels.category}「${name}」`);
  }
  if (typeof from === "string" && from) parts.push(`${labels.dateFrom} ${from}`);
  if (typeof to === "string" && to) parts.push(`${labels.dateTo} ${to}`);
  return parts.join("、");
}
