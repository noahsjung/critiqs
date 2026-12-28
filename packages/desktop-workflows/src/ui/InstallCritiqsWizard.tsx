import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  ApplyCritiqsInstallResult,
  DesktopWorkflowClient,
  DoctorCheck,
  DoctorCheckStatus,
  InstallProgressEvent,
  InstallStage,
  PreviewCritiqsInstallResult,
  ProjectInspection,
  UnifiedFileDiff,
  WorkspaceAppInfo,
} from "../client.ts";
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  DialogHeader,
  FolderIcon,
  InfoIcon,
  NavRow,
  SettingRow,
  StatusPill,
  Switch,
  XCircleIcon,
  formatTimestamp,
  usePageFocus,
} from "./primitives.tsx";
import { DesktopWorkflowStyles } from "./styles.ts";

export interface InstallCritiqsWizardProps {
  client: DesktopWorkflowClient;
  projectId: string;
  initialFolderPath?: string;
  backendUrl?: string | null;
  onComplete?: (result: Extract<ApplyCritiqsInstallResult, { ok: true }>) => void;
  onClose?: () => void;
  includeStyles?: boolean;
}

type WizardStep = "folder" | "preview" | "install" | "check";

type PreviewSuccess = Extract<PreviewCritiqsInstallResult, { ok: true }>;
type InstallSuccess = Extract<ApplyCritiqsInstallResult, { ok: true }>;

interface OutputLine {
  id: number;
  stream: "stdout" | "stderr";
  line: string;
  timestamp: number;
}

const STEP_INDEX: Record<WizardStep, number> = {
  folder: 1,
  preview: 2,
  install: 3,
  check: 4,
};

const INSTALL_STAGES: readonly { id: Exclude<InstallStage, "complete" | "error">; label: string }[] = [
  { id: "validating", label: "Validating" },
  { id: "writing-files", label: "Writing files" },
  { id: "installing-packages", label: "Installing packages" },
  { id: "running-doctor", label: "Checking setup" },
];

const DOCTOR_STAGE_LABELS: Record<DoctorCheck["stage"], string> = {
  code: "Code",
  service: "Service",
  project: "Project",
  reviewers: "Reviewers",
  optional: "Optional",
};

const DOCTOR_STAGE_ORDER: readonly DoctorCheck["stage"][] = [
  "code",
  "service",
  "project",
  "reviewers",
  "optional",
];

const CHECK_STATUS_META: Record<
  DoctorCheckStatus,
  { tone: "pass" | "warn" | "fail" | "info"; label: string }
> = {
  pass: { tone: "pass", label: "Pass" },
  warn: { tone: "warn", label: "Warning" },
  fail: { tone: "fail", label: "Fail" },
  info: { tone: "info", label: "Info" },
};

function diffLineClassName(line: string): string {
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ")) {
    return "cdw-diff-line cdw-diff-meta";
  }
  if (line.startsWith("@@")) {
    return "cdw-diff-line cdw-diff-hunk";
  }
  if (line.startsWith("+")) {
    return "cdw-diff-line cdw-diff-add";
  }
  if (line.startsWith("-")) {
    return "cdw-diff-line cdw-diff-del";
  }
  return "cdw-diff-line";
}

function stageOrderIndex(stage: InstallStage | null): number {
  if (stage === null) return -1;
  if (stage === "complete") return INSTALL_STAGES.length;
  return INSTALL_STAGES.findIndex((item) => item.id === stage);
}

function UnifiedDiffBlock({ diff }: { diff: UnifiedFileDiff }) {
  const lines = diff.unifiedDiff === "" ? [] : diff.unifiedDiff.split("\n");
  return (
    <div className="cdw-diff-file">
      <div className="cdw-diff-header">
        <span className="cdw-inline-nowrap cdw-break">
          <span className="cdw-diff-path">{diff.relativePath}</span>
          {diff.isNewFile && <span className="cdw-note">New file</span>}
        </span>
        <span className="cdw-diff-counts">
          <span className="cdw-diff-count-add">+{diff.additions}</span>
          <span className="cdw-diff-count-del">-{diff.deletions}</span>
        </span>
      </div>
      {lines.length > 0 && (
        <pre className="cdw-diff-pre">
          {lines.map((line, index) => (
            <span key={index} className={diffLineClassName(line)}>
              {line === "" ? " " : line}
            </span>
          ))}
        </pre>
      )}
    </div>
  );
}

