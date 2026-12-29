"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AdminListToolbar } from "@/components/admin/AdminListToolbar";

import { AdminEmptyState } from "@/components/admin/AdminEmptyState";
import { AdminListSkeleton } from "@/components/admin/AdminListSkeleton";
import { AdminTable } from "@/components/admin/AdminTable";
import { AdminModal } from "@/components/admin/AdminModal";
import { AdminToast } from "@/components/admin/AdminToast";
import type { AdminToastMessage } from "@/components/admin/AdminToast";
import { categoryTableSpec } from "@/components/admin/category-table-spec";
import type { CategoryTableContext } from "@/components/admin/category-table-spec";
import { useRowDragSort } from "@/components/admin/useRowDragSort";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { adminCopy, adminShared } from "@/config/admin";
import { adminFetch } from "@/features/admin/admin-client";
import { applyOrder, movedManyIds } from "@/lib/list-order";
import type { RepairCategoryAdminView, RepairCategoryView } from "@/types/contracts";

/**
 * 故障分类管理（M6 §65）。
 *
 * 需求明确「已被维修记录使用过的分类不建议物理删除」，因此本界面**只提供停用与启用**，
 * 没有删除按钮；列表同时给出引用计数，让管理员一眼看出哪些分类已经有历史数据。
 */
