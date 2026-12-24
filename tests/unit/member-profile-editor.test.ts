import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setImmediate } from "node:timers/promises";

import { clientDom, element, elements, mountClient, React, text } from "../support/react-client";
import { MEMBER_PROFILE_UPDATED_EVENT, memberCopy } from "../../src/config/member";
import type { MemberSelfProfile } from "../../src/types/contracts";

type Deferred = { url: string; body?: unknown; resolve: (response: Response) => void };

/** 展开无状态子组件，便于在无 DOM 环境的单测里断言真实渲染结果。 */
function expand(node: ReactNode): ReactNode {
  if (Array.isArray(node)) {
    return node.flatMap((child) => {
      const expanded = expand(child);
      return Array.isArray(expanded) ? expanded : [expanded];
    });
  }
  if (!React.isValidElement(node)) return node;
  const props = node.props as Record<string, unknown>;
  if (typeof node.type === "function") {
    return expand((node.type as unknown as (props: Record<string, unknown>) => ReactNode)(props));
  }
  return React.cloneElement(node, {}, expand(props.children as ReactNode));
}

const PROFILE: MemberSelfProfile = {
  memberProfileId: "profile-1",
  displayName: "小林",
  nickname: "小林",
  realName: "吴瀚霖",
  avatarUrl: null,
  status: "ACTIVE",
  joinedAt: "2026-09-01T00:00:00.000Z",
  roles: ["MEMBER"],
  version: 1,
  qq: "12345678",
  studentId: "20230001",
  className: "计算机 233",
  editableFields: ["nickname", "studentId", "className"],
};

async function mountEditor(t: TestContext, initial: MemberSelfProfile) {
  const dom = clientDom();
  const requests: Deferred[] = [];
  const changes: MemberSelfProfile[] = [];
  let updatedEvents = 0;
  dom.window.addEventListener(MEMBER_PROFILE_UPDATED_EVENT, () => {
    updatedEvents += 1;
  });
  t.mock.method(
    globalThis,
    "fetch",
    (input: unknown, init?: { body?: string }) =>
      new Promise<Response>((resolve) => {
        requests.push({
          url: String(input),
          body: init?.body ? (JSON.parse(init.body) as unknown) : undefined,
          resolve,
        });
      }),
  );
  const { MemberProfileEditor } = await import("../../src/components/member/MemberProfileEditor");
  let profile = initial;
  const mounted = mountClient(t, () =>
    MemberProfileEditor({
      profile,
      onProfileChange: (next) => {
        profile = next;
        changes.push(next);
      },
    }),
  );
  t.after(() => {
    mounted.unmount();
    dom.restore();
  });
  const view = () => expand(mounted.view());
  view();
  return {
    view,
    requests,
    changes,
    updatedEvents: () => updatedEvents,
  };
}

function buttonByText(tree: ReactNode, label: string) {
  return element(
    tree,
    (item) => item.type === "button" && text(item.props.children as ReactNode) === label,
  );
}

function inputs(tree: ReactNode) {
  return elements(tree, (item) => item.type === "input");
}

function inputById(tree: ReactNode, id: string) {
  return element(tree, (item) => item.type === "input" && item.props.id === id);
}

test("基本资料默认折叠展示文本，不渲染输入框和保存按钮", async (t) => {
  const { view } = await mountEditor(t, PROFILE);
  const tree = view();

  assert.equal(inputs(tree).length, 0);
  assert.equal(elements(tree, (item) => item.type === "form").length, 0);
  const all = text(tree);
  assert.ok(all.includes(memberCopy.profile.fieldStudentId));
  assert.ok(all.includes("20230001"));
  assert.ok(all.includes(memberCopy.profile.fieldClassName));
  assert.ok(all.includes("计算机 233"));
  assert.ok(all.includes("小林"));
  assert.equal(all.includes(memberCopy.profile.saveChanges), false);

  const edit = buttonByText(tree, memberCopy.profile.editAction);
  assert.equal(edit.props["aria-controls"], "member-basic-info");
  assert.equal(edit.props["aria-expanded"], false);
  assert.equal(edit.props.disabled, false);
});

