import {
  cleanAgentName,
  cleanWebhookName,
  MAX_AGENT_HANDLE_LENGTH,
  MAX_AGENT_NAME_LENGTH,
  MAX_PROJECT_AGENTS,
  MAX_PROJECT_WEBHOOKS,
  MAX_WEBHOOK_NAME_LENGTH,
  MAX_WEBHOOK_URL_LENGTH,
  normalizeAgentHandle,
  normalizeWebhookTriggers,
  tagKey,
  validateWebhookUrl,
  type ProjectAgentInfo,
  type WebhookDeliveryView,
  type WebhookTriggers,
  type WebhookView,
} from "@critiqs/core";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useCritiqsRoot } from "../root.ts";
import { errorMessage, useTransport } from "../transport.ts";
import { copyText } from "./common.tsx";
import { Confirm, DialogHeader, NavRow, Select, SettingRow, Switch, usePageFocus } from "./ds.tsx";
import { tagDisplay } from "./MentionInput.tsx";

type Page =
  | { kind: "main" }
  | { kind: "agent-form"; agent: ProjectAgentInfo | null }
  | { kind: "webhook-form"; webhook: WebhookView | null }
  | { kind: "webhook-detail"; webhookId: string; revealedSecret: string | null };

function describeTriggers(triggers: WebhookTriggers): string {
  const events: string[] = [];
  if (triggers.commentCreated) events.push("comments");
  if (triggers.replyCreated) events.push("replies");
  const eventPart = events.length === 2 ? "Comments and replies" : events.length === 1 ? `New ${events[0]}` : "No events";
  if (triggers.mode === "all") return `${eventPart} · all`;
  const filters: string[] = [];
  if (triggers.tags.length > 0) filters.push(`${triggers.tags.length} ${triggers.tags.length === 1 ? "tag" : "tags"}`);
  if (triggers.anyAgent) filters.push("any @agent");
  else if (triggers.agentHandles.length > 0) filters.push(triggers.agentHandles.map((h) => `@${h}`).join(", "));
  return `${eventPart} · ${filters.join(" or ")}`;
}

function hostPreview(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host;
  } catch {
    return url;
  }
}

function formatDeliveryTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.round(diffHr / 24);
  return `${diffDays}d ago`;
}

function deliveryStatusLabel(delivery: Pick<WebhookDeliveryView, "status" | "attempts" | "httpStatus">): { text: string; tone: "ok" | "warn" | "bad" | "muted" } {
  if (delivery.status === "delivered") {
    return { text: delivery.httpStatus === null ? "Delivered" : `Delivered · ${delivery.httpStatus}`, tone: "ok" };
  }
  if (delivery.status === "failed") {
    return { text: delivery.httpStatus === null ? "Failed" : `Failed · ${delivery.httpStatus}`, tone: "bad" };
  }
  if (delivery.attempts > 0) {
    return { text: delivery.httpStatus === null ? "Retrying" : `Retrying · ${delivery.httpStatus}`, tone: "warn" };
  }
  return { text: "Pending", tone: "muted" };
}

/**
 * Project-owner settings for named `@agent` handles and outgoing webhooks.
 * Follows Critiqs's `ds.tsx` row/sub-page patterns and never exposes raw
 * signing secrets after initial creation or rotation.
 */