export function CategoryAdminPanel() {
  const copy = adminCopy.categories;
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [problem, setProblem] = useState("");
  const [toast, setToast] = useState<AdminToastMessage | null>(null);
  const [items, setItems] = useState<RepairCategoryAdminView[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createProblem, setCreateProblem] = useState("");

  const load = useCallback(async () => {
    // 停用/启用后必须重载列表，但**不能**在重载期间把表格卸载掉：
    // 表格一旦消失，页面高度瞬间塌下来，浏览器会把滚动位置夹回顶部
    // （用户看到的就是「点一下停用，页面自己跳回最上面」）。
    // 首次加载之外一律保持 `ready`，原地替换行数据。
    setState((current) => (current === "ready" ? "ready" : "loading"));
    setProblem("");
    const result = await adminFetch<RepairCategoryAdminView[]>("/api/v1/admin/repair-categories");
    if (!result.ok) {
      setState("error");
      setProblem(result.message);
      return;
    }
    setItems(result.data);
    setState("ready");
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggle(category: RepairCategoryAdminView) {
    setBusy(true);
    setProblem("");
    setToast(null);
    const path = category.isActive ? "deactivate" : "activate";
    const result = await adminFetch<RepairCategoryView>(
      `/api/v1/admin/repair-categories/${category.id}/${path}`,
      { method: "POST" },
    );
    setBusy(false);
    if (!result.ok) {
      setProblem(result.message);
      return;
    }
    // 停用是「成功地把开关关掉」，用叉；启用用对勾。
    setToast({
      text: category.isActive ? copy.deactivated : copy.activated,
      tone: category.isActive ? "neutral" : "success",
    });
    await load();
  }

  /** 上移 / 下移一格。 */
  async function reorder(categoryId: string, direction: "UP" | "DOWN") {
    setBusy(true);
    setProblem("");
    setToast(null);
    const result = await adminFetch<{ reordered: boolean }>(
      `/api/v1/admin/repair-categories/${categoryId}/reorder`,
      { method: "POST", body: { direction } },
    );
    setBusy(false);
    if (!result.ok) {
      setProblem(result.message);
      return;
    }
    setToast({ text: copy.reordered, tone: "success" });
    await load();
  }

  /** 拖动排序：把一行拖到 `beforeId` 之前（`null` = 末尾）。 */
  async function move(categoryId: string, beforeId: string | null) {
    setProblem("");
    setToast(null);
    // 乐观更新：松手即到位（与成员表同一套规则、同一份手感），失败再回滚。
    const previous = items.map((item) => item.id);
    const { order } = movedManyIds(previous, [categoryId], beforeId);
    if (order) setItems((current) => applyOrder(current, order));
    const result = await adminFetch<{ moved: boolean }>(
      `/api/v1/admin/repair-categories/${categoryId}/move`,
      { method: "POST", body: { beforeId } },
    );
    if (!result.ok) {
      setItems((current) => applyOrder(current, previous));
      setProblem(result.message);
      return;
    }
    setToast({ text: copy.reordered, tone: "success" });
  }

  // 拖动只挂在鼠标上；键盘与触屏仍用每行的 ↑ ↓。
  const drag = useRowDragSort(
    items.map((item) => item.id),
    (id, beforeId) => void move(id, beforeId),
  );

  /**
   * 单元格渲染要用的运行时值（`<AdminTable renderContext>` 传入）。
   *
   * 行序、按钮禁用状态、拖动控制器都不进 spec：spec 是模块级常量，会变的值每次渲染从这里进
   * （否则 spec 的引用一变，以列为依赖的列宽对齐就会重跑）。
   */
  const categoryContext: CategoryTableContext = {
    busy,
    total: items.length,
    drag,
    onReorder: (categoryId, direction) => void reorder(categoryId, direction),
    onToggle: (category) => void toggle(category),
    onEdit: setEditingId,
  };

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setCreateProblem("");
    setToast(null);
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form)) as Record<string, string>;
    const result = await adminFetch<RepairCategoryView>("/api/v1/admin/repair-categories", {
      method: "POST",
      body: { name: data.name ?? "", description: data.description || null },
    });
    setBusy(false);
    if (!result.ok) {
      setCreateProblem(
        result.code === "REPAIR_CATEGORY_CODE_CONFLICT" ? copy.create.conflict : result.message,
      );
      return;
    }
    form.reset();
    setCreateOpen(false);
    setToast({ text: copy.create.created, tone: "success" });
    await load();
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>, categoryId: string) {
    event.preventDefault();
    setBusy(true);
    setProblem("");
    setToast(null);
    const data = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    const result = await adminFetch<RepairCategoryView>(
      `/api/v1/admin/repair-categories/${categoryId}`,
      {
        method: "PATCH",
        body: {
          name: data.name ?? "",
          description: data.description || null,
          sortOrder: data.sortOrder === "" ? undefined : Number(data.sortOrder),
        },
      },
    );
    setBusy(false);
    if (!result.ok) {
      setProblem(result.message);
      return;
    }
    setEditingId(null);
    setToast({ text: copy.updated, tone: "success" });
    await load();
  }

  return (
    <div className="admin-workspace__content admin-simple-page">
      <div className="admin-workspace__header">
        <div>
          <h1 className="admin-workspace__title" id="admin-categories-title">
            {copy.title}
          </h1>
          <p className="admin-workspace__lead">{copy.lead}</p>
        </div>
        <div className="admin-workspace__actions">
          <Button
            variant="solid"
            icon="plus"
            onClick={() => {
              setCreateProblem("");
              setCreateOpen(true);
            }}
          >
            {copy.create.title}
          </Button>
        </div>
      </div>

      <AdminToast toast={toast} onDismiss={() => setToast(null)} />

      {problem ? (
        <p className="admin-status admin-status--error" role="alert">
          {problem}
        </p>
      ) : null}

      {state === "loading" ? <AdminListSkeleton /> : null}

      {state === "error" ? (
        <Card variant="notice">
          <p>{problem || adminShared.loadFailed}</p>
          <Button onClick={() => void load()}>{adminShared.reload}</Button>
        </Card>
      ) : null}

      {state === "ready" ? (
        <div className="admin-list">
          <AdminListToolbar
            count={items.length}
            countLabel={copy.count}
            countShortLabel={copy.countShort}
          />
          {/* 列定义由 spec 提供，跨列编辑行由 renderRow 接管。 */}
          <AdminTable
            spec={categoryTableSpec}
            items={items}
            renderContext={categoryContext}
            empty={<AdminEmptyState filtered={false} busy={false} onReload={() => void load()} />}
            // 拖动排序挂在 `<tr>` 上（手柄本身在 spec 里）。编辑中的那一行是表单：
            // 既没有拖动语义，也不该被标成落点行，所以接管这一行时不给任何行属性。
            rowProps={(category) =>
              editingId === category.id
                ? {}
                : { className: drag.rowClass(category.id), ...drag.rowProps(category.id) }
            }
            renderRow={(category) =>
              editingId === category.id ? (
                <>
                  <td className="admin-table__grip">{adminShared.none}</td>
                  <td data-label={copy.table.name}>{category.name}</td>
                  <td colSpan={2} className="admin-table__grow">
                    <form
                      className="admin-form"
                      method="post"
                      onSubmit={(event) => void saveEdit(event, category.id)}
                      aria-label={`${copy.action.edit} ${category.name}`}
                    >
                      <div className="admin-form__grid">
                        <label className="field">
                          <span className="field__label">{copy.table.name}</span>
                          <input
                            className="field__input"
                            name="name"
                            required
                            maxLength={80}
                            defaultValue={category.name}
                          />
                        </label>
                        <label className="field">
                          <span className="field__label">{copy.table.description}</span>
                          <input
                            className="field__input"
                            name="description"
                            maxLength={500}
                            defaultValue={category.description ?? ""}
                          />
                        </label>
                      </div>
                      <div className="signup__actions">
                        <Button type="submit" disabled={busy}>
                          {copy.action.save}
                        </Button>
                        <Button variant="ghost" onClick={() => setEditingId(null)}>
                          {copy.action.cancel}
                        </Button>
                      </div>
                    </form>
                  </td>
                  <td data-label={copy.table.state}>
                    {category.isActive ? copy.state.active : copy.state.inactive}
                  </td>
                  <td data-label={copy.table.actions}>{adminShared.none}</td>
                </>
              ) : null
            }
          />
        </div>
      ) : null}

      {createOpen ? (
        <AdminModal
          title={copy.create.title}
          size="compact"
          onClose={() => {
            if (busy) return;
            setCreateOpen(false);
            setCreateProblem("");
          }}
          error={createProblem}
        >
          <form
            method="post"
            className="admin-form"
            onSubmit={create}
            aria-label={copy.create.title}
          >
            <label className="field">
              <span className="field__label">{copy.create.name}</span>
              <input className="field__input" name="name" required maxLength={80} />
              <span className="field__hint">{copy.create.nameHint}</span>
            </label>
            <label className="field">
              <span className="field__label">{copy.create.description}</span>
              <input className="field__input" name="description" maxLength={500} />
            </label>
            <div className="signup__actions">
              <Button type="submit" variant="solid" icon="plus" disabled={busy}>
                {busy ? adminShared.submitting : copy.create.submit}
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setCreateOpen(false);
                  setCreateProblem("");
                }}
              >
                {copy.action.cancel}
              </Button>
            </div>
          </form>
        </AdminModal>
      ) : null}
    </div>
  );
}
