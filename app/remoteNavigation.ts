import { useEffect } from "react";

const targets = 'button:enabled, a[href], input:enabled, select:enabled, textarea:enabled, summary, [tabindex="0"]';

function focus(target: HTMLElement) {
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export function useRemoteNavigation() {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      const current = document.activeElement as HTMLElement;
      const modal = document.querySelector<HTMLDialogElement>("dialog[open]");
      if (modal && (event.keyCode === 10009 || event.keyCode === 461 || event.key === "BrowserBack")) {
        event.preventDefault();
        if (modal.dispatchEvent(new Event("cancel", { cancelable: true }))) modal.close();
        return;
      }
      const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
      if (!horizontal && event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      if (current.matches("select, textarea, input[type=range]") || (horizontal && current.matches("input"))) return;
      const direction = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
      const root = modal || document.body;
      if (current === document.body || !root.contains(current)) {
        const first = root.querySelector<HTMLElement>(".hero .primary, nav .current, button:enabled");
        if (first) { event.preventDefault(); focus(first); }
        return;
      }
      const shelf = current.closest('.shelf[data-expanded="false"] .rail, .watchList:not(.watchGrid), .faces');
      if (horizontal && shelf && !current.matches(".save")) {
        const cards = Array.from(shelf.querySelectorAll<HTMLElement>(".card, .watchTile, .performer"));
        const next = cards[cards.indexOf(current) + direction];
        if (next) { event.preventDefault(); focus(next); return; }
      }
      const start = current.getBoundingClientRect();
      const activePlayer = current.closest(".wcScreen");
      const scope = activePlayer?.matches(':fullscreen, [data-view="wide"]') ? activePlayer : root;
      let best: HTMLElement | undefined;
      let distance = Infinity;
      for (const item of scope.querySelectorAll<HTMLElement>(targets)) {
        if (item === current || item.closest('[hidden], [inert], .wcQuiet .wcPanel')) continue;
        const rect = item.getBoundingClientRect();
        if (!rect.width || !rect.height || getComputedStyle(item).visibility === "hidden") continue;
        const dx = (rect.left + rect.right - start.left - start.right) / 2;
        const dy = (rect.top + rect.bottom - start.top - start.bottom) / 2;
        const forward = (horizontal ? dx : dy) * direction;
        if (forward < 4) continue;
        const offset = Math.abs(horizontal ? dy : dx);
        const score = forward + offset * 2.4;
        if (score < distance) { best = item; distance = score; }
      }
      if (best) { event.preventDefault(); focus(best); }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}
