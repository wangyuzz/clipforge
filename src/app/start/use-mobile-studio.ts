import { useSyncExternalStore } from "react";

type Section = "home" | "discover" | "works" | "me" | "create";
type Layer = "preview" | "remix";
const mobile = "(width < 48rem)";
const changed = "clipforge:navigate";

function subscribe(update: () => void) {
  const query = window.matchMedia(mobile);
  query.addEventListener("change", update);
  window.addEventListener("popstate", update);
  window.addEventListener("hashchange", update);
  window.addEventListener(changed, update);
  return () => {
    query.removeEventListener("change", update);
    window.removeEventListener("popstate", update);
    window.removeEventListener("hashchange", update);
    window.removeEventListener(changed, update);
  };
}

function snapshot() {
  if (!window.matchMedia(mobile).matches) return null;
  const { hash, search } = window.location;
  if (hash.startsWith("#studio/")) return hash.slice(8);
  return new URLSearchParams(search).has("productId") ? "create" : "home";
}

// Store navigation only. Drafts, uploaded images and account data stay off the URL.
export function useMobileStudio() {
  const route = useSyncExternalStore(subscribe, snapshot, () => null);
  if (route === null) return null;
  const [page, layer, id] = route.split("/");
  const section: Section = page === "discover" || page === "works" || page === "me" || page === "create"
    ? page : "home";

  function go(next: Section, view?: Layer, templateId?: string, replace = false) {
    const hash = "#studio/" + next + (view ? "/" + view + "/" + templateId : "");
    if (replace) window.history.replaceState(null, "", hash);
    else if (hash !== window.location.hash) {
      const fromPreview = layer === "preview" && window.history.state?.studio === true;
      window.history.pushState({ studio: true, fromPreview }, "", hash);
    }
    window.dispatchEvent(new Event(changed));
    if (!view) window.scrollTo(0, 0);
  }

  function back() {
    if (window.history.state?.studio) window.history.back();
    else go(layer ? section : "home", undefined, undefined, true);
  }

  function switchTemplate() {
    if (window.history.state?.fromPreview) window.history.go(-2);
    else go(section, undefined, undefined, true);
  }

  return { section, layer, id, go, back, switchTemplate };
}

export type MobileStudio = NonNullable<ReturnType<typeof useMobileStudio>>;
