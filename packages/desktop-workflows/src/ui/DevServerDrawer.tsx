import { useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  DesktopWorkflowClient,
  DetectedDevCommand,
  DevServerEvent,
  DevServerLogLine,
  DevServerState,
  DevServerStatus,
} from "../client.ts";
import {
  CopyIcon,
  DialogHeader,
  ExternalLinkIcon,
  GlobeIcon,
  PlayIcon,
  RotateCwIcon,
  SearchIcon,
  SquareIcon,
  StatusPill,
  TrashIcon,
  XCircleIcon,
  copyTextToClipboard,
  formatTimestamp,
} from "./primitives.tsx";
import { DesktopWorkflowStyles } from "./styles.ts";

export interface DevServerDrawerProps {
  client: DesktopWorkflowClient;
  sessionId: string;
  folderPath: string;
  initialCustomCommand?: string;
  onOpenInCritique?: (url: string) => void;
  onOpenExternal?: (url: string) => void;
  onClose?: () => void;
  includeStyles?: boolean;
}

type StreamFilter = "all" | "stdout" | "stderr";

const STATUS_META: Record<
  DevServerStatus,
  { tone: "neutral" | "starting" | "running" | "fail"; label: string }
> = {
  stopped: { tone: "neutral", label: "Stopped" },
  starting: { tone: "starting", label: "Starting" },
  running: { tone: "running", label: "Running" },
  error: { tone: "fail", label: "Error" },
};

function mergeLogs(current: DevServerLogLine[], incoming: DevServerLogLine[]): DevServerLogLine[] {
  const byId = new Map<number, DevServerLogLine>();
  for (const line of current) byId.set(line.id, line);
  for (const line of incoming) byId.set(line.id, line);
  const merged = [...byId.values()].sort((a, b) => a.id - b.id);
  return merged.length > 5000 ? merged.slice(merged.length - 5000) : merged;
}