test("点击编辑展开行内表单，取消放弃草稿并恢复展示态", async (t) => {
  const { view, requests } = await mountEditor(t, PROFILE);

  (buttonByText(view(), memberCopy.profile.editAction).props.onClick as () => void)();
  let tree = view();
  assert.equal(inputs(tree).length, 3);
  assert.equal(elements(tree, (item) => item.type === "form").length, 1);
  assert.equal(buttonByText(tree, memberCopy.profile.saveChanges).props.disabled, true);
  assert.equal(buttonByText(tree, memberCopy.common.cancel).props.disabled, false);
  const editingButton = buttonByText(tree, memberCopy.profile.editAction);
  assert.equal(editingButton.props["aria-expanded"], true);
  assert.equal(editingButton.props.disabled, true);

  (inputById(tree, "member-nickname").props.onChange as (event: unknown) => void)({
    target: { value: "未保存昵称" },
  });
  tree = view();
  assert.equal(buttonByText(tree, memberCopy.profile.saveChanges).props.disabled, false);
  assert.ok(text(tree).includes(memberCopy.profile.saveChanges));

  (buttonByText(tree, memberCopy.common.cancel).props.onClick as () => void)();
  tree = view();
  assert.equal(inputs(tree).length, 0);
  assert.ok(text(tree).includes("小林"));
  assert.equal(text(tree).includes("未保存昵称"), false);
  assert.equal(requests.length, 0, "取消不能触发保存请求");
  assert.equal(buttonByText(tree, memberCopy.profile.editAction).props["aria-expanded"], false);
});

test("保存失败保留编辑态与输入，在途重复提交不会发第二次请求", async (t) => {
  const { view, requests } = await mountEditor(t, PROFILE);

  (buttonByText(view(), memberCopy.profile.editAction).props.onClick as () => void)();
  let tree = view();
  (inputById(tree, "member-nickname").props.onChange as (event: unknown) => void)({
    target: { value: "新昵称" },
  });
  tree = view();
  const form = element(tree, (item) => item.type === "form");
  const submit = form.props.onSubmit as (event: { preventDefault: () => void }) => void;
  submit({ preventDefault: () => {} });
  assert.equal(requests.length, 1);
  // 请求在途时再次提交必须被挡住
  submit({ preventDefault: () => {} });
  assert.equal(requests.length, 1);

  requests.shift()!.resolve(
    Response.json({
      success: false,
      error: { code: "VALIDATION_FAILED", fieldErrors: { nickname: ["昵称格式不正确"] } },
    }),
  );
  await setImmediate();
  tree = view();
  assert.equal(inputs(tree).length, 3, "保存失败必须保持在编辑态");
  assert.equal(inputById(tree, "member-nickname").props.value, "新昵称", "失败后不能丢用户输入");
  assert.ok(text(tree).includes("昵称格式不正确"));
});

test("保存成功更新展示、自动收起、提示成功并同步父级资料", async (t) => {
  const { view, requests, changes, updatedEvents } = await mountEditor(t, PROFILE);

  (buttonByText(view(), memberCopy.profile.editAction).props.onClick as () => void)();
  let tree = view();
  (inputById(tree, "member-nickname").props.onChange as (event: unknown) => void)({
    target: { value: "新昵称" },
  });
  tree = view();
  (element(tree, (item) => item.type === "form").props.onSubmit as (event: { preventDefault: () => void }) => void)({
    preventDefault: () => {},
  });
  const nextProfile: MemberSelfProfile = { ...PROFILE, nickname: "新昵称", version: 2 };
  assert.deepEqual(requests[0]!.body, { nickname: "新昵称", version: 1 }, "只提交脏字段与版本号");
  requests.shift()!.resolve(
    Response.json({ success: true, data: { profile: nextProfile, version: 2 } }),
  );
  await setImmediate();
  tree = view();

  assert.equal(inputs(tree).length, 0, "保存成功应自动收起编辑区");
  assert.ok(text(tree).includes("新昵称"));
  assert.ok(text(tree).includes(memberCopy.profile.saved));
  assert.equal(changes.length, 1);
  assert.equal(changes[0].version, 2);
  assert.equal(updatedEvents(), 1, "保存成功后应通知账号菜单刷新展示名");
});

