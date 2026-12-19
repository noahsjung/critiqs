import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import {
  type CreateProjectResult,
  type CreateProjectTarget,
  type DesktopWorkflowClient,
  type LocalProjectRecord,
  type OrganizationOption,
  type ProjectStorageKind,
  type StarterTemplateId,
  type StarterTemplateInfo,
  isValidHttpUrl,
} from "../client.ts";
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  Confirm,
  CopyIcon,
  DialogHeader,
  FolderIcon,
  SettingRow,
  Switch,
  XCircleIcon,
  copyTextToClipboard,
  usePageFocus,
} from "./primitives.tsx";
import { DesktopWorkflowStyles } from "./styles.ts";

export interface CreateProjectWizardProps {
  client: DesktopWorkflowClient;
  organizations?: OrganizationOption[];
  defaultStorage?: ProjectStorageKind;
  defaultFolderPath?: string;
  backendUrl?: string | null;
  onCreated?: (result: Extract<CreateProjectResult, { ok: true }>) => void;
  onOpenInCritique?: (project: LocalProjectRecord) => void;
  onClose?: () => void;
  includeStyles?: boolean;
}

type CreatedSuccess = Extract<CreateProjectResult, { ok: true }>;
type SourceMode = "starter-template" | "attach";
type AttachMode = "attach-folder" | "attach-url";