export function WebhooksTab({
  projectId,
  allowLocalUrls,
  notify,
}: {
  projectId: string;
  allowLocalUrls: boolean;
  notify: (message: string) => void;
}) {
  const transport = useTransport();
  const webhooksApi = transport.webhooks;
  const pageRef = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<Page>({ kind: "main" });
  const [removingAgent, setRemovingAgent] = useState<ProjectAgentInfo | null>(null);
  const [busy, setBusy] = useState(false);

  const agentsState = webhooksApi?.useAgents(projectId) ?? { status: "loading" as const };
  const hooksState = webhooksApi?.useWebhooks(projectId) ?? { status: "loading" as const };
  const tagsState = transport.useTags(projectId);

  const scrollKey = `${page.kind}:${page.kind === "webhook-detail" ? `${page.webhookId}:${page.revealedSecret !== null}` : ""}`;
  usePageFocus(pageRef, `${page.kind}:${page.kind === "webhook-detail" ? page.webhookId : ""}`);
  useEffect(() => {
    const scroller = pageRef.current?.closest(".dialog-scroll");
    if (scroller instanceof HTMLElement) scroller.scrollTop = 0;
  }, [scrollKey]);

  if (webhooksApi === undefined) {
    return <p className="note">Outgoing webhooks are not available on this backend.</p>;
  }
  if (agentsState.status === "loading" || hooksState.status === "loading") {
    return <p className="note">Loading webhooks…</p>;
  }
  if (agentsState.status === "error") return <p className="error">{agentsState.message}</p>;
  if (hooksState.status === "error") return <p className="error">{hooksState.message}</p>;

  const agents = agentsState.data;
  const webhooks = hooksState.data;
  const projectTags = tagsState.status === "ready" ? tagsState.data.tags : [];

  if (page.kind === "agent-form") {
    return (
      <div ref={pageRef} className="ds-page">
        <AgentFormPage
          projectId={projectId}
          agent={page.agent}
          onBack={() => setPage({ kind: "main" })}
          onSaved={(message) => {
            notify(message);
            setPage({ kind: "main" });
          }}
        />
      </div>
    );
  }

  if (page.kind === "webhook-form") {
    return (
      <div ref={pageRef} className="ds-page">
        <WebhookFormPage
          projectId={projectId}
          webhook={page.webhook}
          allowLocalUrls={allowLocalUrls}
          agents={agents}
          projectTags={projectTags}
          onBack={() =>
            setPage(
              page.webhook === null ? { kind: "main" } : { kind: "webhook-detail", webhookId: page.webhook._id, revealedSecret: null },
            )
          }
          onCreated={(created) => {
            notify(`Webhook “${created.webhook.name}” created`);
            setPage({ kind: "webhook-detail", webhookId: created.webhook._id, revealedSecret: created.secret });
          }}
          onUpdated={(updated) => {
            notify(`Webhook “${updated.name}” saved`);
            setPage({ kind: "webhook-detail", webhookId: updated._id, revealedSecret: null });
          }}
        />
      </div>
    );
  }

  if (page.kind === "webhook-detail") {
    const current = webhooks.find((hook) => hook._id === page.webhookId);
    if (current === undefined) {
      return (
        <div ref={pageRef} className="ds-page">
          <DialogHeader title="Webhook" onBack={() => setPage({ kind: "main" })} />
          <p className="note">This webhook is no longer available.</p>
        </div>
      );
    }
    return (
      <div ref={pageRef} className="ds-page">
        <WebhookDetailPage
          projectId={projectId}
          webhook={current}
          revealedSecret={page.revealedSecret}
          onDismissSecret={() => setPage({ kind: "webhook-detail", webhookId: current._id, revealedSecret: null })}
          onRevealSecret={(secret) => setPage({ kind: "webhook-detail", webhookId: current._id, revealedSecret: secret })}
          onEdit={() => setPage({ kind: "webhook-form", webhook: current })}
          onBack={() => setPage({ kind: "main" })}
          onDeleted={() => {
            notify(`Webhook “${current.name}” deleted`);
            setPage({ kind: "main" });
          }}
          notify={notify}
        />
      </div>
    );
  }

  const removeAgent = async (agent: ProjectAgentInfo) => {
    setBusy(true);
    try {
      await webhooksApi.deleteAgent({ projectId, agentId: agent._id });
      setRemovingAgent(null);
      notify(`Removed @${agent.handle}`);
    } catch (error) {
      notify(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={pageRef} className="ds-page">
      <section className="ds-section" aria-label="Agents">
        <div className="row between">
          <h4 className="ds-section-title">Agents</h4>
          <button
            type="button"
            className="btn small"
            disabled={agents.length >= MAX_PROJECT_AGENTS}
            onClick={() => setPage({ kind: "agent-form", agent: null })}
          >
            Add agent
          </button>
        </div>
        <p className="note">
          Configure named @agent handles reviewers can mention in comments and replies. Agent mentions trigger matching webhooks without sending emails.
        </p>
        {agents.length === 0 ? (
          <p className="note">No @agent handles configured yet.</p>
        ) : (
          <div className="ds-group">
            {agents.map((agent) => (
              <div key={agent._id} className="ds-row webhook-agent-row">
                <div className="webhook-agent-meta">
                  <span className="mention mention-agent">@{agent.handle}</span>
                  <span className="note">{agent.name}</span>
                </div>
                <div className="row">
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={() => setPage({ kind: "agent-form", agent })}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="btn ghost small danger"
                    onClick={() => setRemovingAgent(agent)}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {removingAgent !== null && (
          <Confirm
            question={`Remove @${removingAgent.handle} (${removingAgent.name})? Existing comments keep their badge.`}
            keep="Keep"
            act="Remove agent"
            busy={busy}
            onKeep={() => setRemovingAgent(null)}
            onAct={() => void removeAgent(removingAgent)}
          />
        )}
      </section>

      <section className="ds-section" aria-label="Outgoing webhooks">
        <div className="row between">
          <h4 className="ds-section-title">Webhooks</h4>
          <button
            type="button"
            className="btn primary small"
            disabled={webhooks.length >= MAX_PROJECT_WEBHOOKS}
            onClick={() => setPage({ kind: "webhook-form", webhook: null })}
          >
            Add webhook
          </button>
        </div>
        <p className="note">
          Send signed HTTP POST events to your bots or agents on comments, replies, tags, or @agent mentions.
        </p>
        {webhooks.length === 0 ? (
          <p className="note">No webhooks configured yet.</p>
        ) : (
          <div className="ds-group">
            {webhooks.map((hook) => {
              const valueParts = [hook.enabled ? hostPreview(hook.url) : "Paused"];
              if (hook.lastDelivery !== null) {
                valueParts.push(deliveryStatusLabel(hook.lastDelivery).text);
              }
              return (
                <NavRow
                  key={hook._id}
                  label={hook.name}
                  value={valueParts.join(" · ")}
                  onClick={() => setPage({ kind: "webhook-detail", webhookId: hook._id, revealedSecret: null })}
                />
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

function AgentFormPage({
  projectId,
  agent,
  onBack,
  onSaved,
}: {
  projectId: string;
  agent: ProjectAgentInfo | null;
  onBack: () => void;
  onSaved: (message: string) => void;
}) {
  const webhooksApi = useTransport().webhooks!;
  const [handle, setHandle] = useState(agent?.handle ?? "");
  const [name, setName] = useState(agent?.name ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const normalized = normalizeAgentHandle(handle);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (normalized === null) {
      setError("Handle must be 2 to 40 letters, numbers, hyphens, or underscores.");
      return;
    }
    const cleanName = cleanAgentName(name);
    if (cleanName === null) {
      setError("Enter a display name for this agent.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (agent === null) {
        await webhooksApi.createAgent({ projectId, handle: normalized, name: cleanName });
        onSaved(`Added @${normalized}`);
      } else {
        await webhooksApi.updateAgent({ projectId, agentId: agent._id, handle: normalized, name: cleanName });
        onSaved(`Updated @${normalized}`);
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="ds-page" onSubmit={(event) => void submit(event)}>
      <DialogHeader title={agent === null ? "Add agent" : `Edit @${agent.handle}`} onBack={onBack} />
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="ds-group">
        <label className="webhook-field">
          <span>Handle</span>
          <input
            className="field"
            placeholder="claude"
            value={handle}
            maxLength={MAX_AGENT_HANDLE_LENGTH + 1}
            onChange={(event) => {
              setHandle(event.target.value);
              setError(null);
            }}
          />
          <span className="note">{normalized === null ? "Mentioned as @handle (letters, numbers, -, _)." : `Reviewers will type @${normalized}.`}</span>
        </label>
        <label className="webhook-field">
          <span>Display name</span>
          <input
            className="field"
            placeholder="Claude Code"
            value={name}
            maxLength={MAX_AGENT_NAME_LENGTH}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
          />
        </label>
      </div>
      <div className="ds-actions">
        <button type="button" className="btn ghost" onClick={onBack} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={busy || handle.trim() === "" || name.trim() === ""}>
          {busy ? "Saving…" : agent === null ? "Add agent" : "Save agent"}
        </button>
      </div>
    </form>
  );
}

function WebhookFormPage({
  projectId,
  webhook,
  allowLocalUrls,
  agents,
  projectTags,
  onBack,
  onCreated,
  onUpdated,
}: {
  projectId: string;
  webhook: WebhookView | null;
  allowLocalUrls: boolean;
  agents: ProjectAgentInfo[];
  projectTags: Array<{ key: string; label: string }>;
  onBack: () => void;
  onCreated: (created: { webhook: WebhookView; secret: string }) => void;
  onUpdated: (updated: WebhookView) => void;
}) {
  const webhooksApi = useTransport().webhooks!;
  const [name, setName] = useState(webhook?.name ?? "");
  const [url, setUrl] = useState(webhook?.url ?? "");
  const [commentCreated, setCommentCreated] = useState(webhook?.triggers.commentCreated ?? true);
  const [replyCreated, setReplyCreated] = useState(webhook?.triggers.replyCreated ?? true);
  const [mode, setMode] = useState<"all" | "filtered">(webhook?.triggers.mode ?? "all");
  const [selectedTags, setSelectedTags] = useState<string[]>(webhook?.triggers.tags ?? []);
  const [anyAgent, setAnyAgent] = useState(webhook?.triggers.anyAgent ?? false);
  const [selectedAgents, setSelectedAgents] = useState<string[]>(webhook?.triggers.agentHandles ?? []);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const toggleTag = (key: string) => {
    setSelectedTags((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]));
    setError(null);
  };

  const toggleAgent = (handle: string) => {
    setSelectedAgents((prev) => (prev.includes(handle) ? prev.filter((item) => item !== handle) : [...prev, handle]));
    setError(null);
  };

  // Show every known project tag plus any already saved on this webhook.
  const allTagOptions = new Map<string, string>();
  for (const tag of projectTags) allTagOptions.set(tag.key, tag.label);
  for (const key of selectedTags) {
    if (!allTagOptions.has(key)) allTagOptions.set(key, key);
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const cleanName = cleanWebhookName(name);
    if (cleanName === null) {
      setError("Enter a name for this webhook.");
      return;
    }
    const urlCheck = validateWebhookUrl(url, { allowLocalUrls });
    if (!urlCheck.ok) {
      setError(urlCheck.message);
      return;
    }
    const triggerCheck = normalizeWebhookTriggers({
      commentCreated,
      replyCreated,
      mode,
      tags: selectedTags,
      anyAgent,
      agentHandles: selectedAgents,
    });
    if (!triggerCheck.ok) {
      setError(triggerCheck.message);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (webhook === null) {
        const result = await webhooksApi.createWebhook({
          projectId,
          name: cleanName,
          url: urlCheck.url,
          enabled: true,
          triggers: triggerCheck.triggers,
        });
        onCreated(result);
      } else {
        const updated = await webhooksApi.updateWebhook({
          projectId,
          webhookId: webhook._id,
          name: cleanName,
          url: urlCheck.url,
          triggers: triggerCheck.triggers,
        });
        onUpdated(updated);
      }
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="ds-page" onSubmit={(event) => void submit(event)}>
      <DialogHeader title={webhook === null ? "Add webhook" : `Edit ${webhook.name}`} onBack={onBack} />
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="ds-group">
        <label className="webhook-field">
          <span>Name</span>
          <input
            className="field"
            placeholder="Claude Code bot"
            value={name}
            maxLength={MAX_WEBHOOK_NAME_LENGTH}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
          />
        </label>
        <label className="webhook-field">
          <span>Endpoint URL</span>
          <input
            className="field"
            placeholder={allowLocalUrls ? "http://localhost:3001/webhooks/critiqs" : "https://bot.example.com/webhooks/critiqs"}
            value={url}
            maxLength={MAX_WEBHOOK_URL_LENGTH}
            onChange={(event) => {
              setUrl(event.target.value);
              setError(null);
            }}
          />
          <span className="note">
            {allowLocalUrls
              ? "Supports https:// and local http:// endpoints (such as localhost or LAN)."
              : "Must be a public https:// endpoint."}
          </span>
        </label>
      </div>

      <div className="ds-divider" />

      <div className="ds-group">
        <div className="ds-group-label">Events</div>
        <SettingRow label="New comments">
          {(labelId) => (
            <Switch
              checked={commentCreated}
              labelledBy={labelId}
              onChange={(next) => {
                setCommentCreated(next);
                setError(null);
              }}
            />
          )}
        </SettingRow>
        <SettingRow label="Replies">
          {(labelId) => (
            <Switch
              checked={replyCreated}
              labelledBy={labelId}
              onChange={(next) => {
                setReplyCreated(next);
                setError(null);
              }}
            />
          )}
        </SettingRow>
        <SettingRow label="Deliver for">
          {(labelId) => (
            <Select
              value={mode}
              labelledBy={labelId}
              options={[
                { value: "all", label: "All comments and replies", detail: "Every enabled event in this project" },
                { value: "filtered", label: "Specific tags or @agents", detail: "Only events matching selected tags or @agent handles" },
              ]}
              onChange={(next) => {
                setMode(next === "filtered" ? "filtered" : "all");
                setError(null);
              }}
            />
          )}
        </SettingRow>
      </div>

      {mode === "filtered" && (
        <>
          <div className="ds-divider" />
          <div className="ds-group">
            <div className="ds-group-label">Filter by tags</div>
            {allTagOptions.size === 0 ? (
              <p className="note">No project tags yet.</p>
            ) : (
              <div className="webhook-chips" role="group" aria-label="Filter by tags">
                {[...allTagOptions.entries()].map(([key, label]) => {
                  const active = selectedTags.includes(key);
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`webhook-chip${active ? " active" : ""}`}
                      aria-pressed={active}
                      onClick={() => toggleTag(tagKey(key))}
                    >
                      {tagDisplay(label)}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="ds-group">
            <div className="ds-group-label">Filter by @agent mentions</div>
            <SettingRow label="Any @agent mention">
              {(labelId) => (
                <Switch
                  checked={anyAgent}
                  labelledBy={labelId}
                  onChange={(next) => {
                    setAnyAgent(next);
                    setError(null);
                  }}
                />
              )}
            </SettingRow>
            {!anyAgent &&
              (agents.length === 0 ? (
                <p className="note">Add an @agent handle in the Agents section first to filter by specific agents.</p>
              ) : (
                <div className="webhook-chips" role="group" aria-label="Filter by @agent handles">
                  {agents.map((agent) => {
                    const active = selectedAgents.includes(agent.handle);
                    return (
                      <button
                        key={agent._id}
                        type="button"
                        className={`webhook-chip${active ? " active" : ""}`}
                        aria-pressed={active}
                        onClick={() => toggleAgent(agent.handle)}
                      >
                        @{agent.handle}
                      </button>
                    );
                  })}
                </div>
              ))}
          </div>
        </>
      )}

      <div className="ds-actions">
        <button type="button" className="btn ghost" onClick={onBack} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={busy || name.trim() === "" || url.trim() === ""}>
          {busy ? "Saving…" : webhook === null ? "Create webhook" : "Save changes"}
        </button>
      </div>
    </form>
  );
}

function WebhookDetailPage({
  projectId,
  webhook,
  revealedSecret,
  onDismissSecret,
  onRevealSecret,
  onEdit,
  onBack,
  onDeleted,
  notify,
}: {
  projectId: string;
  webhook: WebhookView;
  revealedSecret: string | null;
  onDismissSecret: () => void;
  onRevealSecret: (secret: string) => void;
  onEdit: () => void;
  onBack: () => void;
  onDeleted: () => void;
  notify: (message: string) => void;
}) {
  const { shadow } = useCritiqsRoot();
  const webhooksApi = useTransport().webhooks!;
  const deliveriesState = webhooksApi.useDeliveries(projectId, webhook._id, 15);
  const [toggling, setToggling] = useState(false);
  const [testing, setTesting] = useState(false);
  const [lastTest, setLastTest] = useState<WebhookDeliveryView | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleEnabled = async (next: boolean) => {
    setToggling(true);
    setError(null);
    try {
      await webhooksApi.updateWebhook({ projectId, webhookId: webhook._id, enabled: next });
      notify(next ? "Webhook enabled" : "Webhook paused");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setToggling(false);
    }
  };

  const rotate = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await webhooksApi.rotateSecret({ projectId, webhookId: webhook._id });
      setConfirmRotate(false);
      onRevealSecret(result.secret);
      notify("Signing secret rotated");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  const sendTest = async () => {
    setTesting(true);
    setError(null);
    try {
      const result = await webhooksApi.sendTest({ projectId, webhookId: webhook._id });
      setLastTest(result);
      notify(result.status === "delivered" ? `Test event delivered (HTTP ${result.httpStatus ?? 200})` : result.error ?? "Test event failed");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setTesting(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await webhooksApi.deleteWebhook({ projectId, webhookId: webhook._id });
      onDeleted();
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  };

  const copySecret = async () => {
    if (revealedSecret === null) return;
    await copyText(revealedSecret, shadow);
    notify("Signing secret copied");
  };

  return (
    <div className="ds-page">
      <DialogHeader title={webhook.name} onBack={onBack} />
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {revealedSecret !== null && (
        <div className="warning webhook-secret-once" role="status">
          <strong>Save your signing secret</strong>
          <p className="note">This signing secret is shown once. Copy it now to verify X-Critiqs-Signature headers.</p>
          <div className="code light">
            <code>{revealedSecret}</code>
            <button type="button" className="btn small" onClick={() => void copySecret()}>
              Copy
            </button>
          </div>
          <div className="row end">
            <button type="button" className="btn ghost small" onClick={onDismissSecret}>
              I saved it
            </button>
          </div>
        </div>
      )}

      <div className="ds-group">
        <SettingRow label="Enabled">
          {(labelId) => <Switch checked={webhook.enabled} labelledBy={labelId} disabled={toggling} onChange={(next) => void toggleEnabled(next)} />}
        </SettingRow>
        <div className="ds-row">
          <span>Endpoint</span>
          <code className="webhook-url-value" title={webhook.url}>
            {webhook.url}
          </code>
        </div>
        <div className="ds-row">
          <span>Triggers</span>
          <span className="note">{describeTriggers(webhook.triggers)}</span>
        </div>
        <NavRow label="Edit webhook" value="URL and triggers" onClick={onEdit} />
      </div>

      <div className="ds-divider" />

      <div className="ds-group">
        <div className="ds-row">
          <span>Signing secret</span>
          <div className="row">
            <code>whsec_••••{webhook.secretHint}</code>
            <button type="button" className="btn ghost small" onClick={() => setConfirmRotate(true)}>
              Rotate secret
            </button>
          </div>
        </div>
        {confirmRotate && (
          <Confirm
            question="Rotate signing secret? The previous secret stops working immediately."
            keep="Keep current"
            act="Rotate secret"
            busy={busy}
            onKeep={() => setConfirmRotate(false)}
            onAct={() => void rotate()}
          />
        )}
        <div className="ds-row">
          <span>Test endpoint</span>
          <button type="button" className="btn small" disabled={testing} onClick={() => void sendTest()}>
            {testing ? "Sending…" : "Send test event"}
          </button>
        </div>
        {lastTest !== null && (
          <div className={lastTest.status === "delivered" ? "note webhook-test-result ok" : "error webhook-test-result"} role="status">
            {lastTest.status === "delivered"
              ? `Test event delivered · HTTP ${lastTest.httpStatus ?? 200}${lastTest.durationMs === null ? "" : ` · ${lastTest.durationMs} ms`}`
              : `Test failed${lastTest.httpStatus === null ? "" : ` (HTTP ${lastTest.httpStatus})`}: ${lastTest.error ?? "Unknown error"}${
                  lastTest.responseSnippet !== null && lastTest.responseSnippet !== lastTest.error ? ` — ${lastTest.responseSnippet}` : ""
                }`}
          </div>
        )}
      </div>

      <section className="ds-section" aria-label="Recent deliveries">
        <h4 className="ds-section-title">Recent deliveries</h4>
        {deliveriesState.status === "loading" ? (
          <p className="note">Loading deliveries…</p>
        ) : deliveriesState.status === "error" ? (
          <p className="error">{deliveriesState.message}</p>
        ) : deliveriesState.data.length === 0 ? (
          <p className="note">No deliveries yet. Click Send test event to verify your endpoint.</p>
        ) : (
          <ul className="webhook-delivery-list">
            {deliveriesState.data.map((delivery) => {
              const badge = deliveryStatusLabel(delivery);
              return (
                <li key={delivery._id} className="webhook-delivery-row">
                  <div className="row between">
                    <span className="webhook-delivery-event">
                      <code>{delivery.event}</code>
                      <span className={`webhook-status ${badge.tone}`}>{badge.text}</span>
                    </span>
                    <span className="note">
                      {delivery.attempts}/{delivery.maxAttempts} · {formatDeliveryTime(delivery.createdAt)}
                      {delivery.durationMs !== null ? ` · ${delivery.durationMs} ms` : ""}
                    </span>
                  </div>
                  {(delivery.error !== null || (delivery.status !== "delivered" && delivery.responseSnippet !== null)) && (
                    <div className="webhook-delivery-error">
                      {delivery.error !== null && delivery.responseSnippet !== null && delivery.status !== "delivered" && delivery.responseSnippet !== delivery.error
                        ? `${delivery.error} — ${delivery.responseSnippet}`
                        : (delivery.error ?? delivery.responseSnippet)}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <div className="ds-divider" />

      {confirmDelete ? (
        <Confirm
          question={`Delete webhook “${webhook.name}”? Pending deliveries will be cancelled.`}
          keep="Keep"
          act="Delete webhook"
          busy={busy}
          onKeep={() => setConfirmDelete(false)}
          onAct={() => void remove()}
        />
      ) : (
        <div className="row">
          <button type="button" className="btn ghost danger small" onClick={() => setConfirmDelete(true)}>
            Delete webhook
          </button>
        </div>
      )}
    </div>
  );
}
