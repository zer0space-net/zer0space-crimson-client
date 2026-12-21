// The look, SHARED with the zer0space dashboard and Music, same as the accent in
// theme.ts: one origin, one localStorage key. "serious" (the default) is the flat
// grey-black UI; "color" is the original one with starfield, accent and May.
// The dashboard owns the key (static/js/boot.js); the values must match it.
import { useSyncExternalStore } from "react";

const STYLE_KEY = "zs-style";

export type Style = "serious" | "color";

const listeners = new Set<() => void>();

// Anything but an explicit "color" is the default, including a missing value.
function parse(value: string | null): Style {
  return value === "color" ? "color" : "serious";
}

function currentStyle(): Style {
  return parse(document.documentElement.getAttribute("data-style"));
}

function applyStyle(style: Style): void {
  document.documentElement.setAttribute("data-style", style);
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (icon) {
    icon.href = icon.href.replace(
      /favicon(-serious)?\.svg$/,
      style === "color" ? "favicon.svg" : "favicon-serious.svg",
    );
  }
  listeners.forEach((notify) => notify());
}

export function setStyle(style: Style): void {
  try {
    localStorage.setItem(STYLE_KEY, style);
  } catch {
    /* ignore */
  }
  applyStyle(style);
}

// Apply the stored style before first render, and follow changes made in another
// tab (`storage` never fires in the tab that wrote the value).
export function initStyle(): void {
  try {
    applyStyle(parse(localStorage.getItem(STYLE_KEY)));
  } catch {
    applyStyle("serious");
  }
  window.addEventListener("storage", (event) => {
    if (event.key === STYLE_KEY) applyStyle(parse(event.newValue));
  });
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

export function useStyle(): Style {
  return useSyncExternalStore(subscribe, currentStyle);
}