export function DevServerDrawer({
  client,
  sessionId,
  folderPath,
  initialCustomCommand = "",
  onOpenInCritique,
  onOpenExternal,
  onClose,
  includeStyles = true,
}: DevServerDrawerProps) {
  const [serverState, setServerState] = useState<DevServerState | null>(null);
  const [detectedCommand, setDetectedCommand] = useState<DetectedDevCommand | null>(null);
  const [customCommand, setCustomCommand] = useState(initialCustomCommand);
  const lastSubmittedCommandRef = useRef(initialCustomCommand.trim());
  const [logs, setLogs] = useState<DevServerLogLine[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [streamFilter, setStreamFilter] = useState<StreamFilter>("all");
  const [busyAction, setBusyAction] = useState<"start" | "stop" | "restart" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedLogs, setCopiedLogs] = useState(false);

  const mountedRef = useRef(true);
  const sawLiveStatusRef = useRef(false);
  const clearedRef = useRef(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const logContainerRef = useRef<HTMLDivElement>(null);
  const customCommandId = useId();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    sawLiveStatusRef.current = false;
    clearedRef.current = false;
    setServerState(null);
    setLogs([]);
    setActionError(null);

    const handleEvent = (event: DevServerEvent) => {
      if (cancelled) return;
      if (event.kind === "status") {
        sawLiveStatusRef.current = true;
        setServerState(event.state);
      } else if (event.kind === "url-detected") {
        setServerState((current) => {
          if (current !== null) {
            return { ...current, url: event.url };
          }
          return {
            sessionId,
            folderPath,
            status: "running",
            url: event.url,
            pid: null,
            command: null,
            exitCode: null,
            signal: null,
            error: null,
            startedAt: event.timestamp,
            stoppedAt: null,
          };
        });
      } else if (event.kind === "log") {
        setLogs((current) => mergeLogs(current, [event.entry]));
      } else if (event.kind === "exit") {
        setServerState((current) =>
          current === null
            ? null
            : {
                ...current,
                exitCode: event.code,
                signal: event.signal,
                stoppedAt: event.timestamp,
              },
        );
      }
    };

    const unsubscribe = client.subscribeDevServer(sessionId, handleEvent);

    void Promise.all([
      client.getDevServerState(sessionId),
      client.getDevServerLogs(sessionId),
    ])
      .then(([initialState, initialLogs]) => {
        if (cancelled) return;
        if (!sawLiveStatusRef.current && initialState !== null) {
          setServerState(initialState);
        }
        if (!clearedRef.current && initialLogs.length > 0) {
          setLogs((current) => mergeLogs(initialLogs, current));
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setActionError(error instanceof Error ? error.message : "Could not load dev server state.");
        }
      });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [client, sessionId, folderPath]);

  useEffect(() => {
    let cancelled = false;
    void client
      .detectDevServer(folderPath)
      .then((detected) => {
        if (!cancelled) setDetectedCommand(detected);
      })
      .catch(() => {
        if (!cancelled) setDetectedCommand(null);
      });
    return () => {
      cancelled = true;
    };
  }, [client, folderPath]);

  const filteredLogs = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return logs.filter((line) => {
      if (streamFilter === "stdout" && line.stream !== "stdout") return false;
      if (streamFilter === "stderr" && line.stream !== "stderr") return false;
      if (query !== "" && !line.text.toLowerCase().includes(query)) return false;
      return true;
    });
  }, [logs, searchQuery, streamFilter]);

  useEffect(() => {
    const container = logContainerRef.current;
    if (!container) return;
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    if (distanceFromBottom <= 80) {
      container.scrollTop = container.scrollHeight;
    }
  }, [filteredLogs.length]);

  const status: DevServerStatus = serverState?.status ?? "stopped";
  const statusMeta = STATUS_META[status];
  const isActive = status === "starting" || status === "running";
  const detectedUrl = serverState?.url ?? null;
  const trimmedCustomCommand = customCommand.trim();
  const activeCommand = isActive
    ? (serverState?.command?.displayCommand ?? detectedCommand?.displayCommand ?? null)
    : trimmedCustomCommand !== ""
      ? trimmedCustomCommand
      : (serverState?.command?.displayCommand ?? detectedCommand?.displayCommand ?? null);
  const errorText = actionError ?? (status === "error" ? serverState?.error ?? null : null);

  async function handleStart() {
    setBusyAction("start");
    setActionError(null);
    const submitted = customCommand.trim();
    try {
      const next = await client.startDevServer({
        sessionId,
        folderPath,
        customCommand: submitted || undefined,
      });
      if (!mountedRef.current) return;
      lastSubmittedCommandRef.current = submitted;
      sawLiveStatusRef.current = true;
      setServerState(next);
    } catch (error) {
      if (!mountedRef.current) return;
      setActionError(error instanceof Error ? error.message : "Could not start dev server.");
    } finally {
      if (mountedRef.current) setBusyAction(null);
    }
  }

  async function handleStop() {
    setBusyAction("stop");
    setActionError(null);
    try {
      const next = await client.stopDevServer(sessionId);
      if (!mountedRef.current) return;
      sawLiveStatusRef.current = true;
      setServerState(next);
    } catch (error) {
      if (!mountedRef.current) return;
      setActionError(error instanceof Error ? error.message : "Could not stop dev server.");
    } finally {
      if (mountedRef.current) setBusyAction(null);
    }
  }

  async function handleRestart() {
    setBusyAction("restart");
    setActionError(null);
    const submitted = customCommand.trim();
    try {
      const next =
        submitted !== lastSubmittedCommandRef.current
          ? await client.startDevServer({
              sessionId,
              folderPath,
              customCommand: submitted || undefined,
            })
          : await client.restartDevServer(sessionId);
      if (!mountedRef.current) return;
      lastSubmittedCommandRef.current = submitted;
      sawLiveStatusRef.current = true;
      setServerState(next);
    } catch (error) {
      if (!mountedRef.current) return;
      setActionError(error instanceof Error ? error.message : "Could not restart dev server.");
    } finally {
      if (mountedRef.current) setBusyAction(null);
    }
  }

  async function handleCopyLogs() {
    const text = filteredLogs.map((line) => line.text).join("\n");
    const copied = await copyTextToClipboard(text);
    if (!mountedRef.current || !copied) return;
    setCopiedLogs(true);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setCopiedLogs(false);
    }, 1800);
  }

  function handleClearView() {
    clearedRef.current = true;
    setLogs([]);
  }

  function handleOpenInCritique(url: string) {
    if (onOpenInCritique) {
      onOpenInCritique(url);
    } else {
      client.openInCritique?.({ url });
    }
  }

  function handleOpenExternal(url: string) {
    if (onOpenExternal) {
      onOpenExternal(url);
    } else {
      client.openExternal?.(url);
    }
  }

  return (
    <div className="cdw-root">
      {includeStyles && <DesktopWorkflowStyles />}
      <DialogHeader title="Dev server" onClose={onClose} />

      <div className="cdw-page">
        <div className="cdw-row cdw-row-wrap">
          <StatusPill tone={statusMeta.tone} label={statusMeta.label} />
          <div className="cdw-inline">
            {!isActive ? (
              <button
                type="button"
                className="cdw-btn cdw-btn-primary"
                disabled={busyAction !== null}
                onClick={() => void handleStart()}
              >
                <PlayIcon />
                <span>{busyAction === "start" ? "Starting…" : "Start"}</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="cdw-btn"
                  disabled={busyAction !== null}
                  onClick={() => void handleRestart()}
                >
                  <RotateCwIcon />
                  <span>{busyAction === "restart" ? "Restarting…" : "Restart"}</span>
                </button>
                <button
                  type="button"
                  className="cdw-btn"
                  disabled={busyAction !== null}
                  onClick={() => void handleStop()}
                >
                  <SquareIcon />
                  <span>{busyAction === "stop" ? "Stopping…" : "Stop"}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {errorText !== null && (
          <div className="cdw-banner cdw-banner-error" role="alert">
            <XCircleIcon />
            <span>{errorText}</span>
          </div>
        )}

        {detectedUrl !== null && (
          <div className="cdw-url-bar">
            <span className="cdw-url-text">
              <GlobeIcon />
              <span>{detectedUrl}</span>
            </span>
            <div className="cdw-inline">
              <button
                type="button"
                className="cdw-btn cdw-btn-small cdw-btn-primary"
                onClick={() => handleOpenInCritique(detectedUrl)}
              >
                Open in Critique
              </button>
              <button
                type="button"
                className="cdw-btn cdw-btn-small"
                onClick={() => handleOpenExternal(detectedUrl)}
              >
                <ExternalLinkIcon />
                <span>Open external</span>
              </button>
            </div>
          </div>
        )}

        <div className="cdw-stack-tight">
          <div className="cdw-row cdw-row-wrap">
            <span className="cdw-field-label">Command</span>
            <code className="cdw-code-inline">{activeCommand ?? "No command detected"}</code>
          </div>
          <details className="cdw-details" open={initialCustomCommand.trim() !== ""}>
            <summary>Custom command</summary>
            <div className="cdw-field-group">
              <label className="cdw-field-label" htmlFor={customCommandId}>
                Command override
              </label>
              <input
                id={customCommandId}
                type="text"
                className="cdw-field cdw-mono"
                value={customCommand}
                placeholder={detectedCommand?.displayCommand ?? "npm run dev"}
                onChange={(event) => setCustomCommand(event.target.value)}
              />
            </div>
          </details>
        </div>

        <section className="cdw-section">
          <div className="cdw-log-toolbar">
            <div className="cdw-search-wrap">
              <SearchIcon />
              <input
                type="search"
                role="searchbox"
                aria-label="Filter logs"
                className="cdw-field"
                value={searchQuery}
                placeholder="Filter logs"
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </div>
            <div className="cdw-segmented" role="group" aria-label="Stream filter">
              <button
                type="button"
                aria-pressed={streamFilter === "all"}
                onClick={() => setStreamFilter("all")}
              >
                All
              </button>
              <button
                type="button"
                aria-pressed={streamFilter === "stdout"}
                onClick={() => setStreamFilter("stdout")}
              >
                Stdout
              </button>
              <button
                type="button"
                aria-pressed={streamFilter === "stderr"}
                onClick={() => setStreamFilter("stderr")}
              >
                Stderr
              </button>
            </div>
            <span className="cdw-log-count">
              {filteredLogs.length} {filteredLogs.length === 1 ? "line" : "lines"}
            </span>
            <button
              type="button"
              className="cdw-btn cdw-btn-small"
              disabled={filteredLogs.length === 0}
              onClick={() => void handleCopyLogs()}
            >
              <CopyIcon />
              <span>{copiedLogs ? "Copied" : "Copy logs"}</span>
            </button>
            <button
              type="button"
              className="cdw-btn cdw-btn-small cdw-btn-ghost"
              disabled={logs.length === 0}
              onClick={handleClearView}
            >
              <TrashIcon />
              <span>Clear view</span>
            </button>
          </div>

          <div
            ref={logContainerRef}
            className="cdw-console"
            role="log"
            aria-live="polite"
            aria-label="Dev server logs"
          >
            {logs.length === 0 ? (
              <div className="cdw-console-empty">No output yet.</div>
            ) : filteredLogs.length === 0 ? (
              <div className="cdw-console-empty">No lines match the current filter.</div>
            ) : (
              filteredLogs.map((line) => (
                <div key={line.id} className={`cdw-log-line cdw-log-${line.stream}`}>
                  <span className="cdw-log-time">{formatTimestamp(line.timestamp)}</span>
                  {line.stream !== "stdout" && (
                    <span className="cdw-log-stream">
                      {line.stream === "stderr" ? "err" : "sys"}
                    </span>
                  )}
                  <span>{line.text}</span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