export function CreateProjectWizard({
  client,
  organizations = [],
  defaultStorage = "cloud",
  defaultFolderPath = "",
  backendUrl = null,
  onCreated,
  onOpenInCritique,
  onClose,
  includeStyles = true,
}: CreateProjectWizardProps) {
  const [view, setView] = useState<"configure" | "created">("configure");
  const [name, setName] = useState("");
  const [storage, setStorage] = useState<ProjectStorageKind>(defaultStorage);
  const [organizationId, setOrganizationId] = useState<string>(organizations[0]?.id ?? "");
  const [sourceMode, setSourceMode] = useState<SourceMode>("starter-template");
  const [attachMode, setAttachMode] = useState<AttachMode>("attach-folder");

  const [templates, setTemplates] = useState<StarterTemplateInfo[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(true);
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<StarterTemplateId | null>(null);

  const [targetDir, setTargetDir] = useState(defaultFolderPath);
  const [attachFolderPath, setAttachFolderPath] = useState(defaultFolderPath);
  const [previewUrl, setPreviewUrl] = useState("");
  const [reviewUrl, setReviewUrl] = useState("");
  const [installCritiqs, setInstallCritiqs] = useState(true);
  const [installPackages, setInstallPackages] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [overwriteMessage, setOverwriteMessage] = useState<string | null>(null);
  const [createdResult, setCreatedResult] = useState<CreatedSuccess | null>(null);
  const [copiedId, setCopiedId] = useState(false);

  const bodyRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const nameInputId = useId();
  const orgSelectId = useId();
  const targetDirInputId = useId();
  const attachFolderInputId = useId();
  const previewUrlInputId = useId();
  const reviewUrlInputId = useId();

  usePageFocus(bodyRef, view);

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
    if (organizations.length === 0) return;
    const stillValid = organizations.some((org) => org.id === organizationId);
    if (!stillValid) {
      setOrganizationId(organizations[0]?.id ?? "");
    }
  }, [organizations, organizationId]);

  async function loadTemplates() {
    setTemplatesLoading(true);
    setTemplatesError(null);
    try {
      const list = await client.listStarterTemplates();
      if (!mountedRef.current) return;
      setTemplates(list);
      setSelectedTemplateId((current) =>
        current !== null && list.some((item) => item.id === current)
          ? current
          : (list[0]?.id ?? null),
      );
    } catch (error) {
      if (!mountedRef.current) return;
      setTemplatesError(
        error instanceof Error ? error.message : "Could not load starter templates.",
      );
    } finally {
      if (mountedRef.current) {
        setTemplatesLoading(false);
      }
    }
  }

  useEffect(() => {
    void loadTemplates();
  }, [client]);

  const selectedTemplate = templates.find((item) => item.id === selectedTemplateId) ?? null;

  async function handlePickFolder(target: "template" | "attach") {
    if (!client.pickFolder) return;
    setErrorMessage(null);
    try {
      const picked = await client.pickFolder({
        title: target === "template" ? "Choose destination folder" : "Choose app folder",
        defaultPath: (target === "template" ? targetDir : attachFolderPath).trim() || undefined,
      });
      if (!mountedRef.current || !picked) return;
      if (target === "template") {
        setTargetDir(picked);
        setOverwriteMessage(null);
      } else {
        setAttachFolderPath(picked);
      }
    } catch (error) {
      if (!mountedRef.current) return;
      setErrorMessage(error instanceof Error ? error.message : "Could not open folder picker.");
    }
  }

  async function submitCreate(allowNonEmpty: boolean) {
    const trimmedName = name.trim();
    if (trimmedName === "") {
      setErrorMessage("Enter a project name.");
      return;
    }

    const trimmedReviewUrl = reviewUrl.trim();
    const isAttachUrl = sourceMode === "attach" && attachMode === "attach-url";
    if (!isAttachUrl && trimmedReviewUrl !== "" && !isValidHttpUrl(trimmedReviewUrl)) {
      setErrorMessage("Enter a valid HTTP or HTTPS review URL.");
      return;
    }

    let target: CreateProjectTarget;
    if (sourceMode === "starter-template") {
      if (selectedTemplate === null) {
        setErrorMessage("Choose a starter template.");
        return;
      }
      const trimmedDir = targetDir.trim();
      if (trimmedDir === "") {
        setErrorMessage("Enter a destination folder.");
        return;
      }
      target = {
        kind: "starter-template",
        templateId: selectedTemplate.id,
        targetDir: trimmedDir,
        allowNonEmpty,
        installPackages: selectedTemplate.requiresInstall ? installPackages : false,
      };
    } else if (attachMode === "attach-folder") {
      const trimmedFolder = attachFolderPath.trim();
      if (trimmedFolder === "") {
        setErrorMessage("Enter a folder path.");
        return;
      }
      target = {
        kind: "attach-folder",
        folderPath: trimmedFolder,
        installCritiqs,
        installPackages: installCritiqs ? installPackages : false,
      };
    } else {
      const trimmedUrl = previewUrl.trim();
      if (!isValidHttpUrl(trimmedUrl)) {
        setErrorMessage("Enter a valid HTTP or HTTPS preview URL.");
        return;
      }
      target = {
        kind: "attach-url",
        reviewUrl: trimmedUrl,
      };
    }

    setSubmitting(true);
    setErrorMessage(null);
    if (!allowNonEmpty) {
      setOverwriteMessage(null);
    }

    try {
      const result = await client.createProject({
        name: trimmedName,
        storage,
        organizationId: storage === "cloud" && organizationId !== "" ? organizationId : null,
        reviewUrl:
          target.kind === "attach-url"
            ? target.reviewUrl
            : trimmedReviewUrl !== ""
              ? trimmedReviewUrl
              : null,
        backendUrl,
        target,
      });
      if (!mountedRef.current) return;
      if (!result.ok) {
        if (result.needsOverwriteConfirmation) {
          setOverwriteMessage(result.message);
        } else {
          setOverwriteMessage(null);
          setErrorMessage(result.message);
        }
        return;
      }
      setOverwriteMessage(null);
      setCreatedResult(result);
      setView("created");
      onCreated?.(result);
    } catch (error) {
      if (!mountedRef.current) return;
      setOverwriteMessage(null);
      setErrorMessage(error instanceof Error ? error.message : "Could not create project.");
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitCreate(false);
  }

  async function handleCopyProjectId() {
    if (createdResult === null) return;
    const copied = await copyTextToClipboard(createdResult.project.projectId);
    if (!mountedRef.current || !copied) return;
    setCopiedId(true);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setCopiedId(false);
    }, 1800);
  }

  function handleOpenProject() {
    if (createdResult === null) return;
    if (onOpenInCritique) {
      onOpenInCritique(createdResult.project);
    } else {
      client.openInCritique?.({
        project: createdResult.project,
        url: createdResult.project.reviewUrl,
      });
    }
  }

  const packageInstallFailed =
    createdResult?.packageInstall !== null &&
    createdResult?.packageInstall !== undefined &&
    createdResult.packageInstall.attempted &&
    !createdResult.packageInstall.succeeded;

  return (
    <div className="cdw-root">
      {includeStyles && <DesktopWorkflowStyles />}
      <DialogHeader
        title={view === "configure" ? "Create project" : "Project created"}
        onClose={onClose}
      />

      <div ref={bodyRef} className="cdw-page">
        {view === "configure" && (
          <form className="cdw-form" noValidate onSubmit={handleFormSubmit}>
            <div className="cdw-field-group">
              <label className="cdw-field-label" htmlFor={nameInputId}>
                Project name
              </label>
              <input
                id={nameInputId}
                type="text"
                className="cdw-field"
                value={name}
                maxLength={200}
                placeholder="Checkout prototype"
                onChange={(event) => {
                  setName(event.target.value);
                  setErrorMessage(null);
                }}
              />
            </div>

            <div className="cdw-group">
              <SettingRow label="Storage">
                {(labelId) => (
                  <div className="cdw-segmented" role="group" aria-labelledby={labelId}>
                    <button
                      type="button"
                      aria-pressed={storage === "cloud"}
                      onClick={() => setStorage("cloud")}
                    >
                      Critiqs Cloud
                    </button>
                    <button
                      type="button"
                      aria-pressed={storage === "local-sqlite"}
                      onClick={() => setStorage("local-sqlite")}
                    >
                      Local SQLite
                    </button>
                  </div>
                )}
              </SettingRow>

              {storage === "cloud" && organizations.length > 0 && (
                <SettingRow label="Organization">
                  {(labelId) => (
                    <select
                      id={orgSelectId}
                      aria-labelledby={labelId}
                      className="cdw-select-native"
                      value={organizationId}
                      onChange={(event) => setOrganizationId(event.target.value)}
                    >
                      {organizations.map((org) => (
                        <option key={org.id} value={org.id}>
                          {org.name}
                        </option>
                      ))}
                    </select>
                  )}
                </SettingRow>
              )}

              <SettingRow label="Source">
                {(labelId) => (
                  <div className="cdw-segmented" role="group" aria-labelledby={labelId}>
                    <button
                      type="button"
                      aria-pressed={sourceMode === "starter-template"}
                      onClick={() => {
                        setSourceMode("starter-template");
                        setErrorMessage(null);
                        setOverwriteMessage(null);
                      }}
                    >
                      Start from template
                    </button>
                    <button
                      type="button"
                      aria-pressed={sourceMode === "attach"}
                      onClick={() => {
                        setSourceMode("attach");
                        setErrorMessage(null);
                        setOverwriteMessage(null);
                      }}
                    >
                      Attach existing
                    </button>
                  </div>
                )}
              </SettingRow>
            </div>

            {sourceMode === "starter-template" && (
              <div className="cdw-stack">
                <div className="cdw-group">
                  <p className="cdw-group-label">Template</p>
                  {templatesLoading ? (
                    <p className="cdw-note">Loading templates…</p>
                  ) : templatesError !== null ? (
                    <div className="cdw-banner cdw-banner-error" role="alert">
                      <XCircleIcon />
                      <span className="cdw-inline">
                        <span>{templatesError}</span>
                        <button
                          type="button"
                          className="cdw-btn cdw-btn-small"
                          onClick={() => void loadTemplates()}
                        >
                          Retry
                        </button>
                      </span>
                    </div>
                  ) : templates.length === 0 ? (
                    <p className="cdw-note">No starter templates available.</p>
                  ) : (
                    <div className="cdw-choice-list" role="group" aria-label="Starter template">
                      {templates.map((template) => {
                        const selected = selectedTemplateId === template.id;
                        return (
                          <button
                            key={template.id}
                            type="button"
                            className="cdw-choice-row"
                            aria-pressed={selected}
                            onClick={() => {
                              setSelectedTemplateId(template.id);
                              setErrorMessage(null);
                              setOverwriteMessage(null);
                            }}
                          >
                            <span className="cdw-choice-main">
                              <span className="cdw-choice-title">{template.name}</span>
                              <span className="cdw-choice-meta">{template.tagline}</span>
                            </span>
                            <span className="cdw-choice-side">
                              <span>{template.frameworkLabel}</span>
                              {selected && (
                                <span className="cdw-choice-check" aria-hidden="true">
                                  <CheckCircleIcon />
                                </span>
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="cdw-field-group">
                  <label className="cdw-field-label" htmlFor={targetDirInputId}>
                    Destination folder
                  </label>
                  <div className="cdw-field-row">
                    <input
                      id={targetDirInputId}
                      type="text"
                      className="cdw-field cdw-mono"
                      value={targetDir}
                      placeholder="/path/to/new-project"
                      onChange={(event) => {
                        setTargetDir(event.target.value);
                        setErrorMessage(null);
                        setOverwriteMessage(null);
                      }}
                    />
                    {client.pickFolder !== undefined && (
                      <button
                        type="button"
                        className="cdw-btn"
                        disabled={submitting}
                        onClick={() => void handlePickFolder("template")}
                      >
                        <FolderIcon />
                        <span>Choose folder</span>
                      </button>
                    )}
                  </div>
                </div>

                {selectedTemplate?.requiresInstall && (
                  <SettingRow label="Install packages">
                    {(labelId) => (
                      <Switch
                        checked={installPackages}
                        labelledBy={labelId}
                        onChange={setInstallPackages}
                      />
                    )}
                  </SettingRow>
                )}
              </div>
            )}

            {sourceMode === "attach" && (
              <div className="cdw-stack">
                <SettingRow label="Type">
                  {(labelId) => (
                    <div className="cdw-segmented" role="group" aria-labelledby={labelId}>
                      <button
                        type="button"
                        aria-pressed={attachMode === "attach-folder"}
                        onClick={() => {
                          setAttachMode("attach-folder");
                          setErrorMessage(null);
                          setOverwriteMessage(null);
                        }}
                      >
                        Local folder
                      </button>
                      <button
                        type="button"
                        aria-pressed={attachMode === "attach-url"}
                        onClick={() => {
                          setAttachMode("attach-url");
                          setErrorMessage(null);
                          setOverwriteMessage(null);
                        }}
                      >
                        Preview URL
                      </button>
                    </div>
                  )}
                </SettingRow>

                {attachMode === "attach-folder" && (
                  <div className="cdw-stack">
                    <div className="cdw-field-group">
                      <label className="cdw-field-label" htmlFor={attachFolderInputId}>
                        Folder
                      </label>
                      <div className="cdw-field-row">
                        <input
                          id={attachFolderInputId}
                          type="text"
                          className="cdw-field cdw-mono"
                          value={attachFolderPath}
                          placeholder="/path/to/existing-app"
                          onChange={(event) => {
                            setAttachFolderPath(event.target.value);
                            setErrorMessage(null);
                          }}
                        />
                        {client.pickFolder !== undefined && (
                          <button
                            type="button"
                            className="cdw-btn"
                            disabled={submitting}
                            onClick={() => void handlePickFolder("attach")}
                          >
                            <FolderIcon />
                            <span>Choose folder</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="cdw-group">
                      <SettingRow label="Install Critiqs">
                        {(labelId) => (
                          <Switch
                            checked={installCritiqs}
                            labelledBy={labelId}
                            onChange={setInstallCritiqs}
                          />
                        )}
                      </SettingRow>
                      {installCritiqs && (
                        <SettingRow label="Install packages">
                          {(labelId) => (
                            <Switch
                              checked={installPackages}
                              labelledBy={labelId}
                              onChange={setInstallPackages}
                            />
                          )}
                        </SettingRow>
                      )}
                    </div>
                  </div>
                )}

                {attachMode === "attach-url" && (
                  <div className="cdw-field-group">
                    <label className="cdw-field-label" htmlFor={previewUrlInputId}>
                      Preview URL
                    </label>
                    <input
                      id={previewUrlInputId}
                      type="url"
                      className="cdw-field cdw-mono"
                      value={previewUrl}
                      placeholder="https://prototype.example.com"
                      onChange={(event) => {
                        setPreviewUrl(event.target.value);
                        setErrorMessage(null);
                      }}
                    />
                  </div>
                )}
              </div>
            )}

            {(sourceMode === "starter-template" || attachMode === "attach-folder") && (
              <details className="cdw-details">
                <summary>More options</summary>
                <div className="cdw-field-group">
                  <label className="cdw-field-label" htmlFor={reviewUrlInputId}>
                    Review URL
                  </label>
                  <input
                    id={reviewUrlInputId}
                    type="url"
                    className="cdw-field cdw-mono"
                    value={reviewUrl}
                    placeholder="https://prototype.example.com"
                    onChange={(event) => {
                      setReviewUrl(event.target.value);
                      setErrorMessage(null);
                    }}
                  />
                </div>
              </details>
            )}

            {overwriteMessage !== null && (
              <Confirm
                question={overwriteMessage}
                keep="Keep folder as is"
                act="Use this folder"
                busy={submitting}
                onKeep={() => setOverwriteMessage(null)}
                onAct={() => void submitCreate(true)}
              />
            )}

            {errorMessage !== null && (
              <div className="cdw-banner cdw-banner-error" role="alert">
                <XCircleIcon />
                <span>{errorMessage}</span>
              </div>
            )}

            <div className="cdw-actions">
              <button type="submit" className="cdw-btn cdw-btn-primary" disabled={submitting}>
                {submitting ? "Creating…" : "Create project"}
              </button>
            </div>
          </form>
        )}

        {view === "created" && createdResult !== null && (
          <>
            <div className="cdw-group">
              <div className="cdw-row">
                <span className="cdw-row-label">Name</span>
                <span className="cdw-row-value">{createdResult.project.name}</span>
              </div>
              <div className="cdw-row">
                <span className="cdw-row-label">Storage</span>
                <span className="cdw-row-value">
                  {createdResult.project.storage === "cloud" ? "Critiqs Cloud" : "Local SQLite"}
                </span>
              </div>
              <div className="cdw-row cdw-row-wrap">
                <span className="cdw-row-label">Project ID</span>
                <span className="cdw-row-control">
                  <code className="cdw-code-inline cdw-tabular">
                    {createdResult.project.projectId}
                  </code>
                  <button
                    type="button"
                    className="cdw-btn cdw-btn-small"
                    onClick={() => void handleCopyProjectId()}
                  >
                    <CopyIcon />
                    <span>{copiedId ? "Copied" : "Copy"}</span>
                  </button>
                </span>
              </div>
              {createdResult.project.folderPath !== null && (
                <div className="cdw-row cdw-row-wrap">
                  <span className="cdw-row-label">Folder</span>
                  <span className="cdw-row-value cdw-mono cdw-break">
                    {createdResult.project.folderPath}
                  </span>
                </div>
              )}
              {createdResult.project.reviewUrl !== null && (
                <div className="cdw-row cdw-row-wrap">
                  <span className="cdw-row-label">Review URL</span>
                  <span className="cdw-row-value cdw-mono cdw-break">
                    {createdResult.project.reviewUrl}
                  </span>
                </div>
              )}
            </div>

            {packageInstallFailed && (
              <div className="cdw-banner cdw-banner-warning" role="status">
                <AlertTriangleIcon />
                <span>
                  Packages did not finish installing. Run your package manager install in the
                  project folder.
                </span>
              </div>
            )}

            <div className="cdw-actions">
              <button type="button" className="cdw-btn cdw-btn-primary" onClick={handleOpenProject}>
                Open in Critique
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