test("历史空白学号 / 班级只改昵称时不提交未改动字段", async (t) => {
  const blank: MemberSelfProfile = { ...PROFILE, studentId: null, className: null };
  const { view, requests } = await mountEditor(t, blank);
  (buttonByText(view(), memberCopy.profile.editAction).props.onClick as () => void)();
  let tree = view();
  (inputById(tree, "member-nickname").props.onChange as (event: unknown) => void)({
    target: { value: "只改昵称" },
  });
  tree = view();
  (element(tree, (item) => item.type === "form").props.onSubmit as (event: { preventDefault: () => void }) => void)({
    preventDefault: () => {},
  });
  assert.deepEqual(requests[0]!.body, { nickname: "只改昵称", version: 1 });
  requests.shift()!.resolve(
    Response.json({
      success: true,
      data: { profile: { ...blank, nickname: "只改昵称", version: 2 }, version: 2 },
    }),
  );
  await setImmediate();
  tree = view();
  assert.equal(inputs(tree).length, 0);
  assert.ok(text(tree).includes("只改昵称"));
});

test("版本冲突保留编辑态与草稿并展示冲突提示", async (t) => {
  const { view, requests } = await mountEditor(t, PROFILE);
  (buttonByText(view(), memberCopy.profile.editAction).props.onClick as () => void)();
  let tree = view();
  (inputById(tree, "member-nickname").props.onChange as (event: unknown) => void)({
    target: { value: "冲突昵称" },
  });
  tree = view();
  (element(tree, (item) => item.type === "form").props.onSubmit as (event: { preventDefault: () => void }) => void)({
    preventDefault: () => {},
  });
  requests.shift()!.resolve(
    Response.json({ success: false, error: { code: "MEMBER_PROFILE_VERSION_CONFLICT" } }),
  );
  await setImmediate();
  tree = view();
  assert.equal(inputs(tree).length, 3, "冲突后仍保持编辑态");
  assert.equal(inputById(tree, "member-nickname").props.value, "冲突昵称");
  assert.ok(text(tree).includes(memberCopy.profile.conflict));
});

test("客户端校验失败不发请求，并按 Esc 可取消编辑", async (t) => {
  const { view, requests } = await mountEditor(t, PROFILE);

  (buttonByText(view(), memberCopy.profile.editAction).props.onClick as () => void)();
  let tree = view();
  (inputById(tree, "member-student-id").props.onChange as (event: unknown) => void)({
    target: { value: "   " },
  });
  tree = view();
  (element(tree, (item) => item.type === "form").props.onSubmit as (event: { preventDefault: () => void }) => void)({
    preventDefault: () => {},
  });
  tree = view();
  assert.equal(requests.length, 0);
  assert.ok(text(tree).includes(memberCopy.profile.studentIdRequired));
  assert.equal(inputs(tree).length, 3);

  (element(tree, (item) => item.type === "form").props.onKeyDown as (event: unknown) => void)({
    key: "Escape",
    preventDefault: () => {},
  });
  tree = view();
  assert.equal(inputs(tree).length, 0);
});

test("维修概览时长拆成大数字与小单位，异常值仍回退占位", async () => {
  const { MemberMetrics } = await import("../../src/components/member/MemberMetrics");
  const available = (value: number) => ({ status: "AVAILABLE" as const, value });
  const renderDuration = (minutes: number) =>
    renderToStaticMarkup(
      React.createElement(MemberMetrics, {
        summary: {
          totalApprovedCount: available(8),
          yearApprovedCount: available(8),
          monthApprovedCount: available(0),
          totalApprovedDurationMinutes: available(minutes),
          source: "M5_ANALYTICS" as const,
          generatedAt: "2026-12-24T00:00:00.000Z",
        },
      }),
    );
  const html = renderDuration(1045);
  assert.ok(html.includes("member-metric__part"));
  assert.ok(html.includes(">17<") && html.includes("小时"));
  assert.ok(html.includes(">25<") && html.includes("分钟"));
  assert.equal(html.includes("17 小时 25 分钟"), false);
  assert.ok(renderDuration(60).includes('>1<span class="member-metric__unit">小时'));
  assert.ok(renderDuration(0).includes('>0<span class="member-metric__unit">分钟'));
  assert.ok(renderDuration(Number.NaN).includes(">—<"));
  assert.equal(renderDuration(Number.NaN).includes("NaN"), false);
  assert.ok(renderDuration(-5).includes(">—<"));
  assert.equal(renderDuration(-5).includes("-5"), false);
});
