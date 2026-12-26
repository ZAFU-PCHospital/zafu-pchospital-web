"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

/** 锚定在按钮旁的轻量浮层（筛选等短表单）；不遮挡整张表，点外/Esc 关闭。 */
export function AdminPopover({
  anchorRef,
  id,
  title,
  subtitle,
  wide = false,
  onClose,
  children,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  id?: string;
  title: string;
  subtitle?: string;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const focusedRef = useRef(false);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  });
  const close = useCallback(() => onCloseRef.current(), []);

  const place = useCallback(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!anchor || !panel) return;
    const r = anchor.getBoundingClientRect();
    const pr = panel.getBoundingClientRect();
    const margin = 8;
    const left = Math.min(
      Math.max(margin, r.right - pr.width),
      window.innerWidth - pr.width - margin,
    );
    const below = r.bottom + margin;
    const top =
      below + pr.height <= window.innerHeight - margin
        ? below
        : Math.max(margin, r.top - pr.height - margin);
    setPosition((current) =>
      current?.top === top && current.left === left ? current : { top, left },
    );
  }, [anchorRef]);

  useLayoutEffect(() => {
    place();
    const update = () => place();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    const panel = panelRef.current;
    const observer =
      panel && typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    if (panel) observer?.observe(panel);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      observer?.disconnect();
    };
  }, [place]);

  useLayoutEffect(() => {
    if (!position || focusedRef.current) return;
    focusedRef.current = true;
    panelRef.current?.focus({ preventScroll: true });
  }, [position]);

  useEffect(() => {
    const panel = panelRef.current;
    const anchor = anchorRef.current;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (panel?.contains(target) || anchor?.contains(target)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      if (anchor?.isConnected) {
        anchor.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
      }
    };
  }, [anchorRef, close]);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={panelRef}
      id={id}
      className={wide ? "admin-popover admin-popover--wide" : "admin-popover"}
      role="dialog"
      aria-label={title}
      tabIndex={-1}
      style={
        position
          ? { top: position.top, left: position.left }
          : { visibility: "hidden", top: 0, left: 0 }
      }
    >
      <header className="admin-popover__head">
        <h2 className="admin-popover__title">{title}</h2>
        {subtitle ? <p className="admin-popover__lead">{subtitle}</p> : null}
      </header>
      <div className="admin-popover__body">{children}</div>
    </div>,
    document.body,
  );
}
