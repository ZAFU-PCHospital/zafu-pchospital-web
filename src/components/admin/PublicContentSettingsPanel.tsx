"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import { AdminToast } from "@/components/admin/AdminToast";
import type { AdminToastMessage } from "@/components/admin/AdminToast";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { adminCopy, adminShared } from "@/config/admin";
import { adminFetch } from "@/features/admin/admin-client";
import { RankingDisplayNameMode } from "@/types/contracts";
import type {
  PublicContentSettings,
  RankingDisplayNameMode as RankingMode,
} from "@/types/contracts";

/** 表单草稿：五项一起提交（契约是整体替换语义，不是字段补丁）。 */
type SettingsDraft = {
  publicRepairStatsEnabled: boolean;
  publicRepairStatsDetailEnabled: boolean;
  publicRankingsEnabled: boolean;
  rankingDisplayName: RankingMode;
  semesterStartDate: string | null;
};

const EMPTY_DRAFT: SettingsDraft = {
  publicRepairStatsEnabled: false,
  publicRepairStatsDetailEnabled: false,
  publicRankingsEnabled: false,
  // issue #330：默认取「真实姓名」，管理员仍可切到昵称或隐藏。
  rankingDisplayName: "REAL_NAME",
  semesterStartDate: null,
};

function toDraft(settings: PublicContentSettings): SettingsDraft {
  return {
    publicRepairStatsEnabled: settings.publicRepairStatsEnabled,
    publicRepairStatsDetailEnabled: settings.publicRepairStatsDetailEnabled,
    publicRankingsEnabled: settings.publicRankingsEnabled,
    rankingDisplayName: settings.rankingDisplayName,
    semesterStartDate: settings.semesterStartDate,
  };
}

/**
 * 后台设置（原公开统计设置，需求 §31 / §32 / §74）。
 *
 * 表单为受控：辅助统计项随主开关即时禁用/取消勾选；开学时间留空时使用校历兜底。
 */