function existingSetupSummary(inspection: ProjectInspection): string {
  if (inspection.existingProjectId !== null) {
    return `Project ${inspection.existingProjectId}`;
  }
  if (inspection.existingWiring.length > 0) {
    const count = inspection.existingWiring.length;
    return `${count} existing ${count === 1 ? "mount" : "mounts"}`;
  }
  return "None";
}

function workspaceAppValue(app: WorkspaceAppInfo): string {
  const framework = app.frameworkName ?? "Unknown framework";
  const status = app.hasCritiqs ? "Critiqs installed" : "Not installed";
  return `${framework} · ${status}`;
}

export function InstallCritiqsWizard({
  client,
  projectId,
  initialFolderPath = "",
  backendUrl = null,
  onComplete,
  onClose,
  includeStyles = true,
}: InstallCritiqsWizardProps) {
  const [step, setStep] = useState<WizardStep>("folder");
  const [folderPath, setFolderPath] = useState(initialFolderPath);
  const [entry, setEntry] = useState("");
  const [mount, setMount] = useState("");
  const [envFile, setEnvFile] = useState("");
  const [inspection, setInspection] = useState<ProjectInspection | null>(null);
  const [workspaceApps, setWorkspaceApps] = useState<WorkspaceAppInfo[]>([]);
  const [inspecting, setInspecting] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewSuccess | null>(null);
  const [installPackages, setInstallPackages] = useState(true);
  const [installStage, setInstallStage] = useState<InstallStage | null>(null);
  const [stageMessage, setStageMessage] = useState<string>("");
  const [failedStage, setFailedStage] = useState<Exclude<InstallStage, "complete" | "error"> | null>(
    null,
  );
  const [outputLines, setOutputLines] = useState<OutputLine[]>([]);
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [installResult, setInstallResult] = useState<InstallSuccess | null>(null);

  const bodyRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const inspectSeqRef = useRef(0);
  const outputIdRef = useRef(0);
  const folderInputId = useId();
  const entryInputId = useId();
  const mountInputId = useId();
  const envFileInputId = useId();

  usePageFocus(bodyRef, step);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const groupedChecks = useMemo(() => {
    const checks = installResult?.doctor?.checks ?? [];
    const groups = new Map<DoctorCheck["stage"], DoctorCheck[]>();
    for (const check of checks) {
      const existing = groups.get(check.stage);
      if (existing) {
        existing.push(check);
      } else {
        groups.set(check.stage, [check]);
      }
    }
    return DOCTOR_STAGE_ORDER.flatMap((stage) => {
      const stageChecks = groups.get(stage);
      return stageChecks && stageChecks.length > 0 ? [{ stage, checks: stageChecks }] : [];
    });
  }, [installResult]);

  async function runInspect(targetPath: string) {
    const trimmed = targetPath.trim();
    if (trimmed === "") {
      setInspectError("Enter an app folder path.");
      return;
    }
    const seq = ++inspectSeqRef.current;
    setInspecting(true);
    setInspectError(null);
    setPreviewError(null);
    try {
      const result = await client.inspectProjectFolder(trimmed, {
        runDoctor: false,
        backendUrl,
        envFile: envFile.trim() || null,
      });
      if (!mountedRef.current || inspectSeqRef.current !== seq) return;
      setInspection(result);
      setWorkspaceApps(result.workspaceApps);
    } catch (error) {
      if (!mountedRef.current || inspectSeqRef.current !== seq) return;
      setInspection(null);
      setWorkspaceApps([]);
      setInspectError(error instanceof Error ? error.message : "Could not inspect this folder.");
    } finally {
      if (mountedRef.current && inspectSeqRef.current === seq) {
        setInspecting(false);
      }
    }
  }

  async function handleChooseFolder() {
    if (!client.pickFolder) return;
    setInspectError(null);
    setPreviewError(null);
    try {
      const picked = await client.pickFolder({
        title: "Choose app folder",
        defaultPath: folderPath.trim() || undefined,
      });
      if (!mountedRef.current || !picked) return;
      setFolderPath(picked);
      await runInspect(picked);
    } catch (error) {
      if (!mountedRef.current) return;
      setInspectError(error instanceof Error ? error.message : "Could not open folder picker.");
    }
  }

  async function handleSelectWorkspaceApp(app: WorkspaceAppInfo) {
    setFolderPath(app.folderPath);
    await runInspect(app.folderPath);
  }

  function handleInspectSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void runInspect(folderPath);
  }

  async function handlePreviewChanges() {
    const trimmed = folderPath.trim();
    if (trimmed === "") {
      setPreviewError("Enter an app folder path.");
      return;
    }
    setPreviewing(true);
    setPreviewError(null);
    try {
      const result = await client.previewCritiqsInstall({
        folderPath: trimmed,
        projectId,
        entry: entry.trim() || null,
        mount: mount.trim() || null,
        envFile: envFile.trim() || null,
        backendUrl,
      });
      if (!mountedRef.current) return;
      if (!result.ok) {
        if (result.workspaceApps && result.workspaceApps.length > 0) {
          setWorkspaceApps(result.workspaceApps);
        }
        setPreviewError(result.message);
        return;
      }
      setPreview(result);
      setInstallPackages(result.installPlan?.needed ?? false);
      setInstallError(null);
      setStep("preview");
    } catch (error) {
      if (!mountedRef.current) return;
      setPreviewError(error instanceof Error ? error.message : "Could not build change preview.");
    } finally {
      if (mountedRef.current) {
        setPreviewing(false);
      }
    }
  }

  async function handleInstall() {
    const trimmed = (preview?.folderPath ?? folderPath).trim();
    if (trimmed === "") return;
    setStep("install");
    setInstalling(true);
    setInstallError(null);
    setFailedStage(null);
    setInstallStage("validating");
    setStageMessage("Validating app folder");
    setOutputLines([]);

    const handleProgress = (event: InstallProgressEvent) => {
      if (!mountedRef.current) return;
      if (event.kind === "stage") {
        setInstallStage(event.stage);
        setStageMessage(event.message);
        if (event.stage !== "complete" && event.stage !== "error") {
          setFailedStage(null);
        }
      } else if (event.kind === "output") {
        const nextId = ++outputIdRef.current;
        setOutputLines((current) => [
          ...current,
          { id: nextId, stream: event.stream, line: event.line, timestamp: event.timestamp },
        ]);
      } else if (event.kind === "done" && !event.ok) {
        setInstallStage("error");
        setStageMessage(event.message);
      }
    };

    try {
      const result = await client.applyCritiqsInstall(
        {
          folderPath: trimmed,
          projectId,
          entry: entry.trim() || null,
          mount: mount.trim() || null,
          envFile: envFile.trim() || null,
          backendUrl,
          installPackages: preview?.installPlan?.needed ? installPackages : false,
          runDoctor: true,
        },
        handleProgress,
      );
      if (!mountedRef.current) return;
      if (!result.ok) {
        setFailedStage(result.stage);
        setInstallStage("error");
        setInstallError(result.message);
        return;
      }
      setInstallStage("complete");
      setStageMessage(result.message);
      setInstallResult(result);
      setStep("check");
    } catch (error) {
      if (!mountedRef.current) return;
      setInstallStage("error");
      setInstallError(error instanceof Error ? error.message : "Could not install Critiqs.");
    } finally {
      if (mountedRef.current) {
        setInstalling(false);
      }
    }
  }

  function handleDone() {
    if (installResult !== null) {
      onComplete?.(installResult);
    }
    onClose?.();
  }

  const headerTitle =
    step === "folder"
      ? "Install Critiqs"
      : step === "preview"
        ? "Preview changes"
        : step === "install"
          ? "Installing Critiqs"
          : "Check setup";

  const onBack =
    step === "preview"
      ? () => setStep("folder")
      : step === "install" && !installing && installError !== null
        ? () => setStep("preview")
        : undefined;

  const canPreview =
    folderPath.trim() !== "" &&
    !inspecting &&
    !previewing &&
    inspection?.problem == null &&
    workspaceApps.length === 0;

  const activeStageIndex =
    installStage === "error" && failedStage !== null
      ? stageOrderIndex(failedStage)
      : stageOrderIndex(installStage);

  return (
    <div className="cdw-root">
      {includeStyles && <DesktopWorkflowStyles />}
      <DialogHeader
        title={headerTitle}
        onBack={onBack}
        onClose={onClose}
        step={{ current: STEP_INDEX[step], count: 4 }}
      />

      <div ref={bodyRef} className="cdw-page">
        {step === "folder" && (
          <>
            <form className="cdw-form" onSubmit={handleInspectSubmit}>
              <div className="cdw-field-group">
                <label className="cdw-field-label" htmlFor={folderInputId}>
                  App folder
                </label>
                <div className="cdw-field-row">
                  <input
                    id={folderInputId}
                    type="text"
                    className="cdw-field cdw-mono"
                    value={folderPath}
                    placeholder="/path/to/your-app"
                    onChange={(event) => {
                      const next = event.target.value;
                      setFolderPath(next);
                      setInspection(null);
                      setWorkspaceApps([]);
                      setInspectError(null);
                      setPreviewError(null);
                    }}
                  />
                  {client.pickFolder !== undefined && (
                    <button
                      type="button"
                      className="cdw-btn"
                      disabled={inspecting || previewing}
                      onClick={() => void handleChooseFolder()}
                    >
                      <FolderIcon />
                      <span>Choose folder</span>
                    </button>
                  )}
                  <button
                    type="submit"
                    className="cdw-btn"
                    disabled={inspecting || previewing || folderPath.trim() === ""}
                  >
                    {inspecting ? "Inspecting…" : "Inspect"}
                  </button>
                </div>
              </div>
            </form>

            {inspectError !== null && (
              <div className="cdw-banner cdw-banner-error" role="alert">
                <XCircleIcon />
                <span>{inspectError}</span>
              </div>
            )}

            {inspection?.problem != null &&
              (workspaceApps.length > 0 ? (
                <div className="cdw-banner cdw-banner-info" role="status">
                  <InfoIcon />
                  <span>{inspection.problem}</span>
                </div>
              ) : (
                <div className="cdw-banner cdw-banner-error" role="alert">
                  <XCircleIcon />
                  <span>{inspection.problem}</span>
                </div>
              ))}

            {previewError !== null && (
              <div className="cdw-banner cdw-banner-error" role="alert">
                <XCircleIcon />
                <span>{previewError}</span>
              </div>
            )}

            {workspaceApps.length > 0 && (
              <div className="cdw-group">
                <p className="cdw-group-label">Workspace apps</p>
                {workspaceApps.map((app) => (
                  <NavRow
                    key={app.folderPath}
                    label={
                      <span className="cdw-inline">
                        <span>{app.name}</span>
                        {app.relativePath !== app.name && (
                          <span className="cdw-note cdw-mono">{app.relativePath}</span>
                        )}
                      </span>
                    }
                    value={workspaceAppValue(app)}
                    disabled={inspecting}
                    onClick={() => void handleSelectWorkspaceApp(app)}
                  />
                ))}
              </div>
            )}

            {inspection !== null && workspaceApps.length === 0 && (
              <div className="cdw-group">
                <p className="cdw-group-label">Detection</p>
                <div className="cdw-row">
                  <span className="cdw-row-label">Framework</span>
                  <span className="cdw-row-value">
                    {inspection.frameworkName ?? "React"}
                    {!inspection.frameworkDetected && " (fallback)"}
                  </span>
                </div>
                <div className="cdw-row">
                  <span className="cdw-row-label">Package manager</span>
                  <span className="cdw-row-value">{inspection.packageManager}</span>
                </div>
                <div className="cdw-row">
                  <span className="cdw-row-label">Wiring</span>
                  <span className="cdw-row-value">
                    {inspection.wiringMode === "env" && inspection.envVariable
                      ? `Environment variable (${inspection.envVariable})`
                      : "Inline project ID"}
                  </span>
                </div>
                <div className="cdw-row">
                  <span className="cdw-row-label">Existing setup</span>
                  <span className="cdw-row-value">{existingSetupSummary(inspection)}</span>
                </div>
                {inspection.installPlan !== null && (
                  <div className="cdw-row">
                    <span className="cdw-row-label">Package</span>
                    <span className="cdw-row-value">
                      {inspection.installPlan.needed
                        ? inspection.installPlan.missingPackages.join(", ")
                        : "Already installed"}
                    </span>
                  </div>
                )}
              </div>
            )}

            {inspection?.installPlan?.note && (
              <div className="cdw-banner cdw-banner-warning" role="status">
                <AlertTriangleIcon />
                <span>{inspection.installPlan.note}</span>
              </div>
            )}

            <details className="cdw-details">
              <summary>Advanced options</summary>
              <div className="cdw-stack">
                <div className="cdw-field-group">
                  <label className="cdw-field-label" htmlFor={entryInputId}>
                    Entry file
                  </label>
                  <input
                    id={entryInputId}
                    type="text"
                    className="cdw-field cdw-mono"
                    value={entry}
                    placeholder="src/main.tsx"
                    onChange={(event) => setEntry(event.target.value)}
                  />
                </div>
                <div className="cdw-field-group">
                  <label className="cdw-field-label" htmlFor={mountInputId}>
                    Mount element
                  </label>
                  <input
                    id={mountInputId}
                    type="text"
                    className="cdw-field cdw-mono"
                    value={mount}
                    placeholder="#root"
                    onChange={(event) => setMount(event.target.value)}
                  />
                </div>
                <div className="cdw-field-group">
                  <label className="cdw-field-label" htmlFor={envFileInputId}>
                    Env file
                  </label>
                  <input
                    id={envFileInputId}
                    type="text"
                    className="cdw-field cdw-mono"
                    value={envFile}
                    placeholder=".env.local"
                    onChange={(event) => setEnvFile(event.target.value)}
                  />
                </div>
              </div>
            </details>

            <div className="cdw-actions">
              <button
                type="button"
                className="cdw-btn cdw-btn-primary"
                disabled={!canPreview}
                onClick={() => void handlePreviewChanges()}
              >
                {previewing ? "Previewing…" : "Preview changes"}
              </button>
            </div>
          </>
        )}

        {step === "preview" && preview !== null && (
          <>
            <p className="cdw-note">{preview.message}</p>

            {preview.action === "unchanged" && preview.diffs.length === 0 ? (
              <p className="cdw-note">No file changes needed.</p>
            ) : (
              <div className="cdw-diff-list">
                {preview.diffs.map((diff) => (
                  <UnifiedDiffBlock key={diff.filePath} diff={diff} />
                ))}
              </div>
            )}

            {preview.env?.warnings?.map((warning, index) => (
              <div key={index} className="cdw-banner cdw-banner-warning" role="status">
                <AlertTriangleIcon />
                <span>{warning}</span>
              </div>
            ))}

            {preview.installPlan?.needed && (
              <>
                <hr className="cdw-divider" />
                <div className="cdw-group">
                  <p className="cdw-group-label">Packages</p>
                  <div className="cdw-stack-tight">
                    <code className="cdw-code-inline">{preview.installPlan.displayCommand}</code>
                    {preview.installPlan.note && (
                      <div className="cdw-banner cdw-banner-warning" role="status">
                        <AlertTriangleIcon />
                        <span>{preview.installPlan.note}</span>
                      </div>
                    )}
                  </div>
                  <SettingRow label="Install missing packages">
                    {(labelId) => (
                      <Switch
                        checked={installPackages}
                        labelledBy={labelId}
                        onChange={setInstallPackages}
                      />
                    )}
                  </SettingRow>
                </div>
              </>
            )}

            <div className="cdw-actions">
              <button
                type="button"
                className="cdw-btn cdw-btn-primary"
                onClick={() => void handleInstall()}
              >
                Install Critiqs
              </button>
            </div>
          </>
        )}

        {step === "install" && (
          <>
            <ul className="cdw-stage-list" aria-label="Install progress">
              {INSTALL_STAGES.map((item, index) => {
                const isFailed = installStage === "error" && activeStageIndex === index;
                const isDone =
                  installStage === "complete" ||
                  (activeStageIndex > index && installStage !== null);
                const isActive =
                  !isFailed && !isDone && activeStageIndex === index && installing;
                return (
                  <li
                    key={item.id}
                    className={`cdw-stage-item${isFailed ? " error" : isDone ? " done" : isActive ? " active" : ""}`}
                  >
                    {isFailed ? (
                      <XCircleIcon />
                    ) : isDone ? (
                      <CheckCircleIcon />
                    ) : isActive ? (
                      <span className="cdw-spinner" aria-hidden="true" />
                    ) : (
                      <span className="cdw-stage-dot" aria-hidden="true" />
                    )}
                    <span>{item.label}</span>
                  </li>
                );
              })}
            </ul>

            {stageMessage !== "" && installError === null && (
              <p className="cdw-note">{stageMessage}</p>
            )}

            {outputLines.length > 0 && (
              <div className="cdw-console" role="log" aria-live="polite" aria-label="Install output">
                {outputLines.map((entryLine) => (
                  <div
                    key={entryLine.id}
                    className={`cdw-log-line ${entryLine.stream === "stderr" ? "cdw-log-stderr" : "cdw-log-stdout"}`}
                  >
                    <span className="cdw-log-time">{formatTimestamp(entryLine.timestamp)}</span>
                    {entryLine.stream === "stderr" && <span className="cdw-log-stream">err</span>}
                    <span>{entryLine.line}</span>
                  </div>
                ))}
              </div>
            )}

            {installError !== null && (
              <div className="cdw-banner cdw-banner-error" role="alert">
                <XCircleIcon />
                <span>{installError}</span>
              </div>
            )}

            {!installing && installError !== null && (
              <div className="cdw-actions cdw-actions-between">
                <button type="button" className="cdw-btn" onClick={() => setStep("preview")}>
                  Back to preview
                </button>
                <button
                  type="button"
                  className="cdw-btn cdw-btn-primary"
                  onClick={() => void handleInstall()}
                >
                  Retry
                </button>
              </div>
            )}
          </>
        )}

        {step === "check" && installResult !== null && (
          <>
            {installResult.message !== "" && (
              <div className="cdw-banner cdw-banner-success" role="status">
                <CheckCircleIcon />
                <span>{installResult.message}</span>
              </div>
            )}

            {groupedChecks.length > 0 ? (
              groupedChecks.map((group) => (
                <section key={group.stage} className="cdw-section">
                  <h4 className="cdw-section-title">{DOCTOR_STAGE_LABELS[group.stage]}</h4>
                  <ul className="cdw-check-list">
                    {group.checks.map((check, index) => {
                      const meta = CHECK_STATUS_META[check.status];
                      const icon =
                        check.status === "pass" ? (
                          <CheckCircleIcon size={12} />
                        ) : check.status === "warn" ? (
                          <AlertTriangleIcon size={12} />
                        ) : check.status === "fail" ? (
                          <XCircleIcon size={12} />
                        ) : (
                          <InfoIcon size={12} />
                        );
                      return (
                        <li key={`${check.name}-${index}`} className="cdw-check-item">
                          <div className="cdw-check-body">
                            <span className="cdw-check-name">{check.name}</span>
                            <span className="cdw-check-detail">{check.detail}</span>
                          </div>
                          <StatusPill tone={meta.tone} label={meta.label} icon={icon} />
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))
            ) : installResult.doctor === null ? (
              <p className="cdw-note">Setup check was not run.</p>
            ) : (
              <p className="cdw-note">No checks returned.</p>
            )}

            {installResult.doctor?.note && (
              <p className="cdw-note">{installResult.doctor.note}</p>
            )}

            {installResult.nextSteps.length > 0 && (
              <section className="cdw-section">
                <h4 className="cdw-section-title">Next steps</h4>
                <ul className="cdw-next-steps">
                  {installResult.nextSteps.map((nextStep, index) => (
                    <li key={index}>{nextStep}</li>
                  ))}
                </ul>
              </section>
            )}

            <div className="cdw-actions">
              <button type="button" className="cdw-btn cdw-btn-primary" onClick={handleDone}>
                Done
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
