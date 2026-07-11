import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

const DEFAULT_VIEWPORT_WIDTH = 750;
const DEFAULT_VIEWPORT_HEIGHT = 1334;
const DEFAULT_COUNT = 4;
const GLOBAL_CONTROL_HEIGHT = 64;
const INPUT_ROW_HEIGHT = 38;
const ACTION_ROW_HEIGHT = 36;
const PANE_CONTROL_HEIGHT = INPUT_ROW_HEIGHT + ACTION_ROW_HEIGHT;
const GAP = 12;
const MAX_HISTORY_ITEMS = 80;
const URL_HISTORY_KEY = "multi-webview-tester:url-history";
const WEBVIEW_INVOKE_TIMEOUT_MS = 15000;

const MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) " +
  "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 " +
  "Mobile/15E148 Safari/604.1";

type PaneStatus = "idle" | "creating" | "loaded" | "closed" | `error: ${string}`;

type Pane = {
  id: number;
  label: string;
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
  hasWebview: boolean;
  status: PaneStatus;
};

function normalizeUrl(input: string): string {
  const value = input.trim();
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value;
  return `http://${value}`;
}

function loadUrlHistory(): string[] {
  try {
    const raw = window.localStorage.getItem(URL_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch (error) {
    console.error("load url history failed", error);
    return [];
  }
}

function saveUrlHistory(history: string[]) {
  try {
    window.localStorage.setItem(URL_HISTORY_KEY, JSON.stringify(history.slice(0, MAX_HISTORY_ITEMS)));
  } catch (error) {
    console.error("save url history failed", error);
  }
}

function createPane(id: number, width: number, height: number): Pane {
  return {
    id,
    label: `pane-${id}`,
    url: "",
    x: 0,
    y: 0,
    width,
    height,
    hasWebview: false,
    status: "idle",
  };
}

function layoutPanes(panes: Pane[], viewportWidth: number, viewportHeight: number): Pane[] {
  return panes.map((pane, index) => ({
    ...pane,
    x: GAP + index * (viewportWidth + GAP),
    y: GLOBAL_CONTROL_HEIGHT + GAP,
    width: viewportWidth,
    height: viewportHeight,
  }));
}

function initialPanes() {
  return layoutPanes(
    Array.from({ length: DEFAULT_COUNT }, (_, index) =>
      createPane(index, DEFAULT_VIEWPORT_WIDTH, DEFAULT_VIEWPORT_HEIGHT),
    ),
    DEFAULT_VIEWPORT_WIDTH,
    DEFAULT_VIEWPORT_HEIGHT,
  );
}

function filteredHistory(history: string[], input: string): string[] {
  const query = input.trim().toLowerCase();
  const matches = query
    ? history.filter((item) => item.toLowerCase().includes(query))
    : history;

  return matches.slice(0, 12);
}

async function invokeWithTimeout(command: string, args: Record<string, unknown>, timeoutMs = WEBVIEW_INVOKE_TIMEOUT_MS) {
  let timeoutId = 0;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = window.setTimeout(() => {
      reject(new Error(`${command} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([invoke(command, args), timeout]);
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export default function App() {
  const [viewportWidth, setViewportWidth] = useState(DEFAULT_VIEWPORT_WIDTH);
  const [viewportHeight, setViewportHeight] = useState(DEFAULT_VIEWPORT_HEIGHT);
  const [paneCount, setPaneCount] = useState(DEFAULT_COUNT);
  const [panes, setPanes] = useState<Pane[]>(initialPanes);
  const [urlHistory, setUrlHistory] = useState<string[]>(loadUrlHistory);
  const [focusedUrlPaneId, setFocusedUrlPaneId] = useState<number | null>(null);
  const panesRef = useRef(panes);
  const startedRef = useRef(false);

  function updatePanes(updater: Pane[] | ((current: Pane[]) => Pane[])) {
    setPanes((current) => {
      const next = typeof updater === "function" ? updater(current) : updater;
      panesRef.current = next;
      return next;
    });
  }

  function rememberUrl(url: string) {
    const normalizedUrl = normalizeUrl(url);
    if (!normalizedUrl) return;

    setUrlHistory((current) => {
      const next = [normalizedUrl, ...current.filter((item) => item !== normalizedUrl)].slice(
        0,
        MAX_HISTORY_ITEMS,
      );
      saveUrlHistory(next);
      return next;
    });
  }

  function setPaneStatus(id: number, status: PaneStatus, hasWebview?: boolean) {
    updatePanes((current) =>
      current.map((pane) =>
        pane.id === id
          ? {
              ...pane,
              status,
              hasWebview: hasWebview ?? pane.hasWebview,
            }
          : pane,
      ),
    );
  }

  const contentSize = useMemo(
    () => ({
      width: GAP + panes.length * (viewportWidth + GAP),
      height: GLOBAL_CONTROL_HEIGHT + GAP + PANE_CONTROL_HEIGHT + viewportHeight + GAP,
    }),
    [panes.length, viewportHeight, viewportWidth],
  );

  async function closePaneWebview(label: string) {
    await invokeWithTimeout("close_pane_webview", { label });
  }

  async function createPaneWebview(pane: Pane, url = pane.url) {
    const normalizedUrl = normalizeUrl(url);
    if (!normalizedUrl) {
      setPaneStatus(pane.id, "idle", false);
      return;
    }

    setPaneStatus(pane.id, "creating", false);

    try {
      await invokeWithTimeout("create_pane_webview", {
        label: pane.label,
        url: normalizedUrl,
        x: pane.x,
        y: pane.y + PANE_CONTROL_HEIGHT,
        width: pane.width,
        height: pane.height,
        userAgent: MOBILE_UA,
      });

      rememberUrl(normalizedUrl);
      updatePanes((current) =>
        current.map((item) =>
          item.id === pane.id
            ? { ...item, url: normalizedUrl, status: "loaded", hasWebview: true }
            : item,
        ),
      );
    } catch (error) {
      console.error("create_pane_webview failed", { pane, error });
      setPaneStatus(pane.id, `error: ${String(error)}`, false);
    }
  }

  async function goToPane(id: number) {
    const pane = panesRef.current.find((item) => item.id === id);
    if (!pane) return;

    const normalizedUrl = normalizeUrl(pane.url);
    if (!normalizedUrl) {
      setPaneStatus(id, "idle");
      return;
    }

    if (!pane.hasWebview) {
      await createPaneWebview(pane, normalizedUrl);
      return;
    }

    try {
      await invokeWithTimeout("navigate_pane_webview", { label: pane.label, url: normalizedUrl });
      rememberUrl(normalizedUrl);
      updatePanes((current) =>
        current.map((item) =>
          item.id === id ? { ...item, url: normalizedUrl, status: "loaded", hasWebview: true } : item,
        ),
      );
    } catch (error) {
      console.error("navigate_pane_webview failed", { pane, error });
      setPaneStatus(id, `error: ${String(error)}`, false);
      await createPaneWebview({ ...pane, hasWebview: false }, normalizedUrl);
    }
  }

  async function reloadPane(id: number) {
    const pane = panesRef.current.find((item) => item.id === id);
    if (!pane) return;

    if (!pane.hasWebview) {
      await createPaneWebview(pane);
      return;
    }

    try {
      await invokeWithTimeout("reload_pane_webview", { label: pane.label });
      setPaneStatus(id, "loaded", true);
    } catch (error) {
      console.error("reload_pane_webview failed", { pane, error });
      setPaneStatus(id, `error: ${String(error)}`, false);
    }
  }

  async function closePane(id: number) {
    const pane = panesRef.current.find((item) => item.id === id);
    if (!pane) return;

    try {
      await closePaneWebview(pane.label);
      setPaneStatus(id, "closed", false);
    } catch (error) {
      console.error("close_pane_webview failed", { pane, error });
      setPaneStatus(id, `error: ${String(error)}`, pane.hasWebview);
    }
  }

  async function applyLayout(nextCount = paneCount, nextWidth = viewportWidth, nextHeight = viewportHeight) {
    const count = Math.max(1, Math.min(8, Math.floor(nextCount || 1)));
    const current = panesRef.current;
    const removed = current.slice(count);
    const kept = Array.from({ length: count }, (_, index) => current[index] ?? createPane(index, nextWidth, nextHeight));
    const nextPanes = layoutPanes(kept, nextWidth, nextHeight);

    setPaneCount(count);
    setViewportWidth(nextWidth);
    setViewportHeight(nextHeight);
    updatePanes(nextPanes);

    await Promise.all(
      removed.map(async (pane) => {
        try {
          await closePaneWebview(pane.label);
        } catch (error) {
          console.error("close_pane_webview failed for removed pane", { pane, error });
        }
      }),
    );

    await Promise.all(
      nextPanes.map(async (pane) => {
        if (!pane.hasWebview) return;

        try {
          await invokeWithTimeout("set_pane_webview_bounds", {
            label: pane.label,
            x: pane.x,
            y: pane.y + PANE_CONTROL_HEIGHT,
            width: pane.width,
            height: pane.height,
          });
          setPaneStatus(pane.id, "loaded", true);
        } catch (error) {
          console.error("set_pane_webview_bounds failed", { pane, error });
          setPaneStatus(pane.id, `error: ${String(error)}`, false);
        }
      }),
    );
  }

  async function openDevtools(pane: Pane) {
    try {
      await invokeWithTimeout("open_pane_devtools", { label: pane.label });
    } catch (error) {
      console.error("open_pane_devtools failed", { pane, error });
      setPaneStatus(pane.id, `error: ${String(error)}`, pane.hasWebview);
    }
  }

  function handleUrlChange(id: number, url: string) {
    updatePanes((current) => current.map((pane) => (pane.id === id ? { ...pane, url } : pane)));
  }

  function handlePaneCountChange(value: number) {
    const count = Math.max(1, Math.min(8, Math.floor(value || 1)));
    setPaneCount(count);
    void applyLayout(count).catch((error) => console.error("applyLayout failed", error));
  }

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void applyLayout(DEFAULT_COUNT).catch((error) => console.error("initial layout failed", error));

    return () => {
      for (const pane of panesRef.current) {
        void closePaneWebview(pane.label).catch((error) =>
          console.error("close_pane_webview failed during cleanup", { pane, error }),
        );
      }
    };
  }, []);

  return (
    <main className="app" style={{ minWidth: contentSize.width, minHeight: contentSize.height }}>
      <section className="global-controls">
        <label>
          Viewport W
          <input
            type="number"
            min={200}
            value={viewportWidth}
            onChange={(event) => setViewportWidth(Number(event.target.value))}
          />
        </label>
        <label>
          Viewport H
          <input
            type="number"
            min={200}
            value={viewportHeight}
            onChange={(event) => setViewportHeight(Number(event.target.value))}
          />
        </label>
        <label>
          Panes
          <input
            type="number"
            min={1}
            max={8}
            value={paneCount}
            onChange={(event) => handlePaneCountChange(Number(event.target.value))}
          />
        </label>
        <button
          onClick={() =>
            applyLayout(paneCount, viewportWidth, viewportHeight).catch((error) =>
              console.error("applyLayout failed", error),
            )
          }
        >
          Apply Layout
        </button>
      </section>

      {panes.map((pane) => {
        const suggestionsId = `url-history-${pane.id}`;
        const suggestions = filteredHistory(urlHistory, pane.url);
        const showSuggestions = focusedUrlPaneId === pane.id && suggestions.length > 0;

        return (
          <section
            className="pane-controls"
            key={pane.id}
            style={{
              left: pane.x,
              top: pane.y,
              width: pane.width,
              height: PANE_CONTROL_HEIGHT,
            }}
          >
            <div className="pane-input-row">
              <input
                className="pane-url"
                value={pane.url}
                autoComplete="off"
                aria-autocomplete="list"
                aria-controls={suggestionsId}
                aria-expanded={showSuggestions}
                onFocus={() => setFocusedUrlPaneId(pane.id)}
                onBlur={() => setFocusedUrlPaneId(null)}
                onChange={(event) => handleUrlChange(pane.id, event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    void goToPane(pane.id).catch((error) => console.error("go failed", error));
                  }
                }}
              />
              {showSuggestions && (
                <ul className="url-suggestions" id={suggestionsId} role="listbox">
                  {suggestions.map((item) => (
                    <li key={item} role="option">
                      <button
                        type="button"
                        title={item}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => {
                          handleUrlChange(pane.id, item);
                          setFocusedUrlPaneId(null);
                        }}
                      >
                        {item}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="pane-action-row">
              <strong>Pane {pane.id + 1}</strong>
              <button onClick={() => goToPane(pane.id).catch((error) => console.error("go failed", error))}>
                Go
              </button>
              <button
                onClick={() => reloadPane(pane.id).catch((error) => console.error("reload failed", error))}
              >
                Reload
              </button>
              <button onClick={() => closePane(pane.id).catch((error) => console.error("close failed", error))}>
                Close
              </button>
              <button onClick={() => openDevtools(pane)}>DevTools</button>
              <span className={pane.status.startsWith("error:") ? "pane-status error" : "pane-status"}>
                {pane.status}
              </span>
            </div>
          </section>
        );
      })}
    </main>
  );
}