export function PublicContentSettingsPanel() {
  const copy = adminCopy.settings;
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [problem, setProblem] = useState("");
  const [toast, setToast] = useState<AdminToastMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState<PublicContentSettings | null>(null);
  const [draft, setDraft] = useState<SettingsDraft>(EMPTY_DRAFT);

  const load = useCallback(async () => {
    setState((current) => (current === "ready" ? "ready" : "loading"));
    setProblem("");
    const result = await adminFetch<PublicContentSettings>("/api/v1/admin/settings/public-content");
    if (!result.ok) {
      setState("error");
      setProblem(result.message);
      return;
    }
    setSettings(result.data);
    setDraft(toDraft(result.data));
    setState("ready");
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setProblem("");
    setToast(null);
    const result = await adminFetch<PublicContentSettings>(
      "/api/v1/admin/settings/public-content",
      { method: "PUT", body: draft },
    );
    setBusy(false);
    if (!result.ok) {
      setProblem(result.message);
      return;
    }
    setSettings(result.data);
    setDraft(toDraft(result.data));
    setToast({ text: copy.saved, tone: "success" });
  }

  return (
    <div className="admin-workspace__content admin-settings-page">
      <div className="admin-workspace__header">
        <div>
          <h1 className="admin-workspace__title" id="admin-settings-title">
            {copy.title}
          </h1>
        </div>
      </div>

      <AdminToast toast={toast} onDismiss={() => setToast(null)} />

      {problem ? (
        <p className="admin-status admin-status--error" role="alert">
          {problem}
        </p>
      ) : null}

      <p className="admin-note">
        {settings?.updatedAt && settings.updatedBy
          ? copy.updatedAt
              .replace("{time}", formatDateTime(settings.updatedAt))
              .replace("{name}", settings.updatedBy.name)
          : copy.never}
      </p>

      {state === "loading" ? (
        <p className="admin-status" role="status">
          {adminShared.loading}
        </p>
      ) : null}

      {state === "error" ? (
        <Card variant="notice">
          <p>{problem || adminShared.loadFailed}</p>
          <Button onClick={() => void load()}>{adminShared.reload}</Button>
        </Card>
      ) : null}

      {state === "ready" ? (
        <Card className="admin-panel">
          <form method="post" className="admin-form" onSubmit={submit} aria-label={copy.title}>
            <h2 className="admin-panel__title">{copy.calendar.title}</h2>
            <div className="admin-form__grid">
              <label className="field">
                <span className="field__label">{copy.calendar.label}</span>
                <input
                  className="field__input"
                  type="date"
                  value={draft.semesterStartDate ?? ""}
                  onChange={(event) => {
                    const { value } = event.currentTarget;
                    setDraft((current) => ({
                      ...current,
                      semesterStartDate: value || null,
                    }));
                  }}
                />
              </label>
            </div>
            <div className="admin-section">
              <p className="admin-note">{copy.calendar.hint}</p>
              <p className="admin-note">{copy.calendar.fallbackHint}</p>
            </div>

            <h2 className="admin-panel__title">{copy.stats.title}</h2>
            <div className="admin-checkrow">
              <label>
                <input
                  className="admin-check"
                  type="checkbox"
                  checked={draft.publicRepairStatsEnabled}
                  onChange={(event) => {
                    const { checked } = event.currentTarget;
                    setDraft((current) => ({
                      ...current,
                      publicRepairStatsEnabled: checked,
                      publicRepairStatsDetailEnabled:
                        current.publicRepairStatsDetailEnabled && checked,
                    }));
                  }}
                />
                {copy.stats.enabled}
              </label>
            </div>
            <p className="admin-note">{copy.stats.enabledHint}</p>
            <div className="admin-checkrow">
              <label>
                <input
                  className="admin-check"
                  type="checkbox"
                  disabled={!draft.publicRepairStatsEnabled}
                  checked={draft.publicRepairStatsDetailEnabled}
                  onChange={(event) => {
                    const { checked } = event.currentTarget;
                    setDraft((current) => ({
                      ...current,
                      publicRepairStatsDetailEnabled: checked,
                    }));
                  }}
                />
                {copy.stats.detail}
              </label>
            </div>
            <p className="admin-note">{copy.stats.detailHint}</p>

            <h2 className="admin-panel__title">{copy.rankings.title}</h2>
            <div className="admin-checkrow">
              <label>
                <input
                  className="admin-check"
                  type="checkbox"
                  checked={draft.publicRankingsEnabled}
                  onChange={(event) => {
                    const { checked } = event.currentTarget;
                    setDraft((current) => ({ ...current, publicRankingsEnabled: checked }));
                  }}
                />
                {copy.rankings.enabled}
              </label>
            </div>
            <p className="admin-note">{copy.rankings.enabledHint}</p>

            <h2 className="admin-panel__title">{copy.display.title}</h2>
            <div className="admin-form__grid">
              <label className="field">
                <span className="field__label">{copy.display.title}</span>
                <select
                  className="field__input"
                  value={draft.rankingDisplayName}
                  disabled={!draft.publicRankingsEnabled}
                  onChange={(event) => {
                    const { value } = event.currentTarget;
                    setDraft((current) => ({
                      ...current,
                      rankingDisplayName: value as RankingMode,
                    }));
                  }}
                >
                  {RankingDisplayNameMode.map((mode) => (
                    <option key={mode} value={mode}>
                      {copy.display.modeLabels[mode]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="admin-note">{copy.display.hint}</p>

            <div className="signup__actions">
              <Button type="submit" variant="solid" icon="check" disabled={busy}>
                {busy ? adminShared.submitting : copy.submit}
              </Button>
            </div>
          </form>
        </Card>
      ) : null}
    </div>
  );
}

/** 设置时间精确到分钟即可，不需要秒。 */
function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
    .format(new Date(iso))
    .replace(/\//g, "-");
}
